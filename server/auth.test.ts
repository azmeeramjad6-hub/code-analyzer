import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import {
  DENIED_MESSAGE,
  INVALID_LOGIN_MESSAGE,
  createAdminRouter,
  createAuthRouter,
  createAuthService,
  createRequireOwnerAuth,
  hashOwnerAnswer,
  normalizeStepAnswer,
  requireOwnerRole,
  type SetupPayload,
} from './auth';
import { createSqliteAuthStore } from './authStore';

// Synthetic test-only fixtures (zero real owner credentials in source/tests)
const TEST_ANSWERS = ['SampleOwner', '4', 'SampleParent', 'SampleSibling', 'S3cr3t/Test#'];

function makeFullSetupPayload(overrides: Partial<SetupPayload> = {}): SetupPayload {
  return {
    ownerName: 'TestOwner',
    ownerPassword: 'OwnerPassword#99',
    fatherName: 'TestFather',
    fatherPassword: 'FatherPassword#99',
    brotherName: 'TestBrother',
    brotherPassword: 'BrotherPassword#99',
    totalFamilyMembers: 6,
    additionalMembers: [
      { name: 'MemberFour', password: 'Member4Password#' },
      { name: 'MemberFive', password: 'Member5Password#' },
      { name: 'MemberSix', password: 'Member6Password#' },
    ],
    confirmed: true,
    ...overrides,
  };
}

