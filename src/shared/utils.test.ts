import test from 'node:test';
import assert from 'node:assert/strict';
import { detectLanguage, detectLanguageByFileName } from './languageDetect';
import { redactSecrets } from './redactor';
import { computeLineDiff } from './diffUtils';
import { computeHealthScore, computeReportMetrics, formatReportMarkdown } from './reportUtils';
import { sanitizeProjectPath, isBinaryFileName, isLikelyBinaryContent } from './validation';
import { analyzeProjectGraph } from './projectGraph';
import { runLocalStaticRules } from './staticAnalyzer';
import { buildProjectChunks, splitOversizedFile } from './chunker';
import { compareAnalysisResults } from './compareUtils';
import { computeNextLineIndent, detectFoldRanges, formatCodeSimple } from './editorUtils';
import { applySnippetFixAtLine } from './issueValidator';
import type { AnalysisResult, ProjectFile } from './types';

test('detectLanguageByFileName identifies common extensions and special files', () => {
  assert.equal(detectLanguageByFileName('app/main.py'), 'python');
  assert.equal(detectLanguageByFileName('src/server.ts'), 'typescript');
  assert.equal(detectLanguageByFileName('query.sql'), 'sql');
  assert.equal(detectLanguageByFileName('Dockerfile'), 'dockerfile');
  assert.equal(detectLanguageByFileName('styles/theme.css'), 'css');
  assert.equal(detectLanguageByFileName('cmd/api.go'), 'go');
  assert.equal(detectLanguageByFileName('lib/core.rs'), 'rust');
});

test('detectLanguage falls back to content heuristics when extension is missing', () => {
  assert.equal(detectLanguage('snippet.txt', 'def greet(name):\n    return name'), 'python');
  assert.equal(detectLanguage('snippet', 'SELECT id, email FROM users WHERE active = 1;'), 'sql');
  assert.equal(detectLanguage('snippet', '{"name": "code-analyzer", "ok": true}'), 'json');
  assert.equal(detectLanguage('snippet', 'package main\nfunc main() { fmt.Println("hi") }'), 'go');
  assert.equal(detectLanguage('snippet', '<!doctype html><html><body>Hi</body></html>'), 'html');
});

test('redactSecrets masks hardcoded tokens, API keys, and DB URL passwords without corrupting placeholders', () => {
  const fakeOpenAiKey = 'sk-' + 'AbCdEfGhIjKlMnOpQrStUvWxYz123456';
  const dbUrl = 'postgres://admin:' + 'SuperSecretPass99' + '@db.internal:5432/app';
  const source = [
    `const token = "${fakeOpenAiKey}";`,
    `const url = "${dbUrl}";`,
    `const example = "your_placeholder_key_here";`,
  ].join('\n');

  const report = redactSecrets(source);
  assert.equal(report.count, 2);
  assert.equal(report.redactedText.includes(fakeOpenAiKey), false);
  assert.equal(report.redactedText.includes('SuperSecretPass99'), false);
  assert.ok(report.redactedText.includes('[REDACTED_API_KEY]'));
  assert.ok(report.redactedText.includes('[REDACTED_PASSWORD]'));
  assert.ok(report.redactedText.includes('your_placeholder_key_here'));
});

test('computeLineDiff accurately tracks additions, deletions, and unchanged lines', () => {
  const original = 'const a = 1;\nconst b = 2;\nconsole.log(a + b);\n';
  const corrected = 'const a = 1;\nconst b = 3;\nconst c = a + b;\nconsole.log(c);\n';
  const diff = computeLineDiff(original, corrected);

  assert.equal(diff.hasChanges, true);
  assert.equal(diff.additions, 3);
  assert.equal(diff.deletions, 2);
  assert.equal(diff.lines[0].type, 'context');
  assert.equal(diff.lines[0].oldLineNumber, 1);
  assert.equal(diff.lines[0].newLineNumber, 1);
});

