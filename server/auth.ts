import crypto from 'crypto';
import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { z } from 'zod';
import {
  createSqliteAuthStore,
  type AccountRelationship,
  type AccountRole,
  type ActivityLogEntry,
  type AuthStore,
  type InitialSetupAccountInput,
  type PublicAccount,
} from './authStore';

export type { AccountRelationship, AccountRole, ActivityLogEntry, AuthStore, PublicAccount };

export const DENIED_MESSAGE = 'ACCESS DENIED — Please enter all details correctly.';
export const INVALID_LOGIN_MESSAGE = 'ACCESS DENIED — Invalid account name or password.';
export const SESSION_COOKIE_NAME = 'ca_owner_session';
export const MIN_PASSWORD_LENGTH = 8;

export interface AuthUser {
  id: string;
  name: string;
  role: AccountRole;
  relationship: AccountRelationship;
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthUser;
  authToken?: string;
}

export interface AuthStepMeta {
  step: 1 | 2 | 3 | 4 | 5;
  prompt: string;
  inputType: 'text' | 'number' | 'password';
  placeholder: string;
}

export const AUTH_STEPS: AuthStepMeta[] = [
  { step: 1, prompt: 'What is your name?', inputType: 'text', placeholder: 'Enter answer' },
  { step: 2, prompt: 'How many family members do you have?', inputType: 'text', placeholder: 'Enter count' },
  { step: 3, prompt: "What is your father's name?", inputType: 'text', placeholder: 'Enter answer' },
  { step: 4, prompt: "What is your brother's name?", inputType: 'text', placeholder: 'Enter answer' },
  { step: 5, prompt: 'Enter your private password.', inputType: 'password', placeholder: 'Enter private password' },
];

export const ARGON2ID_OPTIONS = {
  algorithm: 2 as const, // Argon2id (RFC 9106)
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 1,
};

export function normalizeAccountName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function cleanDisplayName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

export function normalizeStepAnswer(step: number, raw: string): string {
  // Password (step 5) is strictly exact and case-sensitive.
  if (step === 5) return raw;
  // Family count (step 2) is trimmed without lowercasing.
  if (step === 2) return raw.trim();
  // Text identity questions (steps 1, 3, 4) normalize outer whitespace and casing only.
  return raw.trim().replace(/\s+/g, ' ').toLowerCase();
}

export async function hashPassword(raw: string): Promise<string> {
  return argon2Hash(raw, ARGON2ID_OPTIONS);
}

export async function hashOwnerAnswer(step: number, raw: string): Promise<string> {
  return argon2Hash(normalizeStepAnswer(step, raw), ARGON2ID_OPTIONS);
}

export interface AuthServiceOptions {
  store?: AuthStore;
  stepHashes?: Array<string | undefined>;
  sessionSecret?: string;
  maxFailedAttempts?: number;
  failureWindowMs?: number;
  lockoutDurationMs?: number;
  maxRequestsPerMinute?: number;
  challengeTtlMs?: number;
  sessionIdleTtlMs?: number;
  sessionMaxTtlMs?: number;
  minDenyDelayMs?: number;
  now?: () => number;
}

function getEnvStepHashes(): Array<string | undefined> {
  return [
    process.env.OWNER_STEP1_HASH?.trim(),
    process.env.OWNER_STEP2_HASH?.trim(),
    process.env.OWNER_STEP3_HASH?.trim(),
    process.env.OWNER_STEP4_HASH?.trim(),
    process.env.OWNER_STEP5_HASH?.trim(),
  ];
}

function isValidArgon2idHash(val: string | undefined): val is string {
  return typeof val === 'string' && val.startsWith('$argon2id$');
}