function makeTempDbPath(): { dir: string; dbPath: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ca-auth-test-'));
  const dbPath = path.join(dir, 'auth.db');
  return {
    dir,
    dbPath,
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function makeTestService(overrides: Parameters<typeof createAuthService>[0] = {}) {
  const stepHashes = await Promise.all(
    TEST_ANSWERS.map((ans, idx) => hashOwnerAnswer(idx + 1, ans))
  );
  let clock = 1_700_000_000_000;
  const service = createAuthService({
    stepHashes,
    sessionSecret: 'test-session-secret-0123456789abcdef',
    minDenyDelayMs: 0,
    now: () => clock,
    ...overrides,
  });
  return {
    service,
    advanceTime: (ms: number) => {
      clock += ms;
    },
  };
}

function startId(service: ReturnType<typeof createAuthService>, ip: string, ua = 'UA-Test'): string {
  const started = service.startChallenge(ip, ua);
  assert.equal(started.status, 200);
  assert.ok('challengeId' in started.body && typeof started.body.challengeId === 'string');
  return started.body.challengeId;
}

test('normalizeStepAnswer keeps password exact while normalizing name case/whitespace', () => {
  assert.equal(normalizeStepAnswer(1, '  Alice  '), 'alice');
  assert.equal(normalizeStepAnswer(2, ' 4 '), '4');
  assert.equal(normalizeStepAnswer(3, 'Bob'), 'bob');
  assert.equal(normalizeStepAnswer(4, 'Charlie '), 'charlie');
  assert.equal(normalizeStepAnswer(5, ' Pass/1# '), ' Pass/1# ');
});

test('5-step owner verification succeeds only when all 5 answers match in order', async () => {
  const { service } = await makeTestService();
  const challengeId = startId(service, '10.0.0.1');

  for (let s = 1; s <= 4; s += 1) {
    const stepRes = await service.verifyStep(challengeId, s, TEST_ANSWERS[s - 1], '10.0.0.1', 'UA-Test');
    assert.equal(stepRes.status, 200);
    assert.equal(stepRes.body.ok, true);
    assert.equal(stepRes.body.authenticated, false);
    assert.equal('step' in stepRes.body ? stepRes.body.step : null, s + 1);
  }

  const finalRes = await service.verifyStep(challengeId, 5, TEST_ANSWERS[4], '10.0.0.1', 'UA-Test');
  assert.equal(finalRes.status, 200);
  assert.equal(finalRes.body.authenticated, true);
  assert.ok('sessionToken' in finalRes && finalRes.sessionToken);
  assert.equal(service.validateSession(finalRes.sessionToken, 'UA-Test'), true);
  assert.equal(service.validateSession(finalRes.sessionToken, 'UA-Other'), false);
  service.revokeSession(finalRes.sessionToken);
  assert.equal(service.validateSession(finalRes.sessionToken, 'UA-Test'), false);
});

test('Wrong answer at any step denies immediately with generic message and destroys challenge', async () => {
  const { service } = await makeTestService();
  for (let failStep = 1; failStep <= 5; failStep += 1) {
    const ip = `10.0.1.${failStep}`;
    const challengeId = startId(service, ip);

    for (let s = 1; s < failStep; s += 1) {
      const okRes = await service.verifyStep(challengeId, s, TEST_ANSWERS[s - 1], ip, 'UA-Test');
      assert.equal(okRes.status, 200);
    }

    const wrongAns = failStep === 5 ? TEST_ANSWERS[4].toLowerCase() : 'wrong-value';
    const failRes = await service.verifyStep(challengeId, failStep, wrongAns, ip, 'UA-Test');
    assert.equal(failRes.status, 401);
    assert.equal(failRes.body.message, DENIED_MESSAGE);
    assert.equal('reset' in failRes.body && failRes.body.reset, true);
    const replayRes = await service.verifyStep(challengeId, failStep, TEST_ANSWERS[failStep - 1], ip, 'UA-Test');
    assert.equal(replayRes.status, 401);
    assert.equal(replayRes.body.message, DENIED_MESSAGE);
  }
});

test('Step skipping is blocked and invalidates the challenge', async () => {
  const { service } = await makeTestService();
  const challengeId = startId(service, '10.0.2.1');
  const skipRes = await service.verifyStep(challengeId, 5, TEST_ANSWERS[4], '10.0.2.1', 'UA-Test');
  assert.equal(skipRes.status, 401);
  assert.equal(skipRes.body.message, DENIED_MESSAGE);
  const followUp = await service.verifyStep(challengeId, 1, TEST_ANSWERS[0], '10.0.2.1', 'UA-Test');
  assert.equal(followUp.status, 401);
});

test('Lockout activates after 5 failed attempts and clears after cooldown', async () => {
  const { service, advanceTime } = await makeTestService({
    maxFailedAttempts: 5,
    lockoutDurationMs: 60_000,
    failureWindowMs: 120_000,
  });

  for (let i = 0; i < 4; i += 1) {
    const cid = startId(service, '10.0.3.1');
    const fail = await service.verifyStep(cid, 1, 'nope', '10.0.3.1', 'UA-Test');
    assert.equal(fail.status, 401);
  }

  const cid5 = startId(service, '10.0.3.1');
  const lockout = await service.verifyStep(cid5, 1, 'nope', '10.0.3.1', 'UA-Test');
  assert.equal(lockout.status, 429);
  assert.equal('locked' in lockout.body && lockout.body.locked, true);

  const blockedStart = service.startChallenge('10.0.3.1', 'UA-Test');
  assert.equal(blockedStart.status, 429);

  advanceTime(61_000);
  const resumed = service.startChallenge('10.0.3.1', 'UA-Test');
  assert.equal(resumed.status, 200);
});

test('Session expires after idle timeout', async () => {
  const { service, advanceTime } = await makeTestService({ sessionIdleTtlMs: 10_000 });
  const cid = startId(service, '10.0.4.1');
  let token = '';
  for (let s = 1; s <= 5; s += 1) {
    const res = await service.verifyStep(cid, s, TEST_ANSWERS[s - 1], '10.0.4.1', 'UA-Test');
    if ('sessionToken' in res && res.sessionToken) token = res.sessionToken;
  }
  assert.equal(service.validateSession(token, 'UA-Test'), true);
  advanceTime(11_000);
  assert.equal(service.validateSession(token, 'UA-Test'), false);
});

test('First-time setup creates 6 accounts, hashes with Argon2id, blocks repeat setup, and never leaks secrets', async () => {
  const tmp = makeTempDbPath();
  try {
    const store = createSqliteAuthStore(tmp.dbPath);
    const service = createAuthService({ store, minDenyDelayMs: 0 });
    assert.equal(service.needsSetup(), true);
    assert.equal(service.isConfigured(), false);

    // Mismatched remaining family count rejected
    const badCount = await service.completeSetup(
      makeFullSetupPayload({ totalFamilyMembers: 6, additionalMembers: [{ name: 'OnlyOne', password: 'Password#123' }] }),
      '127.0.0.1'
    );
    assert.equal(badCount.status, 400);

    // Duplicate names rejected
    const dupName = await service.completeSetup(
      makeFullSetupPayload({ fatherName: 'TestOwner' }),
      '127.0.0.1'
    );
    assert.equal(dupName.status, 400);

    // Valid setup succeeds
    const payload = makeFullSetupPayload();
    const res = await service.completeSetup(payload, '127.0.0.1');
    assert.equal(res.status, 201);
    assert.equal(service.needsSetup(), false);
    assert.equal(service.isConfigured(), true);
    assert.equal('accountsCreated' in res.body && res.body.accountsCreated, 6);

    // Ensure passwords & hashes never appear in setup response, account listing, or activity logs
    const dumped = JSON.stringify({
      setup: res.body,
      accounts: service.listManagedAccounts(),
      activity: service.listActivity(50),
    });
    assert.equal(dumped.includes(payload.ownerPassword), false);
    assert.equal(dumped.includes(payload.fatherPassword), false);
    assert.equal(dumped.includes('$argon2id$'), false);

    // Second setup attempt strictly blocked with 409 Conflict
    const repeat = await service.completeSetup(payload, '127.0.0.1');
    assert.equal(repeat.status, 409);

    // Verify DB stores Argon2id hashes (never plaintext)
    const rawOwner = store.getAccountByNormalizedName('testowner');
    assert.ok(rawOwner);
    assert.ok(rawOwner.passwordHash.startsWith('$argon2id$'));
    assert.notEqual(rawOwner.passwordHash, payload.ownerPassword);

    service.close();
  } finally {
    tmp.cleanup();
  }
});

test('Account login, lockout, disabled check, owner account management, and RBAC HTTP endpoints', async () => {
  const tmp = makeTempDbPath();
  try {
    const store = createSqliteAuthStore(tmp.dbPath);
    let clock = 1_800_000_000_000;
    const service = createAuthService({
      store,
      minDenyDelayMs: 0,
      maxFailedAttempts: 3,
      lockoutDurationMs: 60_000,
      now: () => clock,
    });

    await service.completeSetup(makeFullSetupPayload(), '127.0.0.1');

    // Family member login with correct password works
    const famLogin = await service.loginWithPassword('TestFather', 'FatherPassword#99', '10.1.0.2', 'UA-Fam');
    assert.equal(famLogin.status, 200);
    assert.ok('sessionToken' in famLogin && famLogin.sessionToken);
    assert.equal('account' in famLogin.body && famLogin.body.account?.role, 'family');

    // Wrong password rejected generically and triggers lockout after 3 attempts
    for (let i = 0; i < 2; i += 1) {
      const bad = await service.loginWithPassword('TestFather', 'WrongPass!', '10.1.0.9', 'UA-Bad');
      assert.equal(bad.status, 401);
      assert.equal(bad.body.message, INVALID_LOGIN_MESSAGE);
    }
    const lockedOut = await service.loginWithPassword('UnknownPerson', 'WrongPass!', '10.1.0.9', 'UA-Bad');
    assert.equal(lockedOut.status, 429);

    // Express HTTP integration: unauthenticated -> 401, family on /api/admin -> 403, owner -> 200
    const app = express();
    app.use(express.json());
    const authMw = createRequireOwnerAuth(service);
    app.use('/api/auth', createAuthRouter(service));
    app.use('/api/admin', authMw, requireOwnerRole, createAdminRouter(service));
    app.get('/api/protected', authMw, (_req, res) => res.json({ ok: true }));

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as { port: number }).port;
      const base = `http://127.0.0.1:${port}`;

      // Unauthorized request rejected
      const unauth = await fetch(`${base}/api/protected`);
      assert.equal(unauth.status, 401);

      // Family can access analyzer protected route
      const famProtected = await fetch(`${base}/api/protected`, {
        headers: { Authorization: `Bearer ${famLogin.sessionToken}`, 'User-Agent': 'UA-Fam' },
      });
      assert.equal(famProtected.status, 200);

      // Family CANNOT access owner admin routes (403 Forbidden)
      const famAdmin = await fetch(`${base}/api/admin/accounts`, {
        headers: { Authorization: `Bearer ${famLogin.sessionToken}`, 'User-Agent': 'UA-Fam' },
      });
      assert.equal(famAdmin.status, 403);

      // Owner logs in via password (or 5-step)
      const ownerLogin = await service.loginWithPassword('TestOwner', 'OwnerPassword#99', '10.1.0.1', 'UA-Own');
      assert.equal(ownerLogin.status, 200);
      assert.ok('sessionToken' in ownerLogin && ownerLogin.sessionToken);
      const ownerHeaders = {
        Authorization: `Bearer ${ownerLogin.sessionToken}`,
        'User-Agent': 'UA-Own',
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };

      // Owner cannot escalate a new family account to 'owner' (strict zod rejects injected role)
      const escalationAttempt = await fetch(`${base}/api/admin/accounts`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ name: 'SneakyUser', password: 'SneakyPassword#1', role: 'owner' }),
      });
      assert.equal(escalationAttempt.status, 400);

      // Owner adds family member
      const addRes = await fetch(`${base}/api/admin/accounts`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ name: 'CousinZain', password: 'CousinPassword#1', relationship: 'family' }),
      });
      assert.equal(addRes.status, 201);
      const added = await addRes.json();
      assert.equal(added.account.role, 'family');

      // Owner renames added member
      const renameRes = await fetch(`${base}/api/admin/accounts/${added.account.id}`, {
        method: 'PATCH',
        headers: ownerHeaders,
        body: JSON.stringify({ name: 'CousinZainUpdated' }),
      });
      assert.equal(renameRes.status, 200);

      // Owner resets password & revokes sessions
      const resetRes = await fetch(`${base}/api/admin/accounts/${added.account.id}/reset-password`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ password: 'NewCousinPassword#2' }),
      });
      assert.equal(resetRes.status, 200);

      // Disable TestFather -> active session immediately invalidated!
      const listRes = await fetch(`${base}/api/admin/accounts`, { headers: ownerHeaders });
      const listData = await listRes.json();
      const father = listData.accounts.find((a: { name: string }) => a.name === 'TestFather');
      const owner = listData.accounts.find((a: { role: string }) => a.role === 'owner');
      assert.ok(father && owner);

      // Cannot disable or delete primary owner
      const disableOwner = await fetch(`${base}/api/admin/accounts/${owner.id}/status`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ disabled: true }),
      });
      assert.equal(disableOwner.status, 400);

      const deleteOwner = await fetch(`${base}/api/admin/accounts/${owner.id}`, {
        method: 'DELETE',
        headers: ownerHeaders,
      });
      assert.equal(deleteOwner.status, 400);

      const disableFather = await fetch(`${base}/api/admin/accounts/${father.id}/status`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ disabled: true }),
      });
      assert.equal(disableFather.status, 200);

      // Disabled account's existing token is immediately rejected
      const revokedCall = await fetch(`${base}/api/protected`, {
        headers: { Authorization: `Bearer ${famLogin.sessionToken}`, 'User-Agent': 'UA-Fam' },
      });
      assert.equal(revokedCall.status, 401);

      // Reactivate TestFather
      const reactivateFather = await fetch(`${base}/api/admin/accounts/${father.id}/status`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ disabled: false }),
      });
      assert.equal(reactivateFather.status, 200);

      // Owner deletes added family member
      const deleteAdded = await fetch(`${base}/api/admin/accounts/${added.account.id}`, {
        method: 'DELETE',
        headers: ownerHeaders,
      });
      assert.equal(deleteAdded.status, 200);

      // Logout revokes owner token immediately
      const logoutRes = await fetch(`${base}/api/auth/logout`, {
        method: 'POST',
        headers: ownerHeaders,
      });
      assert.equal(logoutRes.status, 200);
      const afterLogout = await fetch(`${base}/api/admin/accounts`, { headers: ownerHeaders });
      assert.equal(afterLogout.status, 401);
    } finally {
      server.close();
      service.close();
    }
  } finally {
    tmp.cleanup();
  }
});