test('sanitizeProjectPath rejects traversal and ignored build folders', () => {
  assert.equal(sanitizeProjectPath('src/index.ts'), 'src/index.ts');
  assert.equal(sanitizeProjectPath('../../etc/passwd'), null);
  assert.equal(sanitizeProjectPath('project/node_modules/lodash/index.js'), null);
  assert.equal(sanitizeProjectPath('src\\utils\\helper.py'), 'src/utils/helper.py');
  assert.equal(isBinaryFileName('assets/logo.png'), true);
  assert.equal(isBinaryFileName('src/app.tsx'), false);
  assert.equal(isLikelyBinaryContent('abc\0def'), true);
  assert.equal(isLikelyBinaryContent('const x = 1;'), false);
});

test('reportUtils computes 5-level severity metrics and exports Code Analyzer markdown', () => {
  assert.equal(computeReportMetrics(null), null);
  const sampleResult: AnalysisResult = {
    id: 'res-1',
    timestamp: '2026-12-19T00:00:00Z',
    mode: 'security',
    projectLabel: 'demo',
    summary: 'Found one critical SQL injection risk and one low issue.',
    languagesDetected: ['typescript'],
    filesInspected: ['src/orders.ts'],
    missingContextQuestions: [],
    issues: [
      {
        id: 'i1',
        title: 'SQL Injection Risk',
        category: 'security',
        severity: 'critical',
        confidence: 'confirmed',
        fileName: 'src/orders.ts',
        lineNumber: 11,
        endLineNumber: 11,
        problematicCode: 'db.query(`SELECT * FROM users WHERE id = ${id}`)',
        rootCause: 'Direct string interpolation into SQL query',
        explanation: 'User input can alter the SQL query structure.',
        recommendedSolution: 'Use parameterized query placeholders.',
        correctedCode: 'db.query("SELECT * FROM users WHERE id = $1", [id])',
      },
      {
        id: 'i2',
        title: 'Loose equality operator',
        category: 'logic',
        severity: 'low',
        confidence: 'possible',
        fileName: 'src/orders.ts',
        lineNumber: 29,
        endLineNumber: 29,
        problematicCode: "if (coupon == 'SAVE20')",
        rootCause: 'Type coercion with ==',
        explanation: 'Strict equality avoids unexpected type conversions.',
        recommendedSolution: 'Use === instead.',
        correctedCode: "if (coupon === 'SAVE20')",
      },
    ],
    correctedFiles: [],
    securityHighlights: ['Parameterize SQL queries'],
    performanceHighlights: [],
    architectureNotes: [],
    testingStatus: {
      executed: false,
      environment: 'Static check only',
      summary: 'No runtime execution performed.',
      verifiedItems: [],
      unverifiedItems: ['Runtime database query behavior'],
      suggestedTestCases: ['Test malicious SQL input'],
      staticChecks: [],
    },
    redactedSecretsCount: 1,
    healthScore: null,
    healthBasis: 'Weighted by confirmed and possible issue severities',
  };

  const score = computeHealthScore(sampleResult.issues);
  assert.equal(score, 100 - 22 - Math.round(3 * 0.6));
  const metrics = computeReportMetrics(sampleResult);
  assert.ok(metrics);
  assert.equal(metrics.totalIssues, 2);
  assert.equal(metrics.critical, 1);
  assert.equal(metrics.low, 1);
  assert.equal(metrics.confirmed, 1);
  assert.equal(metrics.possible, 1);
  const md = formatReportMarkdown(sampleResult);
  assert.ok(md.includes('Code Analyzer'));
  assert.ok(md.includes('SQL Injection Risk'));
});

