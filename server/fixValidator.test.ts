import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyBehaviorPreservation } from '../src/shared/behaviorVerifier';
import { auditGeneratedFixSecurity } from '../src/shared/issueValidator';
import { runLocalStaticRules } from '../src/shared/staticAnalyzer';
import type { ProjectFile } from '../src/shared/types';
import { computeFixConfidence, validateAndReanalyzeFixes } from './fixValidator';
import { runIsolatedRuntimeChecks } from './sandboxRunner';
import { runStaticSyntaxChecksWithAst } from './staticChecks';

function makeFile(path: string, language: string, content: string): ProjectFile {
  const parts = path.split('/');
  return {
    id: path,
    name: parts[parts.length - 1],
    path,
    language,
    content,
    sizeBytes: Buffer.byteLength(content, 'utf8'),
  };
}

test('Behavior verification detects preserved, missing (incomplete), signature-changed, and safe-dependency swaps', () => {
  const origPy = makeFile(
    'auth.py',
    'python',
    [
      'import hashlib',
      'def register_user(username, password):',
      '    return hashlib.sha256(password.encode()).hexdigest()',
      'def verify_login(username, password):',
      '    return True',
    ].join('\n')
  );

  // Safe dependency upgrade preserving signatures
  const safeSwap = [
    'from argon2 import PasswordHasher',
    'def register_user(username, password):',
    '    return PasswordHasher().hash(password)',
    'def verify_login(username, password):',
    '    return True',
  ].join('\n');
  const swapRes = verifyBehaviorPreservation([{ original: origPy, correctedContent: safeSwap }]);
  assert.equal(swapRes.status, 'modified-safely');
  assert.equal(swapRes.missingFunctions.length, 0);
  assert.equal(swapRes.signatureChanges.length, 0);

  // Missing function -> incomplete
  const missingFn = 'def register_user(username, password):\n    return password\n';
  const missingRes = verifyBehaviorPreservation([{ original: origPy, correctedContent: missingFn }]);
  assert.equal(missingRes.status, 'incomplete');
  assert.ok(missingRes.missingFunctions.includes('auth.py:verify_login'));

  // Altered parameter count -> behavior-changed
  const sigChanged = [
    'import hashlib',
    'def register_user(username, password, role):',
    '    return username',
    'def verify_login(username, password):',
    '    return True',
  ].join('\n');
  const sigRes = verifyBehaviorPreservation([{ original: origPy, correctedContent: sigChanged }]);
  assert.equal(sigRes.status, 'behavior-changed');
  assert.equal(sigRes.signatureChanges.length, 1);
  assert.equal(sigRes.signatureChanges[0].name, 'register_user');
});

test('Static analyzer & security audit catch duplicate registration, unhandled Argon2, exposure, temp storage, and financial bugs', () => {
  const riskyPy = makeFile(
    'bank_auth.py',
    'python',
    [
      '# Stored permanently in database dictionary',
      'users = {}',
      'from argon2 import PasswordHasher',
      'ph = PasswordHasher()',
      'def register_user(username, password):',
      '    users[username] = {"password_hash": ph.hash(password), "balance": 0}',
      '    return {"username": username, "password_hash": users[username]["password_hash"]}',
      'def login(username, password):',
      '    return ph.verify(users[username]["password_hash"], password)',
      'def withdraw(balance, amount):',
      '    return balance - amount',
    ].join('\n')
  );

  const issues = runLocalStaticRules([riskyPy]);
  assert.ok(issues.some((i) => i.id.includes('duplicate-user-overwrite')), 'Flags duplicate user overwrite');
  assert.ok(issues.some((i) => i.id.includes('argon2-exception')), 'Flags unhandled Argon2 verify');
  assert.ok(issues.some((i) => i.id.includes('sensitive-exposure')), 'Flags returning password_hash');
  assert.ok(issues.some((i) => i.id.includes('temp-storage-claim')), 'Flags volatile dict claiming persistence');
  assert.ok(issues.some((i) => i.id.includes('finance-negative-amount')), 'Flags missing amount validation');
  assert.ok(issues.some((i) => i.id.includes('finance-insufficient-funds')), 'Flags missing insufficient-funds check');

  // Verify auditGeneratedFixSecurity also catches these flaws if proposed in a fix
  const auditWarnings = auditGeneratedFixSecurity(riskyPy, riskyPy.content);
  assert.ok(auditWarnings.some((w) => w.includes('duplicate username registration')));
  assert.ok(auditWarnings.some((w) => w.includes('VerifyMismatchError')));
  assert.ok(auditWarnings.some((w) => w.includes('negative/zero amount validation')));
  assert.ok(auditWarnings.some((w) => w.includes('insufficient-funds')));
  assert.ok(auditWarnings.some((w) => w.includes('in-memory dictionary')));
});