test('Accounts, 5-step hashes, active sessions, and activity logs survive server restart', async () => {
  const tmp = makeTempDbPath();
  try {
    // Boot #1: perform setup and create an active session
    const store1 = createSqliteAuthStore(tmp.dbPath);
    const service1 = createAuthService({ store: store1, minDenyDelayMs: 0 });
    await service1.completeSetup(makeFullSetupPayload(), '10.9.0.1');
    const login1 = await service1.loginWithPassword('TestOwner', 'OwnerPassword#99', '10.9.0.1', 'UA-Boot');
    assert.equal(login1.status, 200);
    assert.ok('sessionToken' in login1 && login1.sessionToken);
    const activeToken = login1.sessionToken;
    service1.close();

    // Boot #2: brand-new store & service instances pointing to the same SQLite DB file
    const store2 = createSqliteAuthStore(tmp.dbPath);
    const service2 = createAuthService({ store: store2, minDenyDelayMs: 0 });
    assert.equal(service2.needsSetup(), false);
    assert.equal(service2.isConfigured(), true);
    assert.equal(service2.validateSession(activeToken, 'UA-Boot'), true);

    // 5-step owner verification works after restart against persisted hashes
    const cid = startId(service2, '10.9.0.2', 'UA-Boot2');
    const steps = ['TestOwner', '6', 'TestFather', 'TestBrother', 'OwnerPassword#99'];
    for (let s = 1; s <= 4; s += 1) {
      const r = await service2.verifyStep(cid, s, steps[s - 1], '10.9.0.2', 'UA-Boot2');
      assert.equal(r.status, 200);
    }
    const done = await service2.verifyStep(cid, 5, steps[4], '10.9.0.2', 'UA-Boot2');
    assert.equal(done.status, 200);
    assert.equal(done.body.authenticated, true);

    // Activity logs survived restart
    const logs = service2.listActivity(50);
    assert.ok(logs.some((l) => l.eventType === 'setup_completed'));
    assert.ok(logs.some((l) => l.eventType === 'login_success'));

    service2.close();
  } finally {
    tmp.cleanup();
  }
});
