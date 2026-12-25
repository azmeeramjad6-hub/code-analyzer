import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

export type AccountRole = 'owner' | 'family';
export type AccountRelationship = 'owner' | 'father' | 'brother' | 'family';

export interface StoredAccount {
  id: string;
  name: string;
  normalizedName: string;
  role: AccountRole;
  relationship: AccountRelationship;
  passwordHash: string;
  disabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastLoginAt: number | null;
}

export interface PublicAccount {
  id: string;
  name: string;
  role: AccountRole;
  relationship: AccountRelationship;
  disabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastLoginAt: number | null;
}

export interface SetupStateRecord {
  initialized: boolean;
  expectedFamilyCount: number;
  stepHashes: [string, string, string, string, string] | null;
  sessionSecret: string;
  completedAt: number | null;
}

export interface StoredSession {
  tokenHash: string;
  accountId: string;
  role: AccountRole;
  userAgentHash: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

export interface StoredChallenge {
  challengeHash: string;
  currentStep: 1 | 2 | 3 | 4 | 5;
  clientKey: string;
  userAgentHash: string;
  createdAt: number;
  expiresAt: number;
}

export interface StoredRateBucket {
  failedAttempts: number[];
  lockedUntil: number;
  requestTimestamps: number[];
}

export interface ActivityLogEntry {
  id: number;
  accountId: string | null;
  accountName: string;
  eventType: string;
  detail: string;
  createdAt: number;
}

export interface InitialSetupAccountInput {
  id: string;
  name: string;
  normalizedName: string;
  role: AccountRole;
  relationship: AccountRelationship;
  passwordHash: string;
}

export interface CompleteInitialSetupInput {
  expectedFamilyCount: number;
  stepHashes: [string, string, string, string, string];
  accounts: InitialSetupAccountInput[];
  completedAt: number;
}

export interface AuthStore {
  getSetupState(): SetupStateRecord;
  completeInitialSetup(input: CompleteInitialSetupInput): { ok: true } | { ok: false; reason: 'ALREADY_INITIALIZED' | 'DUPLICATE_NAME' };
  updateOwnerStepHash(step: 1 | 5, hash: string): void;
  listAccounts(): PublicAccount[];
  getAccountById(id: string): StoredAccount | null;
  getAccountByNormalizedName(normalizedName: string): StoredAccount | null;
  createAccount(input: InitialSetupAccountInput & { createdAt: number }): { ok: true; account: PublicAccount } | { ok: false; reason: 'DUPLICATE_NAME' };
  renameAccount(id: string, name: string, normalizedName: string, updatedAt: number): { ok: true; account: PublicAccount } | { ok: false; reason: 'NOT_FOUND' | 'DUPLICATE_NAME' };
  updateAccountPassword(id: string, passwordHash: string, updatedAt: number): boolean;
  setAccountDisabled(id: string, disabled: boolean, updatedAt: number): boolean;
  touchAccountLogin(id: string, loggedInAt: number): void;
  deleteAccount(id: string): boolean;
  createSession(session: StoredSession): void;
  getSession(tokenHash: string): StoredSession | null;
  touchSession(tokenHash: string, lastSeenAt: number): void;
  deleteSession(tokenHash: string): void;
  deleteSessionsForAccount(accountId: string): void;
  saveChallenge(challenge: StoredChallenge): void;
  getChallenge(challengeHash: string): StoredChallenge | null;
  updateChallengeStep(challengeHash: string, nextStep: 1 | 2 | 3 | 4 | 5, expiresAt: number): void;
  deleteChallenge(challengeHash: string): void;
  getRateBucket(clientKey: string): StoredRateBucket;
  saveRateBucket(clientKey: string, bucket: StoredRateBucket): void;
  deleteRateBucket(clientKey: string): void;
  logActivity(entry: { accountId: string | null; accountName: string; eventType: string; detail: string; createdAt: number }): void;
  listActivity(limit?: number): ActivityLogEntry[];
  purgeExpired(nowMs: number, failureWindowMs: number): void;
  close(): void;
}

export function toPublicAccount(acc: StoredAccount): PublicAccount {
  return {
    id: acc.id,
    name: acc.name,
    role: acc.role,
    relationship: acc.relationship,
    disabled: acc.disabled,
    createdAt: acc.createdAt,
    updatedAt: acc.updatedAt,
    lastLoginAt: acc.lastLoginAt,
  };
}

function defaultDbPath(): string {
  const configured = process.env.AUTH_DB_PATH?.trim();
  if (configured) return configured;
  return path.resolve(process.cwd(), 'data', 'auth.db');
}

export function createSqliteAuthStore(dbPath: string = defaultDbPath()): AuthStore {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  const db = new DatabaseSync(dbPath);

  if (dbPath !== ':memory:') {
    try {
      fs.chmodSync(dbPath, 0o600);
    } catch {
      // Best-effort permission hardening on POSIX filesystems.
    }
  }

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS setup_state (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      initialized INTEGER NOT NULL DEFAULT 0,
      expected_family_count INTEGER NOT NULL DEFAULT 0,
      step1_hash TEXT,
      step2_hash TEXT,
      step3_hash TEXT,
      step4_hash TEXT,
      step5_hash TEXT,
      session_secret TEXT NOT NULL,
      completed_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL CHECK(role IN ('owner', 'family')),
      relationship TEXT NOT NULL CHECK(relationship IN ('owner', 'father', 'brother', 'family')),
      password_hash TEXT NOT NULL,
      disabled INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_login_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('owner', 'family')),
      user_agent_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS challenges (
      challenge_hash TEXT PRIMARY KEY,
      current_step INTEGER NOT NULL,
      client_key TEXT NOT NULL,
      user_agent_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rate_limits (
      client_key TEXT PRIMARY KEY,
      failed_attempts_json TEXT NOT NULL,
      locked_until INTEGER NOT NULL,
      request_timestamps_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT,
      account_name TEXT NOT NULL,
      event_type TEXT NOT NULL,
      detail TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_account_id ON sessions(account_id);
    CREATE INDEX IF NOT EXISTS idx_activity_created_at ON activity_logs(created_at DESC);
  `);

  // Ensure singleton setup_state row exists with a durable CSPRNG session secret.
  const existingState = db.prepare('SELECT id FROM setup_state WHERE id = 1').get();
  if (!existingState) {
    const generatedSecret = crypto.randomBytes(32).toString('hex');
    db.prepare(
      'INSERT INTO setup_state (id, initialized, expected_family_count, session_secret) VALUES (1, 0, 0, ?)'
    ).run(generatedSecret);
  }

  function mapAccountRow(row: Record<string, unknown>): StoredAccount {
    return {
      id: String(row.id),
      name: String(row.name),
      normalizedName: String(row.normalized_name),
      role: row.role === 'owner' ? 'owner' : 'family',
      relationship:
        row.relationship === 'owner' || row.relationship === 'father' || row.relationship === 'brother'
          ? row.relationship
          : 'family',
      passwordHash: String(row.password_hash),
      disabled: Number(row.disabled) === 1,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      lastLoginAt: row.last_login_at === null || row.last_login_at === undefined ? null : Number(row.last_login_at),
    };
  }

  function parseNumberArray(raw: unknown): number[] {
    if (typeof raw !== 'string') return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((n): n is number => typeof n === 'number' && Number.isFinite(n)) : [];
    } catch {
      return [];
    }
  }

  return {
    getSetupState(): SetupStateRecord {
      const row = db
        .prepare(
          'SELECT initialized, expected_family_count, step1_hash, step2_hash, step3_hash, step4_hash, step5_hash, session_secret, completed_at FROM setup_state WHERE id = 1'
        )
        .get() as Record<string, unknown> | undefined;

      if (!row) {
        return {
          initialized: false,
          expectedFamilyCount: 0,
          stepHashes: null,
          sessionSecret: crypto.randomBytes(32).toString('hex'),
          completedAt: null,
        };
      }

      const h1 = typeof row.step1_hash === 'string' ? row.step1_hash : null;
      const h2 = typeof row.step2_hash === 'string' ? row.step2_hash : null;
      const h3 = typeof row.step3_hash === 'string' ? row.step3_hash : null;
      const h4 = typeof row.step4_hash === 'string' ? row.step4_hash : null;
      const h5 = typeof row.step5_hash === 'string' ? row.step5_hash : null;
      const stepHashes = h1 && h2 && h3 && h4 && h5 ? ([h1, h2, h3, h4, h5] as [string, string, string, string, string]) : null;

      return {
        initialized: Number(row.initialized) === 1 && stepHashes !== null,
        expectedFamilyCount: Number(row.expected_family_count) || 0,
        stepHashes,
        sessionSecret: String(row.session_secret),
        completedAt: row.completed_at === null || row.completed_at === undefined ? null : Number(row.completed_at),
      };
    },

    completeInitialSetup(input) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const current = db.prepare('SELECT initialized FROM setup_state WHERE id = 1').get() as { initialized?: number } | undefined;
        const ownerExists = db.prepare("SELECT id FROM accounts WHERE role = 'owner' LIMIT 1").get();
        if (current && Number(current.initialized) === 1) {
          db.exec('ROLLBACK');
          return { ok: false, reason: 'ALREADY_INITIALIZED' as const };
        }
        if (ownerExists) {
          db.exec('ROLLBACK');
          return { ok: false, reason: 'ALREADY_INITIALIZED' as const };
        }

        const insertAcc = db.prepare(
          `INSERT INTO accounts (id, name, normalized_name, role, relationship, password_hash, disabled, created_at, updated_at, last_login_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, NULL)`
        );

        for (const acc of input.accounts) {
          insertAcc.run(
            acc.id,
            acc.name,
            acc.normalizedName,
            acc.role,
            acc.relationship,
            acc.passwordHash,
            input.completedAt,
            input.completedAt
          );
        }

        db.prepare(
          `UPDATE setup_state
           SET initialized = 1,
               expected_family_count = ?,
               step1_hash = ?,
               step2_hash = ?,
               step3_hash = ?,
               step4_hash = ?,
               step5_hash = ?,
               completed_at = ?
           WHERE id = 1`
        ).run(
          input.expectedFamilyCount,
          input.stepHashes[0],
          input.stepHashes[1],
          input.stepHashes[2],
          input.stepHashes[3],
          input.stepHashes[4],
          input.completedAt
        );

        db.exec('COMMIT');
        return { ok: true as const };
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Ignore rollback failure.
        }
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('UNIQUE constraint failed')) {
          return { ok: false, reason: 'DUPLICATE_NAME' as const };
        }
        throw err;
      }
    },

    updateOwnerStepHash(step, hash) {
      const col = step === 1 ? 'step1_hash' : 'step5_hash';
      db.prepare(`UPDATE setup_state SET ${col} = ? WHERE id = 1`).run(hash);
    },

    listAccounts() {
      const rows = db
        .prepare(
          `SELECT id, name, normalized_name, role, relationship, password_hash, disabled, created_at, updated_at, last_login_at
           FROM accounts
           ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, created_at ASC`
        )
        .all() as Array<Record<string, unknown>>;
      return rows.map((r) => toPublicAccount(mapAccountRow(r)));
    },

    getAccountById(id) {
      const row = db
        .prepare(
          `SELECT id, name, normalized_name, role, relationship, password_hash, disabled, created_at, updated_at, last_login_at
           FROM accounts WHERE id = ?`
        )
        .get(id) as Record<string, unknown> | undefined;
      return row ? mapAccountRow(row) : null;
    },

    getAccountByNormalizedName(normalizedName) {
      const row = db
        .prepare(
          `SELECT id, name, normalized_name, role, relationship, password_hash, disabled, created_at, updated_at, last_login_at
           FROM accounts WHERE normalized_name = ?`
        )
        .get(normalizedName) as Record<string, unknown> | undefined;
      return row ? mapAccountRow(row) : null;
    },

    createAccount(input) {
      try {
        db.prepare(
          `INSERT INTO accounts (id, name, normalized_name, role, relationship, password_hash, disabled, created_at, updated_at, last_login_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, NULL)`
        ).run(
          input.id,
          input.name,
          input.normalizedName,
          input.role,
          input.relationship,
          input.passwordHash,
          input.createdAt,
          input.createdAt
        );
        const created = this.getAccountById(input.id);
        return { ok: true as const, account: toPublicAccount(created!) };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('UNIQUE constraint failed')) {
          return { ok: false, reason: 'DUPLICATE_NAME' as const };
        }
        throw err;
      }
    },

    renameAccount(id, name, normalizedName, updatedAt) {
      const existing = this.getAccountById(id);
      if (!existing) return { ok: false, reason: 'NOT_FOUND' as const };
      try {
        db.prepare('UPDATE accounts SET name = ?, normalized_name = ?, updated_at = ? WHERE id = ?').run(
          name,
          normalizedName,
          updatedAt,
          id
        );
        const updated = this.getAccountById(id);
        return { ok: true as const, account: toPublicAccount(updated!) };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('UNIQUE constraint failed')) {
          return { ok: false, reason: 'DUPLICATE_NAME' as const };
        }
        throw err;
      }
    },

    updateAccountPassword(id, passwordHash, updatedAt) {
      const info = db
        .prepare('UPDATE accounts SET password_hash = ?, updated_at = ? WHERE id = ?')
        .run(passwordHash, updatedAt, id);
      return Number(info.changes) > 0;
    },

    setAccountDisabled(id, disabled, updatedAt) {
      const info = db
        .prepare('UPDATE accounts SET disabled = ?, updated_at = ? WHERE id = ?')
        .run(disabled ? 1 : 0, updatedAt, id);
      return Number(info.changes) > 0;
    },

    touchAccountLogin(id, loggedInAt) {
      db.prepare('UPDATE accounts SET last_login_at = ?, updated_at = ? WHERE id = ?').run(loggedInAt, loggedInAt, id);
    },

    deleteAccount(id) {
      db.prepare('DELETE FROM sessions WHERE account_id = ?').run(id);
      const info = db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
      return Number(info.changes) > 0;
    },

    createSession(session) {
      db.prepare(
        `INSERT INTO sessions (token_hash, account_id, role, user_agent_hash, created_at, last_seen_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        session.tokenHash,
        session.accountId,
        session.role,
        session.userAgentHash,
        session.createdAt,
        session.lastSeenAt,
        session.expiresAt
      );
    },

    getSession(tokenHash) {
      const row = db
        .prepare(
          'SELECT token_hash, account_id, role, user_agent_hash, created_at, last_seen_at, expires_at FROM sessions WHERE token_hash = ?'
        )
        .get(tokenHash) as Record<string, unknown> | undefined;
      if (!row) return null;
      return {
        tokenHash: String(row.token_hash),
        accountId: String(row.account_id),
        role: row.role === 'owner' ? 'owner' : 'family',
        userAgentHash: String(row.user_agent_hash),
        createdAt: Number(row.created_at),
        lastSeenAt: Number(row.last_seen_at),
        expiresAt: Number(row.expires_at),
      };
    },

    touchSession(tokenHash, lastSeenAt) {
      db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(lastSeenAt, tokenHash);
    },

    deleteSession(tokenHash) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    },

    deleteSessionsForAccount(accountId) {
      db.prepare('DELETE FROM sessions WHERE account_id = ?').run(accountId);
    },

    saveChallenge(challenge) {
      db.prepare(
        `INSERT OR REPLACE INTO challenges (challenge_hash, current_step, client_key, user_agent_hash, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        challenge.challengeHash,
        challenge.currentStep,
        challenge.clientKey,
        challenge.userAgentHash,
        challenge.createdAt,
        challenge.expiresAt
      );
    },

    getChallenge(challengeHash) {
      const row = db
        .prepare(
          'SELECT challenge_hash, current_step, client_key, user_agent_hash, created_at, expires_at FROM challenges WHERE challenge_hash = ?'
        )
        .get(challengeHash) as Record<string, unknown> | undefined;
      if (!row) return null;
      const step = Number(row.current_step);
      if (step < 1 || step > 5) return null;
      return {
        challengeHash: String(row.challenge_hash),
        currentStep: step as 1 | 2 | 3 | 4 | 5,
        clientKey: String(row.client_key),
        userAgentHash: String(row.user_agent_hash),
        createdAt: Number(row.created_at),
        expiresAt: Number(row.expires_at),
      };
    },

    updateChallengeStep(challengeHash, nextStep, expiresAt) {
      db.prepare('UPDATE challenges SET current_step = ?, expires_at = ? WHERE challenge_hash = ?').run(
        nextStep,
        expiresAt,
        challengeHash
      );
    },

    deleteChallenge(challengeHash) {
      db.prepare('DELETE FROM challenges WHERE challenge_hash = ?').run(challengeHash);
    },

    getRateBucket(clientKey) {
      const row = db
        .prepare('SELECT failed_attempts_json, locked_until, request_timestamps_json FROM rate_limits WHERE client_key = ?')
        .get(clientKey) as Record<string, unknown> | undefined;
      if (!row) {
        return { failedAttempts: [], lockedUntil: 0, requestTimestamps: [] };
      }
      return {
        failedAttempts: parseNumberArray(row.failed_attempts_json),
        lockedUntil: Number(row.locked_until) || 0,
        requestTimestamps: parseNumberArray(row.request_timestamps_json),
      };
    },

    saveRateBucket(clientKey, bucket) {
      db.prepare(
        `INSERT OR REPLACE INTO rate_limits (client_key, failed_attempts_json, locked_until, request_timestamps_json)
         VALUES (?, ?, ?, ?)`
      ).run(
        clientKey,
        JSON.stringify(bucket.failedAttempts),
        bucket.lockedUntil,
        JSON.stringify(bucket.requestTimestamps)
      );
    },

    deleteRateBucket(clientKey) {
      db.prepare('DELETE FROM rate_limits WHERE client_key = ?').run(clientKey);
    },

    logActivity(entry) {
      db.prepare(
        `INSERT INTO activity_logs (account_id, account_name, event_type, detail, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(entry.accountId, entry.accountName, entry.eventType, entry.detail, entry.createdAt);
    },

    listActivity(limit = 100) {
      const bounded = Math.max(1, Math.min(200, Math.floor(limit)));
      const rows = db
        .prepare(
          'SELECT id, account_id, account_name, event_type, detail, created_at FROM activity_logs ORDER BY created_at DESC, id DESC LIMIT ?'
        )
        .all(bounded) as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        id: Number(r.id),
        accountId: r.account_id === null || r.account_id === undefined ? null : String(r.account_id),
        accountName: String(r.account_name),
        eventType: String(r.event_type),
        detail: String(r.detail),
        createdAt: Number(r.created_at),
      }));
    },

    purgeExpired(nowMs, failureWindowMs) {
      db.prepare('DELETE FROM challenges WHERE expires_at <= ?').run(nowMs);
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowMs);

      const rateRows = db
        .prepare('SELECT client_key, failed_attempts_json, locked_until, request_timestamps_json FROM rate_limits')
        .all() as Array<Record<string, unknown>>;
      const failureCutoff = nowMs - failureWindowMs;
      const burstCutoff = nowMs - 60_000;

      for (const row of rateRows) {
        const key = String(row.client_key);
        const failed = parseNumberArray(row.failed_attempts_json).filter((ts) => ts > failureCutoff);
        const reqs = parseNumberArray(row.request_timestamps_json).filter((ts) => ts > burstCutoff);
        const lockedUntil = Number(row.locked_until) || 0;
        if (failed.length === 0 && reqs.length === 0 && lockedUntil <= nowMs) {
          db.prepare('DELETE FROM rate_limits WHERE client_key = ?').run(key);
        } else {
          this.saveRateBucket(key, { failedAttempts: failed, lockedUntil, requestTimestamps: reqs });
        }
      }
    },

    close() {
      db.close();
    },
  };
}