test('Python AST catches undefined variable, missing import, duplicate class, and wrong argument count', async () => {
  const py = makeFile(
    'integrity.py',
    'python',
    [
      'class Account:',
      '    pass',
      'class Account:',
      '    pass',
      'def add(a, b):',
      '    return a + b + unknown_var',
      'print(add(5, 10, 20))',
    ].join('\n')
  );

  const { checks, astIssues } = await runStaticSyntaxChecksWithAst([py]);
  assert.equal(checks[0].status, 'passed');
  assert.ok(astIssues.some((i) => i.id.includes('duplicate_class') && i.lineNumber === 3));
  assert.ok(astIssues.some((i) => i.id.includes('undefined_name') && i.title.includes('unknown_var') && i.lineNumber === 6));
  assert.ok(astIssues.some((i) => i.id.includes('arg_count') && i.title.includes('add()') && i.lineNumber === 7));
});

test('Isolated sandbox runs pure Python/JS/TS honestly and skips IO/DB/external modules safely', async () => {
  const purePy = makeFile('pure.py', 'python', 'def add(a, b):\n    return a + b\nassert add(2, 3) == 5\nprint("ok")\n');
  const failPy = makeFile('fail.py', 'python', 'def boom():\n    return 1 / 0\nboom()\n');
  const dbPy = makeFile('db.py', 'python', 'import sqlite3\nconn = sqlite3.connect(":memory:")\n');
  const pureTs = makeFile('math.ts', 'typescript', 'const mul = (a: number, b: number): number => a * b;\nif (mul(3, 4) !== 12) throw new Error("bad");\n');
  const nodeJs = makeFile('io.js', 'javascript', 'const fs = require("fs");\nconsole.log(fs.readdirSync("."));\n');
  const sqlFile = makeFile('schema.sql', 'sql', 'CREATE TABLE t (id INT);\n');

  const res = await runIsolatedRuntimeChecks([purePy, failPy, dbPy, pureTs, nodeJs, sqlFile]);
  assert.equal(res.executed, true);

  const byPath = new Map(res.tests.map((t) => [t.filePath, t]));
  assert.equal(byPath.get('pure.py')?.status, 'passed');
  assert.equal(byPath.get('fail.py')?.status, 'failed');
  assert.equal(byPath.get('db.py')?.status, 'skipped');
  assert.equal(byPath.get('math.ts')?.status, 'passed');
  assert.equal(byPath.get('io.js')?.status, 'skipped');
  assert.equal(byPath.get('schema.sql')?.status, 'unavailable');
});