test('analyzeProjectGraph resolves imports, detects unresolved imports, cycles, and packages', () => {
  const files: ProjectFile[] = [
    {
      id: '1',
      name: 'a.ts',
      path: 'src/a.ts',
      language: 'typescript',
      sizeBytes: 60,
      content: "import { b } from './b';\nimport { missing } from './nope';\nimport express from 'express';\n",
    },
    {
      id: '2',
      name: 'b.ts',
      path: 'src/b.ts',
      language: 'typescript',
      sizeBytes: 40,
      content: "import { a } from './a';\nconst sql = 'SELECT * FROM orders';\n",
    },
  ];
  const graph = analyzeProjectGraph(files);
  assert.equal(graph.unresolvedImports.length, 1);
  assert.equal(graph.unresolvedImports[0].specifier, './nope');
  assert.equal(graph.circularDependencies.length, 1);
  assert.ok(graph.externalPackages.includes('express'));
  assert.ok(graph.sqlTablesReferenced.includes('orders'));
});

test('runLocalStaticRules detects SQL injection, off-by-one loops, and Python mutable defaults', () => {
  const files: ProjectFile[] = [
    {
      id: 'ts1',
      name: 'api.ts',
      path: 'src/api.ts',
      language: 'typescript',
      sizeBytes: 120,
      content: "const q = `SELECT * FROM users WHERE id = '${id}'`;\nfor (let i = 0; i <= items.length; i++) {}\nif (a = b) {}\n",
    },
    {
      id: 'py1',
      name: 'job.py',
      path: 'job.py',
      language: 'python',
      sizeBytes: 60,
      content: "def collect(x, items=[]):\n    pass\nexcept:\n    pass\n",
    },
  ];
  const found = runLocalStaticRules(files);
  assert.ok(found.some((i) => i.title.toLowerCase().includes('sql injection')));
  assert.ok(found.some((i) => i.title.toLowerCase().includes('off-by-one')));
  assert.ok(found.some((i) => i.title.toLowerCase().includes('assignment operator')));
  assert.ok(found.some((i) => i.title.toLowerCase().includes('mutable default')));
  assert.ok(found.some((i) => i.title.toLowerCase().includes('bare except')));
});