function digestValue(secret: string, value: string): string {
  return crypto.createHmac('sha256', secret).update(value).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function getClientKey(req: Request): string {
  const rawIp = req.ip || req.socket?.remoteAddress || 'unknown';
  return rawIp.replace(/^::ffff:/, '');
}

function getUserAgent(req: Request): string {
  return String(req.headers['user-agent'] ?? 'unknown').slice(0, 300);
}

function isHttpsRequest(req: Request): boolean {
  const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
  const origin = String(req.headers['origin'] ?? '').toLowerCase();
  return req.secure || forwardedProto === 'https' || origin.startsWith('https://');
}

function isSameOriginMutation(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return true;

  const origin = req.headers['origin'];
  if (!origin) {
    // Allow explicit custom header or bearer-authenticated API requests without Origin.
    return Boolean(req.headers['x-requested-with']);
  }

  try {
    const originHost = new URL(origin).host.toLowerCase();
    const forwardedHost = String(req.headers['x-forwarded-host'] ?? '').split(',')[0].trim().toLowerCase();
    const host = String(req.headers['host'] ?? '').trim().toLowerCase();
    return originHost === forwardedHost || originHost === host;
  } catch {
    return false;
  }
}

const dummyHashPromise = hashPassword('__non_matching_dummy_sentinel__');

const nameFieldSchema = z
  .string()
  .trim()
  .min(1, 'Name is required.')
  .max(80, 'Name must be 80 characters or fewer.');

const passwordFieldSchema = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
  .max(200, 'Password must be 200 characters or fewer.');

export const setupPayloadSchema = z
  .object({
    ownerName: nameFieldSchema,
    ownerPassword: passwordFieldSchema,
    fatherName: nameFieldSchema,
    fatherPassword: passwordFieldSchema,
    brotherName: nameFieldSchema,
    brotherPassword: passwordFieldSchema,
    totalFamilyMembers: z.number().int().min(3).max(20),
    additionalMembers: z
      .array(
        z
          .object({
            name: nameFieldSchema,
            password: passwordFieldSchema,
          })
          .strict()
      )
      .max(17),
    confirmed: z.literal(true),
  })
  .strict();

export type SetupPayload = z.infer<typeof setupPayloadSchema>;

const loginPayloadSchema = z
  .object({
    name: nameFieldSchema,
    password: z.string().min(1).max(200),
  })
  .strict();

const stepBodySchema = z
  .object({
    challengeId: z.string().min(10).max(200),
    step: z.number().int().min(1).max(5),
    answer: z.string().max(300),
  })
  .strict();

const createFamilyAccountSchema = z
  .object({
    name: nameFieldSchema,
    password: passwordFieldSchema,
    relationship: z.enum(['father', 'brother', 'family']).optional(),
  })
  .strict();

const renameAccountSchema = z
  .object({
    name: nameFieldSchema,
  })
  .strict();

const resetPasswordSchema = z
  .object({
    password: passwordFieldSchema,
  })
  .strict();

const accountStatusSchema = z
  .object({
    disabled: z.boolean(),
  })
  .strict();

export function createAuthService(options: AuthServiceOptions = {}) {
  // Use in-memory SQLite store when unit tests inject synthetic stepHashes without providing a store.
  const store: AuthStore =
    options.store ?? createSqliteAuthStore(options.stepHashes ? ':memory:' : undefined);

  const persistedSecret = store.getSetupState().sessionSecret;
  const sessionSecret =
    options.sessionSecret ||
    process.env.OWNER_SESSION_SECRET?.trim() ||
    persistedSecret;

  const maxFailedAttempts = options.maxFailedAttempts ?? 5;
  const failureWindowMs = options.failureWindowMs ?? 15 * 60 * 1000;
  const lockoutDurationMs = options.lockoutDurationMs ?? 15 * 60 * 1000;
  const maxRequestsPerMinute = options.maxRequestsPerMinute ?? 30;
  const challengeTtlMs = options.challengeTtlMs ?? 5 * 60 * 1000;
  const sessionIdleTtlMs = options.sessionIdleTtlMs ?? 30 * 60 * 1000;
  const sessionMaxTtlMs = options.sessionMaxTtlMs ?? 8 * 60 * 60 * 1000;
  const minDenyDelayMs = options.minDenyDelayMs ?? 250;
  const now = options.now ?? (() => Date.now());

  function getEnvOverrideHashes(): string[] | null {
    const source = options.stepHashes ?? getEnvStepHashes();
    if (source.length !== 5) return null;
    if (!source.every((h) => isValidArgon2idHash(h))) return null;
    return source as string[];
  }

  function isEnvOverrideActive(): boolean {
    return getEnvOverrideHashes() !== null;
  }

  function getConfiguredHashes(): string[] | null {
    const envHashes = getEnvOverrideHashes();
    if (envHashes) return envHashes;
    const state = store.getSetupState();
    if (state.initialized && state.stepHashes && state.stepHashes.every((h) => isValidArgon2idHash(h))) {
      return state.stepHashes;
    }
    return null;
  }

  function isConfigured(): boolean {
    return getConfiguredHashes() !== null;
  }

  function needsSetup(): boolean {
    if (isEnvOverrideActive()) return false;
    return !store.getSetupState().initialized;
  }

  function getLockoutRetrySeconds(clientKey: string): number {
    const bucket = store.getRateBucket(clientKey);
    const t = now();
    if (bucket.lockedUntil > t) {
      return Math.max(1, Math.ceil((bucket.lockedUntil - t) / 1000));
    }
    return 0;
  }

  function checkBurstLimit(clientKey: string): boolean {
    const bucket = store.getRateBucket(clientKey);
    const t = now();
    const cutoff = t - 60_000;
    bucket.requestTimestamps = bucket.requestTimestamps.filter((ts) => ts > cutoff);
    if (bucket.requestTimestamps.length >= maxRequestsPerMinute) {
      store.saveRateBucket(clientKey, bucket);
      return false;
    }
    bucket.requestTimestamps.push(t);
    store.saveRateBucket(clientKey, bucket);
    return true;
  }

  function recordFailure(clientKey: string): { locked: boolean; retryAfterSeconds: number } {
    const bucket = store.getRateBucket(clientKey);
    const t = now();
    const cutoff = t - failureWindowMs;
    bucket.failedAttempts = bucket.failedAttempts.filter((ts) => ts > cutoff);
    bucket.failedAttempts.push(t);
    if (bucket.failedAttempts.length >= maxFailedAttempts) {
      bucket.lockedUntil = t + lockoutDurationMs;
      bucket.failedAttempts = [];
      store.saveRateBucket(clientKey, bucket);
      return {
        locked: true,
        retryAfterSeconds: Math.max(1, Math.ceil(lockoutDurationMs / 1000)),
      };
    }
    store.saveRateBucket(clientKey, bucket);
    return { locked: false, retryAfterSeconds: 0 };
  }

  function clearFailures(clientKey: string): void {
    const bucket = store.getRateBucket(clientKey);
    if (bucket.failedAttempts.length > 0 || bucket.lockedUntil > 0) {
      bucket.failedAttempts = [];
      bucket.lockedUntil = 0;
      store.saveRateBucket(clientKey, bucket);
    }
  }

  async function enforceDelay(startedAt: number): Promise<void> {
    if (minDenyDelayMs <= 0) return;
    const elapsed = Date.now() - startedAt;
    if (elapsed < minDenyDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, minDenyDelayMs - elapsed));
    }
  }

  function createPersistentSession(user: AuthUser, userAgent: string): string {
    const t = now();
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = digestValue(sessionSecret, rawToken);
    store.createSession({
      tokenHash,
      accountId: user.id,
      role: user.role,
      userAgentHash: digestValue(sessionSecret, userAgent),
      createdAt: t,
      lastSeenAt: t,
      expiresAt: t + sessionMaxTtlMs,
    });
    return rawToken;
  }

  function resolveOwnerAccount(): AuthUser {
    const accounts = store.listAccounts();
    const owner = accounts.find((a) => a.role === 'owner');
    if (owner) {
      return {
        id: owner.id,
        name: owner.name,
        role: 'owner',
        relationship: 'owner',
      };
    }
    return {
      id: 'env-owner',
      name: 'Owner',
      role: 'owner',
      relationship: 'owner',
    };
  }

  async function completeSetup(payload: SetupPayload, clientKey: string) {
    if (isEnvOverrideActive() || !needsSetup()) {
      return {
        status: 409 as const,
        body: { ok: false, error: 'Initial setup has already been completed.' },
      };
    }

    if (!checkBurstLimit(clientKey)) {
      return {
        status: 429 as const,
        body: { ok: false, error: 'Too many requests. Please wait a moment and try again.' },
      };
    }

    const expectedAdditional = payload.totalFamilyMembers - 3;
    if (payload.additionalMembers.length !== expectedAdditional) {
      return {
        status: 400 as const,
        body: {
          ok: false,
          error: `Please provide credentials for all ${expectedAdditional} remaining family member${expectedAdditional === 1 ? '' : 's'} (total family count: ${payload.totalFamilyMembers}).`,
        },
      };
    }

    const draftEntries: Array<{
      name: string;
      password: string;
      role: AccountRole;
      relationship: AccountRelationship;
    }> = [
      { name: cleanDisplayName(payload.ownerName), password: payload.ownerPassword, role: 'owner', relationship: 'owner' },
      { name: cleanDisplayName(payload.fatherName), password: payload.fatherPassword, role: 'family', relationship: 'father' },
      { name: cleanDisplayName(payload.brotherName), password: payload.brotherPassword, role: 'family', relationship: 'brother' },
      ...payload.additionalMembers.map((m) => ({
        name: cleanDisplayName(m.name),
        password: m.password,
        role: 'family' as const,
        relationship: 'family' as const,
      })),
    ];

    const seenNames = new Set<string>();
    for (const entry of draftEntries) {
      const normalized = normalizeAccountName(entry.name);
      if (seenNames.has(normalized)) {
        return {
          status: 400 as const,
          body: {
            ok: false,
            error: `Each account must have a unique name. Duplicate name found: "${entry.name}".`,
          },
        };
      }
      seenNames.add(normalized);
    }

    const accounts: InitialSetupAccountInput[] = [];
    for (const entry of draftEntries) {
      const passwordHash = await hashPassword(entry.password);
      accounts.push({
        id: crypto.randomUUID(),
        name: entry.name,
        normalizedName: normalizeAccountName(entry.name),
        role: entry.role,
        relationship: entry.relationship,
        passwordHash,
      });
    }

    const stepHashes: [string, string, string, string, string] = [
      await hashOwnerAnswer(1, draftEntries[0].name),
      await hashOwnerAnswer(2, String(payload.totalFamilyMembers)),
      await hashOwnerAnswer(3, draftEntries[1].name),
      await hashOwnerAnswer(4, draftEntries[2].name),
      await hashOwnerAnswer(5, payload.ownerPassword),
    ];

    const t = now();
    const res = store.completeInitialSetup({
      expectedFamilyCount: payload.totalFamilyMembers,
      stepHashes,
      accounts,
      completedAt: t,
    });

    if (!res.ok) {
      if (res.reason === 'ALREADY_INITIALIZED') {
        return {
          status: 409 as const,
          body: { ok: false, error: 'Initial setup has already been completed.' },
        };
      }
      return {
        status: 400 as const,
        body: { ok: false, error: 'Account names must be unique.' },
      };
    }

    store.logActivity({
      accountId: accounts[0].id,
      accountName: accounts[0].name,
      eventType: 'setup_completed',
      detail: `Owner setup completed with ${accounts.length} account(s) (family count: ${payload.totalFamilyMembers}).`,
      createdAt: t,
    });

    return {
      status: 201 as const,
      body: {
        ok: true,
        ownerName: accounts[0].name,
        accountsCreated: accounts.length,
        accountNames: accounts.map((a) => ({ name: a.name, role: a.role, relationship: a.relationship })),
      },
    };
  }

  function startChallenge(clientKey: string, userAgent: string) {
    if (!isConfigured()) {
      return {
        status: 503 as const,
        body: {
          ok: false,
          needsSetup: needsSetup(),
          error: needsSetup()
            ? 'First-time owner setup is required before signing in.'
            : 'Owner authentication credentials are not configured on the server.',
        },
      };
    }

    const retry = getLockoutRetrySeconds(clientKey);
    if (retry > 0) {
      return {
        status: 429 as const,
        body: {
          ok: false,
          locked: true,
          retryAfterSeconds: retry,
          message: `Too many failed attempts. Access temporarily locked. Try again in ${retry}s.`,
        },
      };
    }

    if (!checkBurstLimit(clientKey)) {
      return {
        status: 429 as const,
        body: {
          ok: false,
          locked: false,
          retryAfterSeconds: 60,
          message: 'Too many requests. Please wait a moment and try again.',
        },
      };
    }

    const rawId = crypto.randomBytes(32).toString('base64url');
    const challengeHash = digestValue(sessionSecret, rawId);
    const t = now();
    store.saveChallenge({
      challengeHash,
      currentStep: 1,
      clientKey,
      userAgentHash: digestValue(sessionSecret, userAgent),
      createdAt: t,
      expiresAt: t + challengeTtlMs,
    });

    const first = AUTH_STEPS[0];
    return {
      status: 200 as const,
      body: {
        ok: true,
        challengeId: rawId,
        step: first.step,
        totalSteps: 5,
        prompt: first.prompt,
        inputType: first.inputType,
        placeholder: first.placeholder,
      },
    };
  }

  async function verifyStep(
    rawChallengeId: string,
    step: number,
    rawAnswer: string,
    clientKey: string,
    userAgent: string
  ) {
    const startedAt = Date.now();
    const hashes = getConfiguredHashes();
    if (!hashes) {
      return {
        status: 503 as const,
        body: {
          ok: false,
          needsSetup: needsSetup(),
          error: needsSetup()
            ? 'First-time owner setup is required before signing in.'
            : 'Owner authentication credentials are not configured on the server.',
        },
      };
    }

    const retry = getLockoutRetrySeconds(clientKey);
    if (retry > 0) {
      await enforceDelay(startedAt);
      return {
        status: 429 as const,
        body: {
          ok: false,
          locked: true,
          reset: true,
          retryAfterSeconds: retry,
          message: `Too many failed attempts. Access temporarily locked. Try again in ${retry}s.`,
        },
      };
    }

    if (!checkBurstLimit(clientKey)) {
      await enforceDelay(startedAt);
      return {
        status: 429 as const,
        body: {
          ok: false,
          locked: false,
          retryAfterSeconds: 60,
          message: 'Too many requests. Please wait a moment and try again.',
        },
      };
    }

    const challengeHash = digestValue(sessionSecret, rawChallengeId);
    const record = store.getChallenge(challengeHash);
    const uaHash = digestValue(sessionSecret, userAgent);
    const t = now();

    const failResponse = async () => {
      store.deleteChallenge(challengeHash);
      const failureState = recordFailure(clientKey);
      store.logActivity({
        accountId: null,
        accountName: 'Owner Verification',
        eventType: failureState.locked ? 'lockout_triggered' : 'verification_failed',
        detail: failureState.locked
          ? '5-step verification failed — client temporarily locked.'
          : '5-step verification denied.',
        createdAt: t,
      });
      await enforceDelay(startedAt);
      if (failureState.locked) {
        return {
          status: 429 as const,
          body: {
            ok: false,
            denied: true,
            locked: true,
            reset: true,
            retryAfterSeconds: failureState.retryAfterSeconds,
            message: `${DENIED_MESSAGE} Too many failed attempts — locked for ${Math.ceil(
              failureState.retryAfterSeconds / 60
            )} minutes.`,
          },
        };
      }
      return {
        status: 401 as const,
        body: {
          ok: false,
          denied: true,
          reset: true,
          message: DENIED_MESSAGE,
        },
      };
    };

    // Deny missing, expired, hijacked, or out-of-order (step-skipping) challenges immediately.
    if (
      !record ||
      record.expiresAt <= t ||
      record.clientKey !== clientKey ||
      !safeEqualHex(record.userAgentHash, uaHash) ||
      step !== record.currentStep
    ) {
      return failResponse();
    }

    const targetHash = hashes[step - 1];
    const normalized = normalizeStepAnswer(step, rawAnswer);
    let matches = false;
    try {
      matches = normalized.length > 0 && (await argon2Verify(targetHash, normalized));
    } catch {
      matches = false;
    }

    if (!matches) {
      return failResponse();
    }

    if (step < 5) {
      const nextStep = (step + 1) as 2 | 3 | 4 | 5;
      store.updateChallengeStep(challengeHash, nextStep, t + challengeTtlMs);
      const meta = AUTH_STEPS[nextStep - 1];
      return {
        status: 200 as const,
        body: {
          ok: true,
          authenticated: false,
          step: meta.step,
          totalSteps: 5,
          prompt: meta.prompt,
          inputType: meta.inputType,
          placeholder: meta.placeholder,
        },
      };
    }

    // All 5 steps verified — destroy challenge, clear failure counters, mint persistent session token.
    store.deleteChallenge(challengeHash);
    clearFailures(clientKey);

    const user = resolveOwnerAccount();
    if (user.id !== 'env-owner') {
      store.touchAccountLogin(user.id, t);
    }
    const sessionToken = createPersistentSession(user, userAgent);

    store.logActivity({
      accountId: user.id === 'env-owner' ? null : user.id,
      accountName: user.name,
      eventType: 'login_success',
      detail: 'Signed in via 5-step owner verification.',
      createdAt: t,
    });

    return {
      status: 200 as const,
      sessionToken,
      body: {
        ok: true,
        authenticated: true,
        token: sessionToken,
        account: user,
      },
    };
  }

  async function loginWithPassword(
    rawName: string,
    rawPassword: string,
    clientKey: string,
    userAgent: string
  ) {
    const startedAt = Date.now();
    if (needsSetup()) {
      return {
        status: 503 as const,
        body: {
          ok: false,
          needsSetup: true,
          error: 'First-time owner setup is required before signing in.',
        },
      };
    }

    const retry = getLockoutRetrySeconds(clientKey);
    if (retry > 0) {
      await enforceDelay(startedAt);
      return {
        status: 429 as const,
        body: {
          ok: false,
          locked: true,
          retryAfterSeconds: retry,
          message: `Too many failed attempts. Access temporarily locked. Try again in ${retry}s.`,
        },
      };
    }

    if (!checkBurstLimit(clientKey)) {
      await enforceDelay(startedAt);
      return {
        status: 429 as const,
        body: {
          ok: false,
          locked: false,
          retryAfterSeconds: 60,
          message: 'Too many requests. Please wait a moment and try again.',
        },
      };
    }

    const normalized = normalizeAccountName(rawName);
    const account = store.getAccountByNormalizedName(normalized);
    const t = now();

    const failLogin = async (reason: string, accountId: string | null, accountName: string) => {
      const failureState = recordFailure(clientKey);
      store.logActivity({
        accountId,
        accountName,
        eventType: failureState.locked ? 'lockout_triggered' : 'login_failed',
        detail: failureState.locked ? `${reason} — client temporarily locked.` : reason,
        createdAt: t,
      });
      await enforceDelay(startedAt);
      if (failureState.locked) {
        return {
          status: 429 as const,
          body: {
            ok: false,
            denied: true,
            locked: true,
            retryAfterSeconds: failureState.retryAfterSeconds,
            message: `${INVALID_LOGIN_MESSAGE} Too many failed attempts — locked for ${Math.ceil(
              failureState.retryAfterSeconds / 60
            )} minutes.`,
          },
        };
      }
      return {
        status: 401 as const,
        body: {
          ok: false,
          denied: true,
          message: INVALID_LOGIN_MESSAGE,
        },
      };
    };

    if (!account) {
      const dummyHash = await dummyHashPromise;
      try {
        await argon2Verify(dummyHash, rawPassword);
      } catch {
        // Ignore timing-equalization error.
      }
      return failLogin('Password login failed (account not matched).', null, cleanDisplayName(rawName).slice(0, 60) || 'Unknown');
    }

    let passwordMatches = false;
    try {
      passwordMatches = await argon2Verify(account.passwordHash, rawPassword);
    } catch {
      passwordMatches = false;
    }

    if (!passwordMatches) {
      return failLogin('Password login failed (wrong password).', account.id, account.name);
    }

    if (account.disabled) {
      return failLogin('Password login blocked (account disabled).', account.id, account.name);
    }

    clearFailures(clientKey);
    store.touchAccountLogin(account.id, t);

    const user: AuthUser = {
      id: account.id,
      name: account.name,
      role: account.role,
      relationship: account.relationship,
    };
    const sessionToken = createPersistentSession(user, userAgent);

    store.logActivity({
      accountId: account.id,
      accountName: account.name,
      eventType: 'login_success',
      detail: `Signed in with account password (${account.role}).`,
      createdAt: t,
    });

    return {
      status: 200 as const,
      sessionToken,
      body: {
        ok: true,
        authenticated: true,
        token: sessionToken,
        account: user,
      },
    };
  }

  function resolveSessionUser(rawToken: string | undefined, userAgent?: string): AuthUser | null {
    if (!rawToken || rawToken.length < 16) return null;
    const tokenHash = digestValue(sessionSecret, rawToken);
    const record = store.getSession(tokenHash);
    if (!record) return null;

    const t = now();
    if (
      t - record.lastSeenAt > sessionIdleTtlMs ||
      t - record.createdAt > sessionMaxTtlMs ||
      record.expiresAt <= t
    ) {
      store.deleteSession(tokenHash);
      return null;
    }

    if (userAgent !== undefined) {
      const uaHash = digestValue(sessionSecret, userAgent);
      if (!safeEqualHex(record.userAgentHash, uaHash)) {
        return null;
      }
    }

    if (record.accountId === 'env-owner') {
      store.touchSession(tokenHash, t);
      return {
        id: 'env-owner',
        name: 'Owner',
        role: 'owner',
        relationship: 'owner',
      };
    }

    const account = store.getAccountById(record.accountId);
    if (!account || account.disabled) {
      store.deleteSession(tokenHash);
      return null;
    }

    store.touchSession(tokenHash, t);
    return {
      id: account.id,
      name: account.name,
      role: account.role,
      relationship: account.relationship,
    };
  }

  function validateSession(rawToken: string | undefined, userAgent?: string): boolean {
    return resolveSessionUser(rawToken, userAgent) !== null;
  }

  function revokeSession(rawToken: string | undefined): void {
    if (!rawToken) return;
    const tokenHash = digestValue(sessionSecret, rawToken);
    const existing = store.getSession(tokenHash);
    store.deleteSession(tokenHash);
    if (existing) {
      const account = existing.accountId === 'env-owner' ? null : store.getAccountById(existing.accountId);
      store.logActivity({
        accountId: account ? account.id : null,
        accountName: account ? account.name : 'Owner',
        eventType: 'logout',
        detail: 'Signed out and session invalidated.',
        createdAt: now(),
      });
    }
  }

  function listManagedAccounts() {
    const state = store.getSetupState();
    return {
      accounts: store.listAccounts(),
      expectedFamilyCount: state.expectedFamilyCount,
    };
  }

  async function addFamilyAccount(
    actor: AuthUser,
    input: { name: string; password: string; relationship?: 'father' | 'brother' | 'family' }
  ) {
    const displayName = cleanDisplayName(input.name);
    const normalizedName = normalizeAccountName(displayName);
    const passwordHash = await hashPassword(input.password);
    const t = now();

    // Role is strictly hardcoded to 'family' server-side; privilege escalation is impossible.
    const res = store.createAccount({
      id: crypto.randomUUID(),
      name: displayName,
      normalizedName,
      role: 'family',
      relationship: input.relationship ?? 'family',
      passwordHash,
      createdAt: t,
    });

    if (!res.ok) {
      return { status: 409 as const, body: { error: 'An account with that name already exists.' } };
    }

    store.logActivity({
      accountId: actor.id === 'env-owner' ? null : actor.id,
      accountName: actor.name,
      eventType: 'account_created',
      detail: `Added family account "${res.account.name}" (${res.account.relationship}).`,
      createdAt: t,
    });

    return { status: 201 as const, body: { account: res.account } };
  }

  async function renameManagedAccount(actor: AuthUser, targetId: string, rawName: string) {
    const target = store.getAccountById(targetId);
    if (!target) {
      return { status: 404 as const, body: { error: 'Account not found.' } };
    }
    const displayName = cleanDisplayName(rawName);
    const normalizedName = normalizeAccountName(displayName);
    const t = now();

    const res = store.renameAccount(targetId, displayName, normalizedName, t);
    if (!res.ok) {
      if (res.reason === 'DUPLICATE_NAME') {
        return { status: 409 as const, body: { error: 'An account with that name already exists.' } };
      }
      return { status: 404 as const, body: { error: 'Account not found.' } };
    }

    // Keep 5-step verification Step 1 hash synced if the owner renamed their own account.
    if (target.role === 'owner' && !isEnvOverrideActive()) {
      store.updateOwnerStepHash(1, await hashOwnerAnswer(1, displayName));
    }

    store.logActivity({
      accountId: actor.id === 'env-owner' ? null : actor.id,
      accountName: actor.name,
      eventType: 'account_renamed',
      detail: `Renamed account "${target.name}" to "${displayName}".`,
      createdAt: t,
    });

    return { status: 200 as const, body: { account: res.account } };
  }

  async function resetManagedPassword(actor: AuthUser, targetId: string, newPassword: string) {
    const target = store.getAccountById(targetId);
    if (!target) {
      return { status: 404 as const, body: { error: 'Account not found.' } };
    }
    const passwordHash = await hashPassword(newPassword);
    const t = now();
    store.updateAccountPassword(targetId, passwordHash, t);

    // Keep 5-step verification Step 5 hash synced if the owner reset their own password.
    if (target.role === 'owner' && !isEnvOverrideActive()) {
      store.updateOwnerStepHash(5, await hashOwnerAnswer(5, newPassword));
    }

    // Revoke existing sessions for the target account so old credentials cannot remain active.
    store.deleteSessionsForAccount(targetId);

    store.logActivity({
      accountId: actor.id === 'env-owner' ? null : actor.id,
      accountName: actor.name,
      eventType: 'password_reset',
      detail: `Password reset for "${target.name}". Active sessions revoked.`,
      createdAt: t,
    });

    return { status: 200 as const, body: { ok: true, sessionsRevoked: true } };
  }

  function setManagedAccountDisabled(actor: AuthUser, targetId: string, disabled: boolean) {
    const target = store.getAccountById(targetId);
    if (!target) {
      return { status: 404 as const, body: { error: 'Account not found.' } };
    }
    if (target.role === 'owner') {
      return { status: 400 as const, body: { error: 'The primary owner account cannot be disabled.' } };
    }
    const t = now();
    store.setAccountDisabled(targetId, disabled, t);
    if (disabled) {
      store.deleteSessionsForAccount(targetId);
    }

    store.logActivity({
      accountId: actor.id === 'env-owner' ? null : actor.id,
      accountName: actor.name,
      eventType: disabled ? 'account_disabled' : 'account_reactivated',
      detail: disabled
        ? `Disabled account "${target.name}" and revoked active sessions.`
        : `Reactivated account "${target.name}".`,
      createdAt: t,
    });

    const updated = store.getAccountById(targetId);
    return {
      status: 200 as const,
      body: {
        ok: true,
        account: updated
          ? {
              id: updated.id,
              name: updated.name,
              role: updated.role,
              relationship: updated.relationship,
              disabled: updated.disabled,
              createdAt: updated.createdAt,
              updatedAt: updated.updatedAt,
              lastLoginAt: updated.lastLoginAt,
            }
          : null,
      },
    };
  }

  function deleteManagedAccount(actor: AuthUser, targetId: string) {
    const target = store.getAccountById(targetId);
    if (!target) {
      return { status: 404 as const, body: { error: 'Account not found.' } };
    }
    if (target.role === 'owner') {
      return { status: 400 as const, body: { error: 'The primary owner account cannot be removed.' } };
    }
    store.deleteAccount(targetId);
    store.logActivity({
      accountId: actor.id === 'env-owner' ? null : actor.id,
      accountName: actor.name,
      eventType: 'account_deleted',
      detail: `Removed family account "${target.name}".`,
      createdAt: now(),
    });
    return { status: 200 as const, body: { ok: true } };
  }

  function listActivity(limit = 100): ActivityLogEntry[] {
    return store.listActivity(limit);
  }

  function purgeExpired(): void {
    store.purgeExpired(now(), failureWindowMs);
  }

  function close(): void {
    store.close();
  }

  return {
    store,
    isConfigured,
    needsSetup,
    isEnvOverrideActive,
    getLockoutRetrySeconds,
    completeSetup,
    startChallenge,
    verifyStep,
    loginWithPassword,
    resolveSessionUser,
    validateSession,
    revokeSession,
    listManagedAccounts,
    addFamilyAccount,
    renameManagedAccount,
    resetManagedPassword,
    setManagedAccountDisabled,
    deleteManagedAccount,
    listActivity,
    purgeExpired,
    close,
  };
}