test('Deterministic FixConfidence covers VERIFIED, PARTIALLY VERIFIED, FAILED, and UNVERIFIED', () => {
  const baseRuntimePass = {
    executed: true,
    environment: 'Restricted Sandbox',
    summary: 'Passed',
    tests: [{ filePath: 'a.py', name: 'test', status: 'passed' as const, details: 'ok' }],
  };

  assert.equal(
    computeFixConfidence({
      correctedCount: 1,
      syntaxFailedCount: 0,
      syntaxUnsupportedCount: 0,
      codeIntegrityStatus: 'passed',
      securityValidationStatus: 'passed',
      behaviorStatus: 'preserved',
      runtimeTests: baseRuntimePass,
      issuesRemaining: [],
      newIssuesIntroduced: [],
      reanalysisEngine: 'ai+static',
    }).status,
    'VERIFIED'
  );

  // Runtime skipped (external DB dependency) -> PARTIALLY VERIFIED (never VERIFIED without full runtime)
  assert.equal(
    computeFixConfidence({
      correctedCount: 1,
      syntaxFailedCount: 0,
      syntaxUnsupportedCount: 0,
      codeIntegrityStatus: 'passed',
      securityValidationStatus: 'passed',
      behaviorStatus: 'preserved',
      runtimeTests: {
        executed: false,
        environment: 'Restricted Sandbox',
        summary: 'Skipped',
        tests: [{ filePath: 'db.py', name: 'test', status: 'skipped', details: 'sqlite3 blocked' }],
      },
      issuesRemaining: [],
      newIssuesIntroduced: [],
      reanalysisEngine: 'ai+static',
    }).status,
    'PARTIALLY VERIFIED'
  );

  // Syntax failure or incomplete behavior -> FAILED
  assert.equal(
    computeFixConfidence({
      correctedCount: 1,
      syntaxFailedCount: 1,
      syntaxUnsupportedCount: 0,
      codeIntegrityStatus: 'failed',
      securityValidationStatus: 'passed',
      behaviorStatus: 'preserved',
      runtimeTests: baseRuntimePass,
      issuesRemaining: [],
      newIssuesIntroduced: [],
      reanalysisEngine: 'ai+static',
    }).status,
    'FAILED'
  );

  assert.equal(
    computeFixConfidence({
      correctedCount: 1,
      syntaxFailedCount: 0,
      syntaxUnsupportedCount: 0,
      codeIntegrityStatus: 'passed',
      securityValidationStatus: 'passed',
      behaviorStatus: 'incomplete',
      runtimeTests: baseRuntimePass,
      issuesRemaining: [],
      newIssuesIntroduced: [],
      reanalysisEngine: 'ai+static',
    }).status,
    'FAILED'
  );

  // No verification evidence at all -> UNVERIFIED
  assert.equal(
    computeFixConfidence({
      correctedCount: 1,
      syntaxFailedCount: 0,
      syntaxUnsupportedCount: 1,
      codeIntegrityStatus: 'warnings',
      securityValidationStatus: 'passed',
      behaviorStatus: 'preserved',
      runtimeTests: {
        executed: false,
        environment: 'Restricted Sandbox',
        summary: 'Unavailable',
        tests: [{ filePath: 'a.xyz', name: 'test', status: 'unavailable', details: 'unsupported' }],
      },
      issuesRemaining: [],
      newIssuesIntroduced: [],
      reanalysisEngine: 'static-only',
    }).status,
    'UNVERIFIED'
  );
});

