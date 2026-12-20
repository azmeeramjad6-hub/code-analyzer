import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DENIED_MESSAGE,
  createAuthService,
  hashOwnerAnswer,
  normalizeStepAnswer,
} from './auth';

// Synthetic test-only fixtures (zero real owner credentials in source/tests)
const TEST_ANSWERS = ['SampleOwner', '4', 'SampleParent', 'SampleSibling', 'S3cr3t/Test#'];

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

test('normalizeStepAnswer keeps password exact while normalizing name case/whitespace', () => {
  assert.equal(normalizeStepAnswer(1, '  Alice  '), 'alice');
  assert.equal(normalizeStepAnswer(2, ' 4 '), '4');
  assert.equal(normalizeStepAnswer(3, 'Bob'), 'bob');
  assert.equal(normalizeStepAnswer(4, 'Charlie '), 'charlie');
  assert.equal(normalizeStepAnswer(5, ' Pass/1# '), ' Pass/1# ');
});

function startId(service: ReturnType<typeof createAuthService>, ip: string, ua = 'UA-Test'): string {
  const started = service.startChallenge(ip, ua);
  assert.equal(started.status, 200);
  assert.ok('challengeId' in started.body && typeof started.body.challengeId === 'string');
  return started.body.challengeId;
}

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
  // Different user-agent cannot reuse the token.
  assert.equal(service.validateSession(finalRes.sessionToken, 'UA-Other'), false);
  // Logout revokes immediately.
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
    // Challenge is destroyed — replaying correct answer on same challenge fails too.
    const replayRes = await service.verifyStep(
      challengeId,
      failStep,
      TEST_ANSWERS[failStep - 1],
      ip,
      'UA-Test'
    );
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

  // Even starting a new challenge is blocked during lockout.
  const blockedStart = service.startChallenge('10.0.3.1', 'UA-Test');
  assert.equal(blockedStart.status, 429);

  // After lockout expires, auth works again.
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
