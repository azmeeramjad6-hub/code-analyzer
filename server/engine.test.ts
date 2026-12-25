import test from 'node:test';
import assert from 'node:assert/strict';
import { runStaticSyntaxChecksWithAst } from './staticChecks';
import { runLocalStaticRules } from '../src/shared/staticAnalyzer';
import { analyzeProjectGraph } from '../src/shared/projectGraph';
import { buildProjectChunks } from '../src/shared/chunker';
import {
  auditGeneratedFixSecurity,
  groundAndValidateIssues,
  hasFileChangedSinceAnalysis,
  hashContent,
  validateCorrectedFileCandidate,
} from '../src/shared/issueValidator';
import type { CodeIssue, ProjectFile } from '../src/shared/types';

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

test('Scenario 1: Correct Python code passes AST and triggers zero false positives', async () => {
  const f = makeFile(
    'good.py',
    'python',
    [
      'def safe_average(numbers):',
      '    if not numbers:',
      '        return 0.0',
      '    return sum(numbers) / len(numbers)',
      '',
      'def apply_flat_coupon(price, discount_amount):',
      '    # discount_amount is a flat currency deduction',
      '    return max(0, price - discount_amount)',
    ].join('\n')
  );
  const { checks, astIssues } = await runStaticSyntaxChecksWithAst([f]);
  const ruleIssues = runLocalStaticRules([f]);
  assert.equal(checks[0].status, 'passed');
  assert.equal(astIssues.length, 0);
  assert.equal(ruleIssues.length, 0);
});

test('Scenario 2: Syntax errors return exact Python AST and JS parser line numbers', async () => {
  const py = makeFile('broken.py', 'python', 'def foo(a, b)\n    return a + b\n');
  const js = makeFile('broken.js', 'javascript', 'function ok() {\n  const x = ;\n}\n');
  const { checks } = await runStaticSyntaxChecksWithAst([py, js]);
  assert.equal(checks[0].status, 'failed');
  assert.equal(checks[0].line, 1);
  assert.equal(checks[1].status, 'failed');
  assert.equal(checks[1].line, 2);
});

test('Scenario 3: Runtime division-by-zero errors detected in Python AST and JS static rules', async () => {
  const py = makeFile('div.py', 'python', 'def calc(x):\n    return x / 0\n');
  const js = makeFile('div.js', 'javascript', 'const ratio = total / 0;\n');
  const { astIssues } = await runStaticSyntaxChecksWithAst([py]);
  const jsRules = runLocalStaticRules([js]);
  assert.ok(astIssues.some((i) => i.title.toLowerCase().includes('division by zero') && i.lineNumber === 2));
  assert.ok(jsRules.some((i) => i.title.toLowerCase().includes('division') && i.lineNumber === 1));
});

test('Scenario 4: Logical errors detect unreachable code after return and assignment in if', async () => {
  const py = makeFile('dead.py', 'python', 'def f(x):\n    return x + 1\n    y = 10\n');
  const js = makeFile('assign.js', 'javascript', 'if (status = "ok") {\n  run();\n}\n');
  const { astIssues } = await runStaticSyntaxChecksWithAst([py]);
  const jsRules = runLocalStaticRules([js]);
  assert.ok(astIssues.some((i) => i.title.toLowerCase().includes('unreachable') && i.lineNumber === 3));
  assert.ok(jsRules.some((i) => i.category === 'logic' && i.lineNumber === 1));
});

test('Scenario 5: Business logic discount formula flags ambiguity honestly without assuming every discount is %', () => {
  const ambiguous = makeFile(
    'pricing.py',
    'python',
    'def calculate_discount(price, discount):\n    final_price = price - discount\n    return final_price\n'
  );
  const explicitFlat = makeFile(
    'coupon.py',
    'python',
    'def apply_coupon(price, discount):\n    # flat USD amount off\n    return price - discount\n'
  );
  const ambIssues = runLocalStaticRules([ambiguous]);
  const flatIssues = runLocalStaticRules([explicitFlat]);
  const hit = ambIssues.find((i) => i.title.toLowerCase().includes('discount'));
  assert.ok(hit, 'Expected discount ambiguity warning');
  assert.equal(hit.confidence, 'possible');
  assert.ok(hit.explanation.includes('800') && hit.explanation.includes('980'));
  assert.equal(flatIssues.length, 0, 'Should respect explicitly documented flat discount');
});