export const defaultAuthService = createAuthService();

// Periodically prune expired challenges/sessions without keeping the event loop alive on exit.
const cleanupTimer = setInterval(() => {
  defaultAuthService.purgeExpired();
}, 5 * 60 * 1000);
if (typeof cleanupTimer.unref === 'function') {
  cleanupTimer.unref();
}

function extractRequestToken(req: Request): { token: string | undefined; viaCookie: boolean } {
  const authHeader = req.headers['authorization'];
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return { token, viaCookie: false };
  }
  const cookies = parseCookies(req.headers['cookie']);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) return { token: cookieToken, viaCookie: true };
  return { token: undefined, viaCookie: false };
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const maxAgeSec = 8 * 60 * 60;
  if (isHttpsRequest(req)) {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${maxAgeSec}; SameSite=None; Secure; Partitioned`
    );
  } else {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${maxAgeSec}; SameSite=Lax`
    );
  }
}

function clearSessionCookie(req: Request, res: Response): void {
  if (isHttpsRequest(req)) {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; SameSite=None; Secure; Partitioned`
    );
  } else {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax`
    );
  }
}

export function createAuthRouter(service = defaultAuthService): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  router.get('/session', (req, res) => {
    const { token } = extractRequestToken(req);
    const user = service.resolveSessionUser(token, getUserAgent(req));
    const retryAfterSeconds = service.getLockoutRetrySeconds(getClientKey(req));
    res.json({
      authenticated: user !== null,
      needsSetup: service.needsSetup(),
      configured: service.isConfigured(),
      envOverrideActive: service.isEnvOverrideActive(),
      account: user,
      totalSteps: 5,
      locked: retryAfterSeconds > 0,
      retryAfterSeconds,
    });
  });

  router.post('/setup', async (req, res) => {
    if (!isSameOriginMutation(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request denied.' });
      return;
    }

    const parsed = setupPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      res.status(400).json({
        ok: false,
        error: firstIssue?.message || 'Invalid setup payload. Please check all fields and passwords.',
      });
      return;
    }

    try {
      const outcome = await service.completeSetup(parsed.data, getClientKey(req));
      res.status(outcome.status).json(outcome.body);
    } catch (err) {
      console.error('Owner setup error:', err instanceof Error ? err.message : 'Unknown error');
      res.status(500).json({ ok: false, error: 'Failed to complete server-side owner setup.' });
    }
  });

  router.post('/login', async (req, res) => {
    if (!isSameOriginMutation(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request denied.' });
      return;
    }

    const parsed = loginPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(401).json({
        ok: false,
        denied: true,
        message: INVALID_LOGIN_MESSAGE,
      });
      return;
    }

    const outcome = await service.loginWithPassword(
      parsed.data.name,
      parsed.data.password,
      getClientKey(req),
      getUserAgent(req)
    );

    if ('sessionToken' in outcome && outcome.sessionToken) {
      setSessionCookie(req, res, outcome.sessionToken);
    }

    res.status(outcome.status).json(outcome.body);
  });

  router.post('/start', (req, res) => {
    const outcome = service.startChallenge(getClientKey(req), getUserAgent(req));
    res.status(outcome.status).json(outcome.body);
  });

  router.post('/step', async (req, res) => {
    if (!isSameOriginMutation(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request denied.' });
      return;
    }

    const parsed = stepBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(401).json({
        ok: false,
        denied: true,
        reset: true,
        message: DENIED_MESSAGE,
      });
      return;
    }

    const outcome = await service.verifyStep(
      parsed.data.challengeId,
      parsed.data.step,
      parsed.data.answer,
      getClientKey(req),
      getUserAgent(req)
    );

    if ('sessionToken' in outcome && outcome.sessionToken) {
      setSessionCookie(req, res, outcome.sessionToken);
    }

    res.status(outcome.status).json(outcome.body);
  });

  router.post('/logout', (req, res) => {
    if (!isSameOriginMutation(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request denied.' });
      return;
    }
    const { token } = extractRequestToken(req);
    service.revokeSession(token);
    clearSessionCookie(req, res);
    res.json({ ok: true, authenticated: false });
  });

  return router;
}

