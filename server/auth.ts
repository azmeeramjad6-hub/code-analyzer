import crypto from 'crypto';
import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { z } from 'zod';

export const DENIED_MESSAGE = 'ACCESS DENIED — Please enter all details correctly.';
export const SESSION_COOKIE_NAME = 'ca_owner_session';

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

export function normalizeStepAnswer(step: number, raw: string): string {
  // Password (step 5) is strictly exact and case-sensitive.
  if (step === 5) return raw;
  // Family count (step 2) is trimmed without lowercasing.
  if (step === 2) return raw.trim();
  // Text identity questions (steps 1, 3, 4) normalize outer whitespace and casing only.
  return raw.trim().toLowerCase();
}

export async function hashOwnerAnswer(step: number, raw: string): Promise<string> {
  return argon2Hash(normalizeStepAnswer(step, raw), ARGON2ID_OPTIONS);
}

interface ChallengeRecord {
  currentStep: 1 | 2 | 3 | 4 | 5;
  clientKey: string;
  userAgentHash: string;
  createdAt: number;
  expiresAt: number;
}

interface SessionRecord {
  createdAt: number;
  lastSeenAt: number;
  userAgentHash: string;
}

interface RateBucket {
  failedAttempts: number[];
  lockedUntil: number;
  requestTimestamps: number[];
}