test('Scenario 6: Empty collection average warns when unguarded and stays quiet when guarded', () => {
  const unguarded = makeFile('avg.py', 'python', 'def avg(items):\n    return sum(items) / len(items)\n');
  const guarded = makeFile(
    'avg_safe.py',
    'python',
    'def avg(items):\n    if len(items) == 0:\n        return 0\n    return sum(items) / len(items)\n'
  );
  const guardedMinLenAndMultiline = makeFile(
    'sensor_stats.py',
    'python',
    [
      'def summarize(values):',
      '    if not values:',
      '        return {"count": 0, "avg": 0}',
      '    total = sum(values)',
      '    low = min(values)',
      '    high = max(values)',
      '    return {',
      '        "count": len(values),',
      '        "min": low,',
      '        "max": high,',
      '        "avg": sum(values) / len(values),',
      '    }',
      '',
      'def is_stable(vals):',
      '    if len(vals) < 3:',
      '        return False, 0',
      '    spread = max(vals) - min(vals)',
      '    return spread < (0.02 * max(abs(sum(vals)/len(vals)), 1)), spread',
    ].join('\n')
  );
  const crossFunctionLeakCheck = makeFile(
    'two_funcs.py',
    'python',
    'def safe(a):\n    if not a:\n        return 0\n    return sum(a) / len(a)\n\ndef unsafe(b):\n    return sum(b) / len(b)\n'
  );
  assert.ok(runLocalStaticRules([unguarded]).some((i) => i.title.toLowerCase().includes('empty collection')));
  assert.equal(runLocalStaticRules([guarded]).length, 0);
  assert.equal(runLocalStaticRules([guardedMinLenAndMultiline]).length, 0);
  const crossIssues = runLocalStaticRules([crossFunctionLeakCheck]);
  assert.ok(crossIssues.some((i) => i.lineNumber === 7 && i.title.toLowerCase().includes('empty collection')));
});

test('Scenario 7: Python AST catches missing return paths (implicit None)', async () => {
  const py = makeFile(
    'ret.py',
    'python',
    'def classify(score):\n    if score >= 50:\n        return "pass"\n'
  );
  const { astIssues } = await runStaticSyntaxChecksWithAst([py]);
  assert.ok(astIssues.some((i) => i.title.toLowerCase().includes('implicitly return none') && i.lineNumber === 1));
});

test('Scenario 8: Python AST catches duplicate function definitions across multiple functions', async () => {
  const py = makeFile(
    'multi.py',
    'python',
    'def helper(x):\n    return x\n\ndef other(y):\n    return y * 2\n\ndef helper(x):\n    return x + 1\n'
  );
  const { astIssues } = await runStaticSyntaxChecksWithAst([py]);
  assert.ok(astIssues.some((i) => i.title.toLowerCase().includes('duplicate function') && i.lineNumber === 7));
});

test('Scenario 9: Multi-file project detects unresolved imports and circular dependencies', () => {
  const a = makeFile('src/a.ts', 'typescript', "import { b } from './b';\nimport { ghost } from './missing';\nexport const a = b;\n");
  const b = makeFile('src/b.ts', 'typescript', "import { a } from './a';\nexport const b = a;\n");
  const graph = analyzeProjectGraph([a, b]);
  assert.equal(graph.unresolvedImports.length, 1);
  assert.equal(graph.unresolvedImports[0].specifier, './missing');
  assert.equal(graph.circularDependencies.length, 1);
});

test('Scenario 10: Grounding, truncation guard, conflict hash, and large-project chunking work honestly', () => {
  const files: ProjectFile[] = [];
  for (let i = 0; i < 16; i += 1) {
    files.push(makeFile(`mod/file_${i}.ts`, 'typescript', `export const v${i} = ${i};\n`.repeat(120)));
  }
  const chunks = buildProjectChunks(files, analyzeProjectGraph(files), 8000, 4);
  assert.ok(chunks.length >= 4);
  const totalChunkFiles = chunks.reduce((acc, c) => acc + c.files.length, 0);
  assert.equal(totalChunkFiles, files.length, 'No files silently skipped across chunks');

  const sample = makeFile('app.py', 'python', 'line1 = 1\nline2 = 2\nline3 = 3\nprint(line2)\n');
  const rawAiIssues: CodeIssue[] = [
    {
      id: '1',
      title: 'Hallucinated file',
      category: 'logic',
      severity: 'high',
      confidence: 'confirmed',
      fileName: 'nonexistent.py',
      lineNumber: 1,
      endLineNumber: 1,
      problematicCode: '',
      rootCause: '',
      explanation: '',
      recommendedSolution: '',
      correctedCode: '',
    },
    {
      id: '2',
      title: 'Shifted line number',
      category: 'logic',
      severity: 'medium',
      confidence: 'possible',
      fileName: 'app.py',
      lineNumber: 99,
      endLineNumber: 99,
      problematicCode: 'print(line2)',
      rootCause: 'Test',
      explanation: 'Test',
      recommendedSolution: 'Test',
      correctedCode: '',
    },
  ];
  const { grounded, droppedCount, adjustedLineCount } = groundAndValidateIssues(rawAiIssues, [sample]);
  assert.equal(droppedCount, 1);
  assert.equal(grounded.length, 1);
  assert.equal(grounded[0].lineNumber, 4);
  assert.equal(adjustedLineCount, 1);

  const truncated = validateCorrectedFileCandidate(sample, 'line1 = 1\n# ... rest of code\n');
  assert.equal(truncated.valid, false);

  const fullHash = hashContent(sample.content);
  assert.equal(hasFileChangedSinceAnalysis(sample.content, fullHash), false);
  assert.equal(hasFileChangedSinceAnalysis(`${sample.content}# user edit\n`, fullHash), true);
});