test('buildProjectChunks groups related files and splitOversizedFile preserves line overlap', () => {
  const files: ProjectFile[] = [
    { id: '1', name: 'a.ts', path: 'src/a.ts', language: 'typescript', sizeBytes: 500, content: 'x'.repeat(500) },
    { id: '2', name: 'b.ts', path: 'src/b.ts', language: 'typescript', sizeBytes: 500, content: 'y'.repeat(500) },
    { id: '3', name: 'c.ts', path: 'src/c.ts', language: 'typescript', sizeBytes: 500, content: 'z'.repeat(500) },
  ];
  const chunks = buildProjectChunks(files, undefined, 900, 10);
  assert.equal(chunks.length, 3);
  assert.ok(chunks[0].contextSummary.includes('Chunk 1 of 3'));

  const longFile = Array.from({ length: 100 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n');
  const slices = splitOversizedFile(longFile, 400, 5);
  assert.ok(slices.length > 1);
  assert.equal(slices[0].startLine, 1);
  assert.equal(slices[slices.length - 1].endLine, 100);
});

test('compareAnalysisResults identifies fixed, remaining, and newly introduced issues', () => {
  const makeRes = (issues: AnalysisResult['issues']): AnalysisResult => ({
    id: 'r',
    timestamp: '2026-12-19T00:00:00Z',
    mode: 'analyze',
    projectLabel: 'p',
    summary: 's',
    languagesDetected: ['python'],
    filesInspected: ['main.py'],
    missingContextQuestions: [],
    issues,
    correctedFiles: [],
    securityHighlights: [],
    performanceHighlights: [],
    architectureNotes: [],
    testingStatus: {
      executed: false,
      environment: 'static',
      summary: 'ok',
      verifiedItems: [],
      unverifiedItems: [],
      suggestedTestCases: [],
      staticChecks: [{ filePath: 'main.py', language: 'python', status: 'passed', message: 'ok' }],
    },
    redactedSecretsCount: 0,
    healthScore: 80,
    healthBasis: 'b',
  });

  const base = makeRes([
    {
      id: '1', title: 'Wrong argument type', category: 'type', severity: 'high', confidence: 'confirmed',
      fileName: 'main.py', lineNumber: 6, endLineNumber: 6, problematicCode: '', rootCause: '', explanation: '', recommendedSolution: '', correctedCode: '',
    },
    {
      id: '2', title: 'Too many arguments', category: 'runtime', severity: 'critical', confidence: 'confirmed',
      fileName: 'main.py', lineNumber: 7, endLineNumber: 7, problematicCode: '', rootCause: '', explanation: '', recommendedSolution: '', correctedCode: '',
    },
  ]);

  const after = makeRes([
    {
      id: '3', title: 'Too many arguments', category: 'runtime', severity: 'critical', confidence: 'confirmed',
      fileName: 'main.py', lineNumber: 7, endLineNumber: 7, problematicCode: '', rootCause: '', explanation: '', recommendedSolution: '', correctedCode: '',
    },
    {
      id: '4', title: 'Missing docstring', category: 'maintainability', severity: 'informational', confidence: 'recommendation',
      fileName: 'main.py', lineNumber: 1, endLineNumber: 1, problematicCode: '', rootCause: '', explanation: '', recommendedSolution: '', correctedCode: '',
    },
  ]);

  const cmp = compareAnalysisResults(base, after);
  assert.equal(cmp.fixedIssues.length, 1);
  assert.equal(cmp.fixedIssues[0].title, 'Wrong argument type');
  assert.equal(cmp.remainingIssues.length, 1);
  assert.equal(cmp.newIssues.length, 1);
  assert.deepEqual(cmp.verifiedSyntaxFiles, ['main.py']);
});

test('editorUtils detects fold ranges, formats JSON/JS, and computes auto-indent', () => {
  const py = 'def add(a, b):\n    x = a + b\n    return x\n\nprint(add(1, 2))\n';
  const pyFolds = detectFoldRanges(py, 'python');
  assert.equal(pyFolds.length, 1);
  assert.equal(pyFolds[0].startLine, 1);
  assert.equal(pyFolds[0].endLine, 3);

  assert.equal(computeNextLineIndent('def foo():', 'python', 4), '    ');
  assert.equal(computeNextLineIndent('function x() {', 'javascript', 2), '  ');
  assert.equal(formatCodeSimple('{"a":1,"b":2}', 'json', 2), '{\n  "a": 1,\n  "b": 2\n}\n');
});

test('applySnippetFixAtLine targets the right line and rejects ambiguous duplicates', () => {
  const code = [
    'def first():',
    '    x = val / 0',
    '    return x',
    'def mid():',
    '    a = 1',
    '    b = 2',
    '    c = 3',
    '    d = 4',
    '    e = 5',
    'def second():',
    '    x = val / 0',
    '    return x',
  ].join('\n');

  // Targets line 11 specifically without touching line 2
  const targeted = applySnippetFixAtLine(code, 'x = val / 0', 'x = 0', 11);
  assert.equal(targeted.ok, true);
  assert.equal(targeted.appliedLine, 11);
  const lines = targeted.content.split('\n');
  assert.equal(lines[1], '    x = val / 0');
  assert.equal(lines[10], '    x = 0');

  // Refuses blind replacement when duplicate snippet has no line hint
  const ambiguous = applySnippetFixAtLine(code, 'x = val / 0', 'x = 0', null);
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.reason, 'ambiguous');
  assert.equal(ambiguous.content, code);

  // Refuses when snippet was changed / missing
  const missing = applySnippetFixAtLine(code, 'does_not_exist()', 'fixed()', 1);
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'not-found');

  // Replaces unique match cleanly even without line hint
  const unique = applySnippetFixAtLine(code, 'a = 1', 'a = 42', null);
  assert.equal(unique.ok, true);
  assert.equal(unique.appliedLine, 5);
  assert.ok(unique.content.includes('a = 42'));
});