export interface AuthServiceOptions {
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

export function createAuthService(options: AuthServiceOptions = {}) {
  const sessionSecret =
    options.sessionSecret ||
    process.env.OWNER_SESSION_SECRET?.trim() ||
    crypto.randomBytes(32).toString('hex');

  const maxFailedAttempts = options.maxFailedAttempts ?? 5;
  const failureWindowMs = options.failureWindowMs ?? 15 * 60 * 1000;
  const lockoutDurationMs = options.lockoutDurationMs ?? 15 * 60 * 1000;
  const maxRequestsPerMinute = options.maxRequestsPerMinute ?? 30;
  const challengeTtlMs = options.challengeTtlMs ?? 5 * 60 * 1000;
  const sessionIdleTtlMs = options.sessionIdleTtlMs ?? 30 * 60 * 1000;
  const sessionMaxTtlMs = options.sessionMaxTtlMs ?? 8 * 60 * 60 * 1000;
  const minDenyDelayMs = options.minDenyDelayMs ?? 250;
  const now = options.now ?? (() => Date.now());

  const challenges = new Map<string, ChallengeRecord>();
  const sessions = new Map<string, SessionRecord>();
  const rateBuckets = new Map<string, RateBucket>();

  function getConfiguredHashes(): string[] | null {
    const source = options.stepHashes ?? getEnvStepHashes();
    if (source.length !== 5) return null;
    if (!source.every((h) => isValidArgon2idHash(h))) return null;
    return source as string[];
  }

  function isConfigured(): boolean {
    return getConfiguredHashes() !== null;
  }

  function getBucket(clientKey: string): RateBucket {
    let bucket = rateBuckets.get(clientKey);
    if (!bucket) {
      bucket = { failedAttempts: [], lockedUntil: 0, requestTimestamps: [] };
      rateBuckets.set(clientKey, bucket);
    }
    return bucket;
  }

  function getLockoutRetrySeconds(clientKey: string): number {
    const bucket = rateBuckets.get(clientKey);
    if (!bucket) return 0;
    const t = now();
    if (bucket.lockedUntil > t) {
      return Math.max(1, Math.ceil((bucket.lockedUntil - t) / 1000));
    }
    return 0;
  }

  function checkBurstLimit(clientKey: string): boolean {
    const bucket = getBucket(clientKey);
    const t = now();
    const cutoff = t - 60_000;
    bucket.requestTimestamps = bucket.requestTimestamps.filter((ts) => ts > cutoff);
    if (bucket.requestTimestamps.length >= maxRequestsPerMinute) {
      return false;
    }
    bucket.requestTimestamps.push(t);
    return true;
  }

  function recordFailure(clientKey: string): { locked: boolean; retryAfterSeconds: number } {
    const bucket = getBucket(clientKey);
    const t = now();
    const cutoff = t - failureWindowMs;
    bucket.failedAttempts = bucket.failedAttempts.filter((ts) => ts > cutoff);
    bucket.failedAttempts.push(t);
    if (bucket.failedAttempts.length >= maxFailedAttempts) {
      bucket.lockedUntil = t + lockoutDurationMs;
      bucket.failedAttempts = [];
      return {
        locked: true,
        retryAfterSeconds: Math.max(1, Math.ceil(lockoutDurationMs / 1000)),
      };
    }
    return { locked: false, retryAfterSeconds: 0 };
  }

  function clearFailures(clientKey: string): void {
    const bucket = rateBuckets.get(clientKey);
    if (bucket) {
      bucket.failedAttempts = [];
      bucket.lockedUntil = 0;
    }
  }

  async function enforceDelay(startedAt: number): Promise<void> {
    if (minDenyDelayMs <= 0) return;
    const elapsed = Date.now() - startedAt;
    if (elapsed < minDenyDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, minDenyDelayMs - elapsed));
    }
  }

  function startChallenge(clientKey: string, userAgent: string) {
    if (!isConfigured()) {
      return {
        status: 503 as const,
        body: { ok: false, error: 'Owner authentication credentials are not configured on the server.' },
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
    const hashedId = digestValue(sessionSecret, rawId);
    const t = now();
    challenges.set(hashedId, {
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
        body: { ok: false, error: 'Owner authentication credentials are not configured on the server.' },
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

    const hashedChallengeId = digestValue(sessionSecret, rawChallengeId);
    const record = challenges.get(hashedChallengeId);
    const uaHash = digestValue(sessionSecret, userAgent);
    const t = now();

    const failResponse = async () => {
      challenges.delete(hashedChallengeId);
      const failureState = recordFailure(clientKey);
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
      record.currentStep = nextStep;
      record.expiresAt = t + challengeTtlMs;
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

    // All 5 steps verified — destroy challenge, clear failure counters, mint fresh session token.
    challenges.delete(hashedChallengeId);
    clearFailures(clientKey);

    const sessionToken = crypto.randomBytes(32).toString('base64url');
    const hashedSession = digestValue(sessionSecret, sessionToken);
    sessions.set(hashedSession, {
      createdAt: t,
      lastSeenAt: t,
      userAgentHash: uaHash,
    });

    return {
      status: 200 as const,
      sessionToken,
      body: {
        ok: true,
        authenticated: true,
        token: sessionToken,
      },
    };
  }

  function validateSession(rawToken: string | undefined, userAgent?: string): boolean {
    if (!rawToken || rawToken.length < 16) return false;
    const hashed = digestValue(sessionSecret, rawToken);
    const record = sessions.get(hashed);
    if (!record) return false;
    const t = now();
    if (t - record.lastSeenAt > sessionIdleTtlMs || t - record.createdAt > sessionMaxTtlMs) {
      sessions.delete(hashed);
      return false;
    }
    if (userAgent !== undefined) {
      const uaHash = digestValue(sessionSecret, userAgent);
      if (!safeEqualHex(record.userAgentHash, uaHash)) {
        return false;
      }
    }
    record.lastSeenAt = t;
    return true;
  }

  function revokeSession(rawToken: string | undefined): void {
    if (!rawToken) return;
    const hashed = digestValue(sessionSecret, rawToken);
    sessions.delete(hashed);
  }

  function purgeExpired(): void {
    const t = now();
    for (const [id, rec] of challenges.entries()) {
      if (rec.expiresAt <= t) challenges.delete(id);
    }
    for (const [id, rec] of sessions.entries()) {
      if (t - rec.lastSeenAt > sessionIdleTtlMs || t - rec.createdAt > sessionMaxTtlMs) {
        sessions.delete(id);
      }
    }
    for (const [key, bucket] of rateBuckets.entries()) {
      bucket.failedAttempts = bucket.failedAttempts.filter((ts) => ts > t - failureWindowMs);
      bucket.requestTimestamps = bucket.requestTimestamps.filter((ts) => ts > t - 60_000);
      if (
        bucket.failedAttempts.length === 0 &&
        bucket.requestTimestamps.length === 0 &&
        bucket.lockedUntil <= t
      ) {
        rateBuckets.delete(key);
      }
    }
  }

  return {
    isConfigured,
    getLockoutRetrySeconds,
    startChallenge,
    verifyStep,
    validateSession,
    revokeSession,
    purgeExpired,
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

const stepBodySchema = z.object({
  challengeId: z.string().min(10).max(200),
  step: z.number().int().min(1).max(5),
  answer: z.string().max(300),
});

export function createAuthRouter(service = defaultAuthService): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  router.get('/session', (req, res) => {
    const { token } = extractRequestToken(req);
    const authenticated = service.validateSession(token, getUserAgent(req));
    const retryAfterSeconds = service.getLockoutRetrySeconds(getClientKey(req));
    res.json({
      authenticated,
      configured: service.isConfigured(),
      totalSteps: 5,
      locked: retryAfterSeconds > 0,
      retryAfterSeconds,
    });
  });

  router.post('/start', (req, res) => {
    const outcome = service.startChallenge(getClientKey(req), getUserAgent(req));
    res.status(outcome.status).json(outcome.body);
  });

  router.post('/step', async (req, res) => {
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
    const { token } = extractRequestToken(req);
    service.revokeSession(token);
    clearSessionCookie(req, res);
    res.json({ ok: true, authenticated: false });
  });

  return router;
}

export const authRouter = createAuthRouter();

export function createRequireOwnerAuth(service = defaultAuthService) {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const { token, viaCookie } = extractRequestToken(req);
    if (viaCookie && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request denied.' });
      return;
    }
    if (!service.validateSession(token, getUserAgent(req))) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    next();
  };
}

export const requireOwnerAuth = createRequireOwnerAuth();