export function createAdminRouter(service = defaultAuthService): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  router.get('/accounts', (_req, res) => {
    res.json(service.listManagedAccounts());
  });

  router.post('/accounts', async (req: AuthenticatedRequest, res) => {
    const parsed = createFamilyAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid account details.',
      });
      return;
    }
    const actor = req.authUser!;
    const outcome = await service.addFamilyAccount(actor, parsed.data);
    res.status(outcome.status).json(outcome.body);
  });

  router.patch('/accounts/:id', async (req: AuthenticatedRequest, res) => {
    const id = String(req.params.id ?? '').trim();
    if (!id || id.length > 100) {
      res.status(400).json({ error: 'Invalid account identifier.' });
      return;
    }
    const parsed = renameAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid account name.',
      });
      return;
    }
    const outcome = await service.renameManagedAccount(req.authUser!, id, parsed.data.name);
    res.status(outcome.status).json(outcome.body);
  });

  router.post('/accounts/:id/reset-password', async (req: AuthenticatedRequest, res) => {
    const id = String(req.params.id ?? '').trim();
    if (!id || id.length > 100) {
      res.status(400).json({ error: 'Invalid account identifier.' });
      return;
    }
    const parsed = resetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
      });
      return;
    }
    const outcome = await service.resetManagedPassword(req.authUser!, id, parsed.data.password);
    res.status(outcome.status).json(outcome.body);
  });

  router.post('/accounts/:id/status', (req: AuthenticatedRequest, res) => {
    const id = String(req.params.id ?? '').trim();
    if (!id || id.length > 100) {
      res.status(400).json({ error: 'Invalid account identifier.' });
      return;
    }
    const parsed = accountStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid account status payload.' });
      return;
    }
    const outcome = service.setManagedAccountDisabled(req.authUser!, id, parsed.data.disabled);
    res.status(outcome.status).json(outcome.body);
  });

  router.delete('/accounts/:id', (req: AuthenticatedRequest, res) => {
    const id = String(req.params.id ?? '').trim();
    if (!id || id.length > 100) {
      res.status(400).json({ error: 'Invalid account identifier.' });
      return;
    }
    const outcome = service.deleteManagedAccount(req.authUser!, id);
    res.status(outcome.status).json(outcome.body);
  });

  router.get('/activity', (_req, res) => {
    res.json({ logs: service.listActivity(100) });
  });

  return router;
}

export const authRouter = createAuthRouter();
export const adminRouter = createAdminRouter();

export function createRequireOwnerAuth(service = defaultAuthService) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const { token, viaCookie } = extractRequestToken(req);
    if (viaCookie && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    const user = service.resolveSessionUser(token, getUserAgent(req));
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    req.authUser = user;
    req.authToken = token;
    next();
  };
}

export function requireOwnerRole(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.authUser.role !== 'owner') {
    res.status(403).json({ error: 'Owner authorization is required for this action.' });
    return;
  }
  next();
}

export const requireOwnerAuth = createRequireOwnerAuth();