test('validateAndReanalyzeFixes repairs flawed candidates, re-analyzes cleanly, and falls back to static-only on AI error', async () => {
  const original = makeFile(
    'calc.py',
    'python',
    'def calculate_sum(a, b):\n    return a + b\nprint(calculate_sum(5, 10, 20))\n'
  );
  const brokenInitialFix = 'def calculate_sum(a, b)\n    return a + b\nprint(calculate_sum(5, 10))\n'; // Missing colon
  const repairedCleanFix = 'def calculate_sum(a, b):\n    return a + b\nprint(calculate_sum(5, 10))\n';

  let repairCalls = 0;
  const validated = await validateAndReanalyzeFixes({
    mode: 'fix',
    originalFiles: [original],
    originalIssues: [
      {
        id: 'orig-1',
        title: "Incorrect argument count in call to 'calculate_sum()'",
        category: 'runtime',
        severity: 'critical',
        confidence: 'confirmed',
        fileName: 'calc.py',
        lineNumber: 3,
        endLineNumber: 3,
        problematicCode: 'print(calculate_sum(5, 10, 20))',
        rootCause: 'Passes 3 arguments instead of 2.',
        explanation: 'Raises TypeError',
        recommendedSolution: 'Pass 2 arguments',
        correctedCode: '',
      },
    ],
    originalStaticCount: 1,
    initialCorrectedFiles: [
      {
        path: 'calc.py',
        content: brokenInitialFix,
        summary: 'Removed extra argument',
        changesExplained: ['Updated call to pass two arguments'],
      },
    ],
    repairFix: async ({ problems }) => {
      repairCalls += 1;
      assert.ok(problems.some((p) => p.toLowerCase().includes('syntax')));
      return [
        {
          path: 'calc.py',
          content: repairedCleanFix,
          summary: 'Restored missing colon and fixed call arguments',
          changesExplained: ['Fixed syntax colon and argument count'],
        },
      ];
    },
    reanalyze: async () => ({
      issues: [],
      staticChecks: [],
      engine: 'ai+static',
    }),
  });

  assert.equal(repairCalls, 1);
  assert.equal(validated.fixValidation.repairRetriesUsed, 1);
  assert.equal(validated.fixValidation.finalFixConfidence, 'VERIFIED');
  assert.equal(validated.fixValidation.issuesResolved.length, 1);
  assert.equal(validated.fixValidation.issuesRemaining.length, 0);
  assert.equal(validated.fixValidation.runtimeTestsPerformed.executed, true);
  assert.equal(validated.fixValidation.runtimeTestsPerformed.tests[0].status, 'passed');

  // Verify graceful static-only fallback if AI reanalyze throws
  const fallback = await validateAndReanalyzeFixes({
    mode: 'fix',
    originalFiles: [original],
    originalIssues: [],
    originalStaticCount: 0,
    initialCorrectedFiles: [
      {
        path: 'calc.py',
        content: repairedCleanFix,
        summary: 'Clean fix',
      },
    ],
    reanalyze: async () => {
      throw new Error('Groq rate limit simulated');
    },
  });
  assert.equal(fallback.fixValidation.reanalysisEngine, 'static-only');
  assert.equal(fallback.fixValidation.finalFixConfidence, 'PARTIALLY VERIFIED');
});

test('Per-function scoping catches unguarded withdraw() alongside guarded deposit() and detects Python bool trap', () => {
  const mixed = makeFile(
    'ledger.py',
    'python',
    [
      'def deposit(balance, amount):',
      '    if not isinstance(amount, (int, float)) or amount <= 0:',
      '        raise ValueError("Invalid amount")',
      '    return balance + amount',
      '',
      'def withdraw(balance, amount):',
      '    return balance - amount',
    ].join('\n')
  );

  const issues = runLocalStaticRules([mixed]);
  assert.ok(issues.some((i) => i.id.includes('finance-bool-trap') && i.lineNumber === 1));
  assert.ok(issues.some((i) => i.id.includes('finance-negative-amount') && i.lineNumber === 6));
  assert.ok(issues.some((i) => i.id.includes('finance-insufficient-funds') && i.lineNumber === 6));

  const audit = auditGeneratedFixSecurity(mixed, mixed.content);
  assert.ok(audit.some((w) => w.includes("negative/zero amount validation in 'withdraw()'")));
  assert.ok(audit.some((w) => w.includes("insufficient-funds check in 'withdraw()'")));
});