test('Scenario 11: Password security flags plain SHA-256/MD5 and static salt in both source and proposed fixes', () => {
  const weakPy = makeFile(
    'auth.py',
    'python',
    [
      'import hashlib',
      'SALT = "static-salt-123"',
      'def hash_password(password):',
      '    return hashlib.sha256((password + SALT).encode()).hexdigest()',
    ].join('\n')
  );
  const issues = runLocalStaticRules([weakPy]);
  assert.ok(issues.some((i) => i.title.toLowerCase().includes('insecure fast hash') || i.title.toLowerCase().includes('weak password')));
  assert.ok(issues.some((i) => i.title.toLowerCase().includes('static or hardcoded salt')));

  const badFix = 'import hashlib\nSALT = "fixed"\ndef hash_password(password):\n    return hashlib.sha256((password + SALT).encode()).hexdigest()\n';
  const badWarnings = auditGeneratedFixSecurity(weakPy, badFix);
  assert.ok(badWarnings.some((w) => w.includes('SHA-256')));
  assert.ok(badWarnings.some((w) => w.includes('static/hardcoded password salt')));

  const goodFix = 'from argon2 import PasswordHasher\nph = PasswordHasher()\ndef hash_password(password):\n    return ph.hash(password)\n';
  assert.equal(auditGeneratedFixSecurity(weakPy, goodFix).length, 0);
});

test('Scenario 12: Database safety detects missing transaction/rollback, unsafe connection cleanup, and missing CHECK constraints', () => {
  const unsafeDb = makeFile(
    'shop.py',
    'python',
    [
      'import sqlite3',
      'def create_order(user_id, product_id, quantity):',
      '    conn = sqlite3.connect("shop.db")',
      '    cur = conn.cursor()',
      '    cur.execute("UPDATE products SET stock = stock - ? WHERE id = ?", (quantity, product_id))',
      '    cur.execute("INSERT INTO orders (user_id, product_id, quantity) VALUES (?, ?, ?)", (user_id, product_id, quantity))',
      '    conn.commit()',
      '    conn.close()',
    ].join('\n')
  );
  const issues = runLocalStaticRules([unsafeDb]);
  assert.ok(issues.some((i) => i.title.toLowerCase().includes('transaction')));
  assert.ok(issues.some((i) => i.title.toLowerCase().includes('closed safely')));
  assert.ok(issues.some((i) => i.title.toLowerCase().includes('input validation')));

  const schemaSql = makeFile(
    'schema.sql',
    'sql',
    'CREATE TABLE products (id INTEGER PRIMARY KEY, price REAL, stock INTEGER);\n'
  );
  assert.ok(runLocalStaticRules([schemaSql]).some((i) => i.title.toLowerCase().includes('check constraints')));
});

test('Scenario 13: Fix security audit catches newly introduced SQL injection, shell=True, or dropped rollback/cleanup', () => {
  const safeOriginal = makeFile(
    'repo.py',
    'python',
    [
      'import sqlite3',
      'def buy(user_id, qty):',
      '    conn = sqlite3.connect("db.sqlite")',
      '    try:',
      '        with conn:',
      '            conn.execute("UPDATE products SET stock = stock - ? WHERE id = ?", (qty, user_id))',
      '    except Exception:',
      '        conn.rollback()',
      '        raise',
      '    finally:',
      '        conn.close()',
    ].join('\n')
  );
  const regressed = [
    'import sqlite3, subprocess',
    'def buy(user_id, qty):',
    '    subprocess.run(f"echo {qty}", shell=True)',
    '    conn = sqlite3.connect("db.sqlite")',
    '    conn.execute(f"UPDATE products SET stock = stock - {qty} WHERE id = {user_id}")',
  ].join('\n');

  const warnings = auditGeneratedFixSecurity(safeOriginal, regressed);
  assert.ok(warnings.some((w) => w.includes('shell=True')));
  assert.ok(warnings.some((w) => w.includes('SQL injection')));
  assert.ok(warnings.some((w) => w.includes('removed existing rollback()')));
  assert.ok(warnings.some((w) => w.includes('removed safe database connection cleanup')));
});