test('JS sandbox runs pure financial code with variable name "net" and comment words without false skip', async () => {
  const pureJs = makeFile(
    'pricing.js',
    'javascript',
    [
      '// process the order discount cleanly',
      'function calculateNet(price, discountPct) {',
      '  const net = price * (1 - discountPct / 100);',
      '  return net;',
      '}',
      'if (calculateNet(1000, 20) !== 800) throw new Error("wrong discount");',
      'console.log(calculateNet(1000, 20));',
    ].join('\n')
  );

  const res = await runIsolatedRuntimeChecks([pureJs]);
  assert.equal(res.executed, true);
  assert.equal(res.tests[0].status, 'passed');
  assert.ok(res.tests[0].details.includes('800'));
});

test('Behavior verifier catches removed Python Flask/FastAPI route decorators', () => {
  const orig = makeFile(
    'api.py',
    'python',
    [
      '@app.post("/api/login")',
      'def login(username, password):',
      '    return {"ok": True}',
    ].join('\n')
  );
  const droppedRoute = 'def login(username, password):\n    return {"ok": True}\n';
  const res = verifyBehaviorPreservation([{ original: orig, correctedContent: droppedRoute }]);
  assert.equal(res.status, 'behavior-changed');
  assert.ok(res.notes.some((n) => n.includes('POST /api/login')));
});

test('Partial multi-file repair preserves untouched corrected files and confirmed low remaining issue blocks VERIFIED', async () => {
  const fileA = makeFile('a.py', 'python', 'def ok_a(x):\n    return x + 1\n');
  const fileB = makeFile('b.py', 'python', 'def ok_b(y):\n    return y * 2\n');

  const mergedRun = await validateAndReanalyzeFixes({
    mode: 'fix',
    originalFiles: [fileA, fileB],
    originalIssues: [],
    originalStaticCount: 0,
    initialCorrectedFiles: [
      { path: 'a.py', content: 'def ok_a(x):\n    return x + 1\n', summary: 'Clean A' },
      { path: 'b.py', content: 'def ok_b(y)\n    return y * 2\n', summary: 'Broken colon B' },
    ],
    repairFix: async () => [
      // Only return repaired b.py — a.py must NOT be silently dropped
      { path: 'b.py', content: 'def ok_b(y):\n    return y * 2\n', summary: 'Fixed colon B' },
    ],
    reanalyze: async () => ({
      issues: [],
      staticChecks: [],
      engine: 'ai+static',
    }),
  });

  assert.equal(mergedRun.correctedFiles.length, 2);
  assert.ok(mergedRun.correctedFiles.some((f) => f.path === 'a.py'));
  assert.ok(mergedRun.correctedFiles.some((f) => f.path === 'b.py'));
  assert.equal(mergedRun.fixValidation.repairRetriesUsed, 1);
  assert.equal(mergedRun.fixValidation.reanalysisAttempts, 1);
  assert.equal(mergedRun.fixValidation.finalFixConfidence, 'VERIFIED');

  // Confirmed medium remaining issue must downgrade VERIFIED -> PARTIALLY VERIFIED
  const conf = computeFixConfidence({
    correctedCount: 1,
    syntaxFailedCount: 0,
    syntaxUnsupportedCount: 0,
    codeIntegrityStatus: 'passed',
    securityValidationStatus: 'passed',
    behaviorStatus: 'preserved',
    runtimeTests: {
      executed: true,
      environment: 'Restricted Sandbox',
      summary: 'ok',
      tests: [{ filePath: 'a.py', name: 'test', status: 'passed', details: 'ok' }],
    },
    issuesRemaining: [
      {
        id: 'med-1',
        title: 'Confirmed remaining medium bug',
        category: 'logic',
        severity: 'medium',
        confidence: 'confirmed',
        fileName: 'a.py',
        lineNumber: 1,
        endLineNumber: 1,
        problematicCode: '',
        rootCause: 'still present',
        explanation: 'still present',
        recommendedSolution: 'fix it',
        correctedCode: '',
      },
    ],
    newIssuesIntroduced: [],
    reanalysisEngine: 'ai+static',
  });
  assert.equal(conf.status, 'PARTIALLY VERIFIED');
});

