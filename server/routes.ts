import { Router } from 'express';
import crypto from 'crypto';
import JSZip from 'jszip';
import { z } from 'zod';
import { buildModeSystemPrompt, callDeepSeekChat, extractJsonObject, inspectDeepSeekKey, listAvailableModels, mapDeepSeekError } from './deepseek.ts';
import type { DeepSeekMessage } from './deepseek.ts';
import { computeFixConfidence, validateAndReanalyzeFixes } from './fixValidator.ts';
import { runIsolatedRuntimeChecks } from './sandboxRunner.ts';
import { runStaticSyntaxChecks, runStaticSyntaxChecksWithAst } from './staticChecks.ts';
import { verifyBehaviorPreservation } from '../src/shared/behaviorVerifier.ts';
import {
  auditGeneratedFixSecurity,
  groundAndValidateIssues,
  hashContent,
  mergeUniqueIssues,
  validateCorrectedFileCandidate,
} from '../src/shared/issueValidator.ts';
import { detectLanguage } from '../src/shared/languageDetect.ts';
import { redactSecrets } from '../src/shared/redactor.ts';
import { computeHealthScore } from '../src/shared/reportUtils.ts';
import { analyzeProjectGraph } from '../src/shared/projectGraph.ts';
import { runLocalStaticRules } from '../src/shared/staticAnalyzer.ts';
import {
  MAX_FILE_COUNT,
  MAX_SINGLE_FILE_BYTES,
  MAX_TOTAL_BYTES,
  MAX_ZIP_BYTES,
  isBinaryFileName,
  isLikelyBinaryContent,
  sanitizeProjectPath,
} from '../src/shared/validation.ts';
import { normalizeConfidence, normalizeSeverity } from '../src/shared/types.ts';
import type { AnalysisMode, AnalysisResult, CodeIssue, CorrectedFileOutput, OnePassAuditSummary, ProjectFile, StaticCheckResult } from '../src/shared/types.ts';

export const apiRouter = Router();

const projectFileSchema = z.object({
  id: z.string().min(1).max(160),
  name: z.string().min(1).max(260),
  path: z.string().min(1).max(500),
  language: z.string().min(1).max(60),
  content: z.string().max(MAX_SINGLE_FILE_BYTES),
  sizeBytes: z.number().int().nonnegative().optional(),
});

const screenshotSchema = z.object({
  name: z.string().min(1).max(200),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  base64Data: z.string().min(1).max(8_000_000),
});

const analyzeRequestSchema = z.object({
  mode: z.enum(['analyze', 'debug', 'fix', 'optimize', 'security']),
  files: z.array(projectFileSchema).min(1).max(MAX_FILE_COUNT),
  errorLog: z.string().max(60_000).optional().default(''),
  screenshot: screenshotSchema.nullable().optional(),
  customPrompt: z.string().max(2_500).optional().default(''),
  redactBeforeSend: z.boolean().optional().default(true),
  modelOverride: z.string().max(160).optional(),
  chunkContext: z.string().max(8_000).optional(),
});

const uploadZipSchema = z.object({
  fileName: z.string().min(1).max(260),
  base64Data: z.string().min(1).max(Math.ceil(MAX_ZIP_BYTES * 1.4)),
});

const chatRequestSchema = z.object({
  message: z.string().min(1).max(4_000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(12_000),
      })
    )
    .max(20)
    .optional()
    .default([]),
  files: z.array(projectFileSchema).max(MAX_FILE_COUNT).optional().default([]),
  errorLog: z.string().max(20_000).optional().default(''),
  latestSummary: z.string().max(10_000).optional().default(''),
  modelOverride: z.string().max(160).optional(),
  latestIssues: z
    .array(
      z.object({
        title: z.string(),
        severity: z.string(),
        fileName: z.string(),
        lineNumber: z.number().nullable().optional(),
        rootCause: z.string(),
      })
    )
    .max(60)
    .optional()
    .default([]),
  correctedFiles: z
    .array(
      z.object({
        path: z.string().min(1).max(500),
        summary: z.string().max(1_000).optional().default(''),
        content: z.string().max(MAX_SINGLE_FILE_BYTES).optional().default(''),
      })
    )
    .max(MAX_FILE_COUNT)
    .optional()
    .default([]),
  fixValidationSummary: z.string().max(4_000).optional().default(''),
  projectGraphSummary: z.string().max(4_000).optional().default(''),
});

const MAX_ZIP_ENTRIES = 2_000;

function buildOnePassAuditSummary(params: {
  sourceType: 'ai' | 'local-static';
  files: ProjectFile[];
  issues: CodeIssue[];
  staticChecks: StaticCheckResult[];
  correctedFiles: CorrectedFileOutput[];
  fixValidation?: AnalysisResult['fixValidation'];
  runtimeExecuted: boolean;
  duplicatesRemoved: number;
  droppedIssuesCount: number;
  rejectedFixNotes: string[];
  screenshotSkipped: boolean;
}): OnePassAuditSummary {
  const {
    sourceType,
    files,
    issues,
    staticChecks,
    correctedFiles,
    fixValidation,
    runtimeExecuted,
    duplicatesRemoved,
    droppedIssuesCount,
    rejectedFixNotes,
    screenshotSkipped,
  } = params;

  const criticalSec = issues.filter((i) => i.category === 'security' && i.severity === 'critical').length;
  const highSec = issues.filter((i) => i.category === 'security' && i.severity === 'high').length;
  const otherSec = issues.filter((i) => i.category === 'security').length - criticalSec - highSec;
  const criticalAll = issues.filter((i) => i.severity === 'critical').length;
  const highAll = issues.filter((i) => i.severity === 'high').length;

  const overallSecurityAssessment =
    criticalSec > 0
      ? `High Risk — ${criticalSec} critical and ${highSec} high-severity security finding(s) require immediate remediation before deployment.`
      : highSec > 0
      ? `Elevated Risk — ${highSec} high-severity security finding(s) detected and should be remediated before release.`
      : otherSec > 0
      ? `Moderate / Hardening Recommended — ${otherSec} lower-severity security finding(s) detected.`
      : 'No critical or high-severity security defects detected within the inspected files (static + AI scope only).';

  const hasFailedSyntax = staticChecks.some((c) => c.status === 'failed');
  let productionReadiness: OnePassAuditSummary['productionReadiness'];
  let productionReadinessReason: string;
  if (hasFailedSyntax || criticalAll > 0 || fixValidation?.finalFixConfidence === 'FAILED') {
    productionReadiness = 'not-ready';
    productionReadinessReason = hasFailedSyntax
      ? 'At least one file fails static syntax parsing.'
      : criticalAll > 0
      ? `${criticalAll} critical issue(s) remain unresolved.`
      : 'Proposed fix failed automated validation checks.';
  } else if (sourceType === 'local-static' || highAll > 0 || correctedFiles.length > 0 || issues.length > 0) {
    productionReadiness = 'conditional';
    productionReadinessReason =
      sourceType === 'local-static'
        ? 'Only local static analysis ran; AI semantic review and full runtime tests have not run.'
        : highAll > 0
        ? `${highAll} high-severity finding(s) should be resolved and re-verified before production.`
        : 'Minor or unverified items remain; verify fixes and run project test suites before deploying.';
  } else {
    productionReadiness = 'ready';
    productionReadinessReason = 'No syntax, security, or high-severity findings detected across inspected files.';
  }

  const supportedSyntaxFiles = staticChecks.filter((c) => c.status !== 'unsupported').length;
  const categoriesCompleted = [
    `Static syntax parsing (${supportedSyntaxFiles}/${files.length} file(s) matched parser)`,
    'Deterministic security, logic, financial, and runtime-risk rules',
    'Cross-file import, cycle, and dependency graph analysis',
    'Secret & credential exposure scanning/redaction',
    ...(sourceType === 'ai'
      ? [
          'Unified 30-domain AI code audit (logic, auth, DB, API, concurrency, perf, config, architecture, tests)',
          'Issue grounding & duplicate removal',
        ]
      : []),
    ...(correctedFiles.length > 0
      ? [
          'Automated fix integrity, signature & security regression checks',
          ...(runtimeExecuted ? ['Zero-permission sandbox execution on pure-logic Python/JS'] : []),
          ...(fixValidation?.reanalysisEngine === 'ai+static' ? ['Post-fix AI + static re-analysis'] : []),
        ]
      : []),
  ];

  const categoriesUnavailable = [
    'Full TypeScript compiler type-checking (tsc across full node_modules)',
    'Live dependency CVE / advisory database lookup (npm/PyPI OSV)',
    'External database, filesystem, HTTP, and authenticated runtime execution',
    ...(screenshotSkipped ? ['Uploaded image screenshot pixel inspection (text-only model)'] : []),
    ...(sourceType === 'local-static' ? ['AI semantic reasoning and full-file automated repair'] : []),
    ...(!runtimeExecuted ? ['Sandbox runtime execution (no eligible pure-logic snippet or local-only scan)'] : []),
  ];

  const unsupportedFiles = staticChecks
    .filter((c) => c.status === 'unsupported')
    .map((c) => ({ path: c.filePath, reason: 'No local AST/syntax parser for this file type (covered by generic rules/AI).' }));

  const confirmedCount = issues.filter((i) => i.confidence === 'confirmed').length;
  const possibleCount = issues.length - confirmedCount;
  const falsePositiveAssessment =
    issues.length === 0
      ? 'No findings raised in this pass.'
      : `${confirmedCount} confirmed (parser/grounded rule evidence), ${possibleCount} possible (context-dependent — verify before changing business logic).` +
        (droppedIssuesCount > 0 ? ` Filtered ${droppedIssuesCount} ungrounded or duplicate AI item(s).` : '');

  let fixReadinessNote: string;
  if (correctedFiles.length === 0) {
    fixReadinessNote =
      issues.length === 0
        ? 'No code corrections required.'
        : rejectedFixNotes.length > 0
        ? `No safe full-file fix passed admission checks (${rejectedFixNotes[0]}). Run Auto Fix or apply targeted snippet fixes.`
        : 'No full-file fix was generated in this pass. Click Auto Fix to generate validated full-file repairs.';
  } else if (fixValidation) {
    fixReadinessNote = `${correctedFiles.length} fix file(s) ready — confidence ${fixValidation.finalFixConfidence} (${fixValidation.issuesResolved.length} resolved, ${fixValidation.issuesRemaining.length} remaining, ${fixValidation.newIssuesIntroduced.length} new).`;
  } else {
    fixReadinessNote = `${correctedFiles.length} fix file(s) prepared. Review Diff / Fix before applying.`;
  }

  return {
    overallSecurityAssessment,
    productionReadiness,
    productionReadinessReason,
    categoriesCompleted,
    categoriesUnavailable,
    filesInspectedCount: files.length,
    filesSkipped: unsupportedFiles,
    duplicatesRemoved,
    falsePositiveAssessment,
    fixReadinessNote,
  };
}

const VALID_CATEGORIES = new Set<CodeIssue['category']>([
  'syntax',
  'runtime',
  'logic',
  'type',
  'security',
  'performance',
  'memory',
  'async',
  'database',
  'api',
  'dependency',
  'architecture',
  'compatibility',
  'maintainability',
]);

apiRouter.get('/health', async (_req, res) => {
  const keyCheck = inspectDeepSeekKey();
  let liveModel = keyCheck.model;
  if (keyCheck.status === 'ready' && keyCheck.provider === 'groq' && !process.env.DEEPSEEK_MODEL?.trim()) {
    try {
      const info = await listAvailableModels();
      liveModel = info.activeDefault;
    } catch {
      // Keep inspected fallback model if provider listing fails transiently.
    }
  }
  const providerLabel =
    keyCheck.provider === 'groq' ? 'Groq API' : keyCheck.provider === 'deepseek' ? 'DeepSeek API' : 'Custom OpenAI-compatible API';
  res.json({
    ok: true,
    provider: keyCheck.provider,
    providerLabel,
    keySourceEnv: keyCheck.keySourceEnv,
    model: liveModel,
    hasDeepSeekModelOnProvider: keyCheck.hasDeepSeekModelOnProvider,
    aiConfigured: keyCheck.status === 'ready',
    keyStatus: keyCheck.status,
    keyHint: keyCheck.hint,
    supportsImages: false,
    limits: {
      maxFileCount: MAX_FILE_COUNT,
      maxSingleFileBytes: MAX_SINGLE_FILE_BYTES,
      maxTotalBytes: MAX_TOTAL_BYTES,
      maxZipBytes: MAX_ZIP_BYTES,
    },
    staticParsers: ['python-ast', 'json', 'javascript', 'typescript', 'jsx', 'tsx', 'css'],
    runtimeExecutionAvailable: true,
    runtimeNote: `Pure-logic Python/JS snippets execute in a strict zero-permission sandbox (empty env, no FS/network). External DB/IO/system code is never executed. ${providerLabel} inspection is active.`,
  });
});

apiRouter.get('/models', async (_req, res) => {
  try {
    const info = await listAvailableModels();
    res.json(info);
  } catch (err) {
    const mapped = mapDeepSeekError(err);
    res.status(mapped.status).json({ error: mapped.message, models: [] });
  }
});

async function buildLocalStaticAnalysis(
  normalizedFiles: ProjectFile[],
  mode: AnalysisMode,
  errorLog = ''
): Promise<AnalysisResult> {
  const { checks: staticChecks, astIssues } = await runStaticSyntaxChecksWithAst(normalizedFiles);
  const projectGraph = analyzeProjectGraph(normalizedFiles);
  const ruleIssues = mergeUniqueIssues(astIssues, runLocalStaticRules(normalizedFiles));

  let redactedSecretsCount = 0;
  for (const file of normalizedFiles) {
    redactedSecretsCount += redactSecrets(file.content).count;
  }
  if (errorLog) {
    redactedSecretsCount += redactSecrets(errorLog).count;
  }

  const graphIssues: CodeIssue[] = [
    ...projectGraph.unresolvedImports.map((edge, idx) => ({
      id: `graph-unresolved-${idx + 1}`,
      title: `Unresolved local import: ${edge.specifier}`,
      category: 'dependency' as const,
      severity: 'high' as const,
      confidence: 'possible' as const,
      source: 'static-rule' as const,
      verificationState: 'syntax-checked' as const,
      fileName: edge.fromFile,
      lineNumber: edge.line,
      endLineNumber: edge.line,
      problematicCode: edge.specifier,
      rootCause: 'Referenced relative file or header is not present in the uploaded project workspace.',
      explanation: 'This file may exist outside the uploaded selection, have a typo in its path, or be missing from the project.',
      recommendedSolution: 'Upload the referenced file or verify the relative import path.',
      correctedCode: '',
    })),
    ...projectGraph.circularDependencies.map((cycle, idx) => ({
      id: `graph-cycle-${idx + 1}`,
      title: 'Circular dependency detected',
      category: 'architecture' as const,
      severity: 'medium' as const,
      confidence: 'confirmed' as const,
      source: 'static-rule' as const,
      verificationState: 'syntax-checked' as const,
      fileName: cycle[0],
      lineNumber: null,
      endLineNumber: null,
      problematicCode: cycle.join(' -> '),
      rootCause: 'Two or more files import each other in a cycle.',
      explanation: 'Circular dependencies can cause undefined imports at initialization time and make modules harder to test independently.',
      recommendedSolution: 'Extract shared types or helpers into a neutral module imported by both files.',
      correctedCode: '',
    })),
  ];

  const syntaxIssues: CodeIssue[] = staticChecks
    .filter((c) => c.status === 'failed')
    .map((c, idx) => ({
      id: `syntax-${idx + 1}`,
      title: `Syntax error in ${c.filePath}`,
      category: 'syntax' as const,
      severity: 'critical' as const,
      confidence: 'confirmed' as const,
      source: 'static-rule' as const,
      verificationState: 'syntax-checked' as const,
      fileName: c.filePath,
      lineNumber: c.line ?? null,
      endLineNumber: c.line ?? null,
      problematicCode: '',
      rootCause: c.message,
      explanation: `The local ${c.language} static parser could not parse this file cleanly.`,
      recommendedSolution: 'Fix the syntax error at the reported line and re-run static syntax validation.',
      correctedCode: '',
    }));

  const allIssues = [...syntaxIssues, ...ruleIssues.map((i) => ({ ...i, verificationState: 'syntax-checked' as const })), ...graphIssues];
  const staticPassed = staticChecks.filter((c) => c.status === 'passed').map((c) => `${c.filePath}: ${c.message}`);
  const staticFailed = staticChecks.filter((c) => c.status === 'failed').map((c) => `${c.filePath}: ${c.message}`);
  const healthScore = computeHealthScore(allIssues);

  const projectLabel =
    normalizedFiles.length === 1
      ? normalizedFiles[0].path
      : `${normalizedFiles[0].path.split('/')[0] || 'Project'} (${normalizedFiles.length} files)`;

  return {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    mode,
    sourceType: 'local-static',
    providerLabel: 'Local Static Engine',
    modelUsed: 'Parsers + Deterministic Rules',
    projectLabel,
    summary: `Local static scan inspected ${normalizedFiles.length} file(s) without AI or runtime execution and found ${allIssues.length} issue(s) (${syntaxIssues.length} syntax, ${ruleIssues.length} rule-based, ${graphIssues.length} dependency/architecture).`,
    languagesDetected: Array.from(new Set(normalizedFiles.map((f) => f.language))),
    filesInspected: normalizedFiles.map((f) => f.path),
    missingContextQuestions: projectGraph.unresolvedImports.map(
      (u) => `Upload or confirm the target file for "${u.specifier}" imported by ${u.fromFile}:${u.line}.`
    ),
    issues: allIssues,
    correctedFiles: [],
    securityHighlights: allIssues
      .filter((i) => i.category === 'security')
      .map((i) => `${i.fileName}${i.lineNumber ? `:${i.lineNumber}` : ''} — ${i.title}`),
    performanceHighlights: allIssues
      .filter((i) => i.category === 'performance' || i.category === 'memory')
      .map((i) => `${i.fileName}${i.lineNumber ? `:${i.lineNumber}` : ''} — ${i.title}`),
    architectureNotes: projectGraph.circularDependencies.map((cycle) => ({
      area: 'Module Coupling',
      observation: `Circular import chain: ${cycle.join(' -> ')}`,
      recommendation: 'Move shared utilities/types into a lower-level module to break the cycle.',
    })),
    testingStatus: {
      executed: false,
      environment: 'Local static parsers (Python AST / JSON / esbuild) + deterministic rules + import graph (no runtime execution)',
      summary:
        staticFailed.length > 0
          ? `Static syntax parsing detected ${staticFailed.length} parse error(s). No user code was executed.`
          : staticPassed.length > 0
          ? `Static syntax parsing passed for ${staticPassed.length} file(s). Runtime behavior was not executed.`
          : 'No local syntax parser matched these file types. Only deterministic pattern and graph checks ran.',
      verifiedItems: staticPassed,
      unverifiedItems: [
        ...staticFailed,
        'Deep semantic reasoning and automated full-file repair require a connected AI provider.',
        'Runtime execution, external APIs, and database queries were not executed in this environment.',
      ],
      suggestedTestCases: [],
      staticChecks,
    },
    projectGraph,
    redactedSecretsCount,
    healthScore,
    healthBasis: `Calculated strictly from ${allIssues.length} local static rule/parser finding(s).`,
    unifiedAudit: buildOnePassAuditSummary({
      sourceType: 'local-static',
      files: normalizedFiles,
      issues: allIssues,
      staticChecks,
      correctedFiles: [],
      runtimeExecuted: false,
      duplicatesRemoved: Math.max(0, astIssues.length + runLocalStaticRules(normalizedFiles).length - ruleIssues.length),
      droppedIssuesCount: 0,
      rejectedFixNotes: [],
      screenshotSkipped: false,
    }),
  };
}

apiRouter.post('/validate-syntax', async (req, res) => {
  const parsed = z.object({ files: z.array(projectFileSchema).min(1).max(MAX_FILE_COUNT) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid files payload.' });
    return;
  }
  try {
    const checks = await runStaticSyntaxChecks(
      parsed.data.files.map((f) => ({ ...f, sizeBytes: f.sizeBytes ?? Buffer.byteLength(f.content, 'utf8') }))
    );
    res.json({ checks });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Static check failed.' });
  }
});

apiRouter.post('/static-scan', async (req, res) => {
  const parsed = z
    .object({
      files: z.array(projectFileSchema).min(1).max(MAX_FILE_COUNT),
      mode: z.enum(['analyze', 'debug', 'fix', 'optimize', 'security']).optional().default('analyze'),
      errorLog: z.string().max(60_000).optional().default(''),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid static scan payload.' });
    return;
  }

  try {
    const normalizedFiles: ProjectFile[] = parsed.data.files.map((f) => ({
      ...f,
      language: f.language || detectLanguage(f.path, f.content),
      sizeBytes: f.sizeBytes ?? Buffer.byteLength(f.content, 'utf8'),
    }));
    const result = await buildLocalStaticAnalysis(normalizedFiles, parsed.data.mode, parsed.data.errorLog);
    res.json({ result });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Local static scan failed.' });
  }
});

async function handleValidateFixRequest(req: import('express').Request, res: import('express').Response) {
  const parsed = z
    .object({
      path: z.string().min(1).max(500),
      language: z.string().min(1).max(60),
      content: z.string().max(MAX_SINGLE_FILE_BYTES),
      originalContent: z.string().max(MAX_SINGLE_FILE_BYTES).optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid validation payload.' });
    return;
  }

  try {
    const lang = parsed.data.language || detectLanguage(parsed.data.path, parsed.data.content);
    const candidate: ProjectFile = {
      id: 'recheck',
      name: parsed.data.path.split('/').pop() ?? parsed.data.path,
      path: parsed.data.path,
      language: lang,
      content: parsed.data.content,
      sizeBytes: Buffer.byteLength(parsed.data.content, 'utf8'),
    };
    const originalFile: ProjectFile = {
      ...candidate,
      id: 'original',
      content: parsed.data.originalContent ?? parsed.data.content,
    };

    const [{ checks: syntaxChecks, astIssues }, runtime] = await Promise.all([
      runStaticSyntaxChecksWithAst([candidate]),
      runIsolatedRuntimeChecks([candidate]),
    ]);
    const remainingIssues = mergeUniqueIssues(astIssues, runLocalStaticRules([candidate]));
    const auditWarnings =
      parsed.data.originalContent !== undefined
        ? auditGeneratedFixSecurity(originalFile, candidate.content)
        : [];
    const behavior =
      parsed.data.originalContent !== undefined
        ? verifyBehaviorPreservation([{ original: originalFile, correctedContent: candidate.content }])
        : null;

    const syntaxCheck = syntaxChecks[0];
    const hasFailedSyntax = syntaxCheck?.status === 'failed';
    const securityStatus =
      auditWarnings.some((w) => w.startsWith('SECURITY WARNING:') || w.startsWith('SAFETY WARNING:')) ||
      remainingIssues.some((i) => i.id.includes('finance-') && i.confidence === 'confirmed')
        ? ('failed' as const)
        : remainingIssues.some((i) => i.category === 'security')
        ? ('warnings' as const)
        : ('passed' as const);

    const hasIntegrityDefect =
      hasFailedSyntax ||
      remainingIssues.some(
        (i) =>
          i.id.includes('undefined_name') ||
          i.id.includes('arg_count') ||
          i.id.includes('duplicate_def') ||
          i.id.includes('duplicate_class')
      );

    const confidence = computeFixConfidence({
      correctedCount: 1,
      syntaxFailedCount: hasFailedSyntax ? 1 : 0,
      syntaxUnsupportedCount: syntaxCheck?.status === 'unsupported' ? 1 : 0,
      codeIntegrityStatus: hasIntegrityDefect ? 'failed' : 'passed',
      securityValidationStatus: securityStatus,
      behaviorStatus: behavior?.status ?? 'preserved',
      runtimeTests: runtime,
      issuesRemaining: remainingIssues,
      newIssuesIntroduced: [],
      reanalysisEngine: 'static-only',
    });

    const runtimePassed = runtime.executed && runtime.tests.every((t) => t.status === 'passed');
    res.json({
      syntaxCheck,
      remainingIssues,
      executed: runtime.executed,
      runtimeTests: runtime.tests,
      runtimeSummary: runtime.summary,
      validationWarnings: auditWarnings,
      behaviorPreservation: behavior,
      confidence: confidence.status,
      confidenceReason: confidence.reason,
      verificationState:
        confidence.status === 'VERIFIED' || runtimePassed
          ? 'test-executed'
          : syntaxCheck?.status === 'passed'
          ? 'syntax-checked'
          : 'ai-suggested',
      note: runtime.executed
        ? `${runtime.summary} Full AI re-analysis runs automatically during Auto Fix.`
        : `${runtime.summary} Checked with static AST/rules; no unsafe runtime execution occurred.`,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Fix validation failed.' });
  }
}

apiRouter.post('/recheck-fix', handleValidateFixRequest);
apiRouter.post('/validate-fix', handleValidateFixRequest);

apiRouter.post('/upload-zip', async (req, res) => {
  const parsed = uploadZipSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid ZIP upload payload or archive exceeds the 15 MB limit.' });
    return;
  }

  try {
    const buffer = Buffer.from(parsed.data.base64Data, 'base64');
    if (buffer.length > MAX_ZIP_BYTES) {
      res.status(400).json({ error: 'ZIP archive exceeds the 15 MB limit.' });
      return;
    }

    const zip = await JSZip.loadAsync(buffer);
    const extracted: ProjectFile[] = [];
    const skipped: string[] = [];
    let totalBytes = 0;

    const entries = Object.values(zip.files);
    if (entries.length > MAX_ZIP_ENTRIES) {
      res.status(400).json({ error: `ZIP archive has too many entries (${entries.length}). Maximum allowed is ${MAX_ZIP_ENTRIES}.` });
      return;
    }

    for (const entry of entries) {
      if (entry.dir) continue;
      if (extracted.length >= MAX_FILE_COUNT) {
        skipped.push(`${entry.name} (file limit ${MAX_FILE_COUNT} reached)`);
        continue;
      }

      const safePath = sanitizeProjectPath(entry.name);
      if (!safePath) {
        skipped.push(`${entry.name} (ignored or unsafe path)`);
        continue;
      }
      if (isBinaryFileName(safePath)) {
        skipped.push(`${safePath} (binary file)`);
        continue;
      }

      const hintedSize = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
      if (typeof hintedSize === 'number' && hintedSize > MAX_SINGLE_FILE_BYTES) {
        skipped.push(`${safePath} (exceeds 600 KB limit)`);
        continue;
      }
      if (typeof hintedSize === 'number' && totalBytes + hintedSize > MAX_TOTAL_BYTES) {
        skipped.push(`${safePath} (project size limit reached)`);
        continue;
      }

      const rawBytes = await entry.async('uint8array');
      if (rawBytes.byteLength > MAX_SINGLE_FILE_BYTES) {
        skipped.push(`${safePath} (exceeds 600 KB limit)`);
        continue;
      }
      if (totalBytes + rawBytes.byteLength > MAX_TOTAL_BYTES) {
        skipped.push(`${safePath} (project size limit reached)`);
        continue;
      }

      const content = new TextDecoder('utf-8', { fatal: false }).decode(rawBytes);
      if (isLikelyBinaryContent(content)) {
        skipped.push(`${safePath} (binary content)`);
        continue;
      }

      totalBytes += rawBytes.byteLength;
      const parts = safePath.split('/');
      const name = parts[parts.length - 1];
      extracted.push({
        id: crypto.randomUUID(),
        name,
        path: safePath,
        language: detectLanguage(safePath, content),
        content,
        sizeBytes: rawBytes.byteLength,
      });
    }

    if (extracted.length === 0) {
      res.status(400).json({
        error: 'No readable source files were found in the uploaded ZIP archive.',
        skipped,
      });
      return;
    }

    res.json({
      archiveName: parsed.data.fileName,
      files: extracted,
      skipped,
      totalBytes,
    });
  } catch (err) {
    res.status(400).json({
      error: `Failed to unpack ZIP archive: ${err instanceof Error ? err.message : 'Corrupted archive'}`,
    });
  }
});

function parseAiIssues(
  modelData: Record<string, unknown>,
  normalizedFiles: ProjectFile[],
  staticChecks: StaticCheckResult[]
): { finalIssues: CodeIssue[]; droppedIssuesCount: number } {
  const rawIssues = Array.isArray(modelData.issues) ? modelData.issues : [];
  const safeIssues: CodeIssue[] = rawIssues.map((item, idx) => {
    const obj = (item ?? {}) as Record<string, unknown>;
    const rawCategory = String(obj.category ?? 'logic') as CodeIssue['category'];
    return {
      id: `issue-${idx + 1}-${crypto.randomBytes(3).toString('hex')}`,
      title: String(obj.title ?? 'Detected Issue'),
      category: VALID_CATEGORIES.has(rawCategory) ? rawCategory : 'logic',
      severity: normalizeSeverity(String(obj.severity ?? 'medium')),
      confidence: normalizeConfidence(String(obj.confidence ?? 'possible')),
      source: 'ai',
      verificationState: 'ai-suggested',
      fileName: String(obj.fileName ?? normalizedFiles[0].path),
      lineNumber:
        typeof obj.lineNumber === 'number' && Number.isFinite(obj.lineNumber) ? Math.round(obj.lineNumber) : null,
      endLineNumber:
        typeof obj.endLineNumber === 'number' && Number.isFinite(obj.endLineNumber) ? Math.round(obj.endLineNumber) : null,
      problematicCode: redactSecrets(String(obj.problematicCode ?? '')).redactedText,
      rootCause: redactSecrets(String(obj.rootCause ?? '')).redactedText,
      explanation: redactSecrets(String(obj.explanation ?? '')).redactedText,
      failureSequence: obj.failureSequence ? redactSecrets(String(obj.failureSequence)).redactedText : undefined,
      downstreamImpact: obj.downstreamImpact ? redactSecrets(String(obj.downstreamImpact)).redactedText : undefined,
      recommendedSolution: redactSecrets(String(obj.recommendedSolution ?? '')).redactedText,
      correctedCode: redactSecrets(String(obj.correctedCode ?? '')).redactedText,
    };
  });

  const { grounded: groundedAiIssues, droppedCount: droppedIssuesCount } = groundAndValidateIssues(
    safeIssues,
    normalizedFiles
  );

  const verifiedStaticSyntaxIssues: CodeIssue[] = staticChecks
    .filter((c) => c.status === 'failed')
    .map((c, idx) => ({
      id: `verified-syntax-${idx + 1}`,
      title: `Confirmed syntax error in ${c.filePath}`,
      category: 'syntax' as const,
      severity: 'critical' as const,
      confidence: 'confirmed' as const,
      source: 'static-rule' as const,
      verificationState: 'syntax-checked' as const,
      fileName: c.filePath,
      lineNumber: c.line ?? null,
      endLineNumber: c.line ?? null,
      problematicCode: (
        normalizedFiles.find((f) => f.path === c.filePath)?.content.split('\n')[(c.line ?? 1) - 1] ?? ''
      ).trim(),
      rootCause: c.message,
      explanation: `Confirmed by local ${c.language} parser (no code was executed).`,
      recommendedSolution: 'Fix the syntax error at the reported line and re-run analysis.',
      correctedCode: '',
    }));

  return {
    finalIssues: mergeUniqueIssues(verifiedStaticSyntaxIssues, groundedAiIssues),
    droppedIssuesCount,
  };
}

async function parseCorrectedFilesFromModel(
  modelData: Record<string, unknown>,
  normalizedFiles: ProjectFile[],
  _redactBeforeSend: boolean
): Promise<{ correctedFiles: CorrectedFileOutput[]; rejectedFixNotes: string[] }> {
  const rawCorrected = Array.isArray(modelData.correctedFiles) ? modelData.correctedFiles : [];
  const filesByPath = new Map(normalizedFiles.map((f) => [f.path, f]));
  const rejectedFixNotes: string[] = [];
  const safeCorrectedFiles: CorrectedFileOutput[] = [];

  for (const item of rawCorrected) {
    const obj = (item ?? {}) as Record<string, unknown>;
    const rawPath = String(obj.path ?? obj.filePath ?? obj.fileName ?? obj.name ?? '').trim();
    const cleanedPath = rawPath.replace(/^\.\//, '');
    const originalFile =
      filesByPath.get(rawPath) ??
      filesByPath.get(cleanedPath) ??
      normalizedFiles.find((f) => f.name === cleanedPath || f.path.endsWith(`/${cleanedPath}`)) ??
      (normalizedFiles.length === 1 && !rawPath ? normalizedFiles[0] : undefined);
    if (!originalFile) {
      if (rawPath) {
        rejectedFixNotes.push(`Skipped proposed fix for unknown file path: ${rawPath}`);
      }
      continue;
    }
    const pathStr = originalFile.path;

    const contentStr = String(obj.content ?? '');
    const validation = validateCorrectedFileCandidate(originalFile, contentStr);
    if (!validation.valid) {
      rejectedFixNotes.push(`Skipped proposed fix for ${pathStr}: ${validation.rejectedReason}`);
      continue;
    }

    const fixChecks = await runStaticSyntaxChecks([
      {
        ...originalFile,
        content: contentStr,
        sizeBytes: Buffer.byteLength(contentStr, 'utf8'),
      },
    ]);
    const fixSyntax = fixChecks[0];
    const securityWarnings = auditGeneratedFixSecurity(originalFile, contentStr);
    const warnings = [...validation.warnings, ...securityWarnings];
    if (fixSyntax?.status === 'failed') {
      warnings.push(`Syntax check failed on proposed fix: ${fixSyntax.message}${fixSyntax.line ? ` (line ${fixSyntax.line})` : ''}`);
    }

    const changesExplained = Array.isArray(obj.changesExplained)
      ? obj.changesExplained.map((c) => redactSecrets(String(c)).redactedText).filter(Boolean)
      : undefined;

    safeCorrectedFiles.push({
      path: pathStr,
      content: contentStr,
      summary: redactSecrets(String(obj.summary ?? 'Proposed correction')).redactedText,
      changesExplained: changesExplained && changesExplained.length > 0 ? changesExplained : undefined,
      baseHash: hashContent(originalFile.content),
      syntaxStatus: fixSyntax?.status,
      syntaxMessage: fixSyntax?.message,
      validationWarnings: warnings.length > 0 ? warnings : undefined,
    });
  }

  return { correctedFiles: safeCorrectedFiles, rejectedFixNotes };
}

function buildFilesPromptContext(
  targetFiles: ProjectFile[],
  redactBeforeSend: boolean
): { context: string; redactedCount: number } {
  let redactedCount = 0;
  const context = targetFiles
    .map((file) => {
      const textToSend = redactBeforeSend ? redactSecrets(file.content) : { redactedText: file.content, count: 0 };
      redactedCount += textToSend.count;
      const numbered = textToSend.redactedText
        .split('\n')
        .map((line, idx) => `${idx + 1} | ${line}`)
        .join('\n');
      return `=== FILE: ${file.path} (language: ${file.language}) ===\n${numbered}`;
    })
    .join('\n\n');
  return { context, redactedCount };
}

apiRouter.post('/analyze', async (req, res) => {
  const parsed = analyzeRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid analysis request.',
      details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).slice(0, 5),
    });
    return;
  }

  const startedAtMs = Date.now();
  const { mode, files, errorLog, screenshot, customPrompt, redactBeforeSend, modelOverride, chunkContext } =
    parsed.data;
  const totalBytes = files.reduce((acc, f) => acc + Buffer.byteLength(f.content, 'utf8'), 0);
  if (totalBytes > MAX_TOTAL_BYTES) {
    res.status(400).json({ error: 'Combined chunk/project files exceed the 4 MB request limit.' });
    return;
  }

  const normalizedFiles: ProjectFile[] = files.map((f) => ({
    ...f,
    language: f.language || detectLanguage(f.path, f.content),
    sizeBytes: f.sizeBytes ?? Buffer.byteLength(f.content, 'utf8'),
  }));

  const { checks: staticChecks, astIssues } = await runStaticSyntaxChecksWithAst(normalizedFiles);
  const localRuleIssues = mergeUniqueIssues(astIssues, runLocalStaticRules(normalizedFiles));
  const projectGraph = analyzeProjectGraph(normalizedFiles);

  const { context: preparedFilesContext, redactedCount: initialFileRedactions } = buildFilesPromptContext(
    normalizedFiles,
    redactBeforeSend
  );
  let redactedSecretsCount = initialFileRedactions;

  const errorLogRedacted = redactBeforeSend ? redactSecrets(errorLog) : { redactedText: errorLog, count: 0 };
  redactedSecretsCount += errorLogRedacted.count;

  const staticCheckSummary = staticChecks
    .map((check) => `- ${check.filePath} [${check.status}]: ${check.message}${check.line ? ` (line ${check.line})` : ''}`)
    .join('\n');

  const graphSummaryParts: string[] = [];
  if (projectGraph.unresolvedImports.length > 0) {
    graphSummaryParts.push(
      `Unresolved local imports: ${projectGraph.unresolvedImports.map((u) => `${u.fromFile}:${u.line} -> ${u.specifier}`).join(', ')}`
    );
  }
  if (projectGraph.circularDependencies.length > 0) {
    graphSummaryParts.push(
      `Circular dependencies: ${projectGraph.circularDependencies.map((c) => c.join(' -> ')).join('; ')}`
    );
  }
  if (projectGraph.externalPackages.length > 0) {
    graphSummaryParts.push(`External packages referenced: ${projectGraph.externalPackages.join(', ')}`);
  }

  const staticHintLines = localRuleIssues
    .slice(0, 18)
    .map((i) => `- ${i.fileName}:${i.lineNumber ?? '?'} [${i.severity}/${i.confidence}] ${i.title} — ${i.rootCause}`);

  const textPromptParts = [
    `Analysis Mode: ${mode.toUpperCase()}`,
    `Files Provided (${normalizedFiles.length}): ${normalizedFiles.map((f) => f.path).join(', ')}`,
    `Local Static Syntax Check Results:\n${staticCheckSummary}`,
    ...(staticHintLines.length > 0
      ? [`Verified Local AST / Static Hints (confirm or clarify context):\n${staticHintLines.join('\n')}`]
      : []),
    ...(graphSummaryParts.length > 0 ? [`Project Relationship Analysis:\n${graphSummaryParts.join('\n')}`] : []),
    ...(chunkContext ? [`Large Project Chunk Context:\n${chunkContext}`] : []),
  ];

  if (errorLogRedacted.redactedText.trim()) {
    textPromptParts.push(`Error Log / Stack Trace:\n${errorLogRedacted.redactedText.trim()}`);
  }
  if (customPrompt.trim()) {
    textPromptParts.push(`Additional User Focus:\n${customPrompt.trim()}`);
  }
  const screenshotWarning = screenshot
    ? 'An error screenshot was attached, but the active text model cannot inspect image pixels directly. Paste the error text into Error Log / Stack Trace for exact correlation.'
    : null;
  if (screenshotWarning) {
    textPromptParts.push('Note: An image screenshot was attached but NOT passed to this text-only model.');
  }

  textPromptParts.push(`Submitted Source Code (line-numbered):\n\n${preparedFilesContext}`);
  textPromptParts.push(
    mode === 'fix'
      ? 'Return ONLY valid JSON conforming to the schema. You MUST include a complete, working corrected file entry in correctedFiles (with exact path matching the submitted file) preserving all original function signatures and unrelated logic while fixing every confirmed security/database/financial/validation/logic issue.'
      : 'Return ONLY valid JSON conforming to the schema. Include complete corrected file contents in correctedFiles for any file needing fixes.'
  );

  try {
    let aiResult = await callDeepSeekChat({
      systemInstruction: buildModeSystemPrompt(mode),
      userContent: textPromptParts.join('\n\n'),
      jsonMode: true,
      maxTokens: mode === 'fix' || mode === 'analyze' ? 8192 : 6144,
      modelOverride,
    });
    const activeProviderLabel =
      aiResult.provider === 'groq' ? 'Groq API' : aiResult.provider === 'deepseek' ? 'DeepSeek API' : 'AI Provider';

    if (!aiResult.content.trim()) {
      res.status(502).json({ error: `${activeProviderLabel} returned an empty response. Please try again.` });
      return;
    }

    let modelData: Record<string, unknown>;
    try {
      modelData = extractJsonObject(aiResult.content);
    } catch {
      // One automatic retry with a stricter JSON-only reminder and extra token headroom before failing.
      try {
        aiResult = await callDeepSeekChat({
          systemInstruction: buildModeSystemPrompt(mode),
          userContent: [
            ...textPromptParts,
            'IMPORTANT: Your previous response could not be parsed as valid JSON. Return ONLY a complete, syntactically valid JSON object with properly escaped newlines and quotes — zero markdown commentary outside the JSON object.',
          ].join('\n\n'),
          jsonMode: true,
          maxTokens: mode === 'fix' ? 8192 : 6144,
          modelOverride,
        });
        modelData = extractJsonObject(aiResult.content);
      } catch {
        res.status(502).json({ error: `${activeProviderLabel} returned malformed JSON. Please retry the analysis.` });
        return;
      }
    }

    const { finalIssues, droppedIssuesCount } = parseAiIssues(modelData, normalizedFiles, staticChecks);
    // Merge confirmed local AST / deterministic rule findings so Analyze, Debug, and Fix never miss them.
    const combinedIssues = mergeUniqueIssues(
      finalIssues,
      localRuleIssues.map((i) => ({ ...i, verificationState: 'syntax-checked' as const }))
    );

    let { correctedFiles: initialCorrectedFiles, rejectedFixNotes } = await parseCorrectedFilesFromModel(
      modelData,
      normalizedFiles,
      redactBeforeSend
    );

    // In Auto Fix or Unified One-Pass Analyze mode, if real issues exist but the AI omitted correctedFiles, retry once for full fixes.
    if ((mode === 'fix' || mode === 'analyze') && combinedIssues.length > 0 && initialCorrectedFiles.length === 0) {
      try {
        const retryIssuesList = combinedIssues
          .slice(0, 15)
          .map((i) => `- ${i.fileName}:${i.lineNumber ?? '?'} [${i.severity}] ${i.title} — ${i.rootCause}`)
          .join('\n');
        const fixRetryAi = await callDeepSeekChat({
          systemInstruction: buildModeSystemPrompt('fix'),
          userContent: [
            `Files Requiring Complete Fixes: ${normalizedFiles.map((f) => f.path).join(', ')}`,
            `Confirmed / Detected Issues to Fix:\n${retryIssuesList}`,
            `Submitted Source Code (line-numbered):\n\n${preparedFilesContext}`,
            'You omitted correctedFiles in your previous reply. Return ONLY valid JSON containing COMPLETE correctedFiles (exact file paths, full file contents, zero truncation, preserving all original signatures and working logic).',
          ].join('\n\n'),
          jsonMode: true,
          maxTokens: 8192,
          modelOverride,
        });
        const fixRetryData = extractJsonObject(fixRetryAi.content);
        const parsedRetry = await parseCorrectedFilesFromModel(fixRetryData, normalizedFiles, redactBeforeSend);
        if (parsedRetry.correctedFiles.length > 0) {
          initialCorrectedFiles = parsedRetry.correctedFiles;
        }
        rejectedFixNotes = [...rejectedFixNotes, ...parsedRetry.rejectedFixNotes];
      } catch {
        // Keep original result honestly if targeted retry fails.
      }
    }

    let safeCorrectedFiles = initialCorrectedFiles;
    let fixValidation: AnalysisResult['fixValidation'];

    if (initialCorrectedFiles.length > 0) {
      const validationRun = await validateAndReanalyzeFixes({
        mode,
        originalFiles: normalizedFiles,
        originalIssues: combinedIssues,
        originalStaticCount: localRuleIssues.length,
        initialCorrectedFiles,
        startedAtMs,
        maxRepairRetries: mode === 'fix' ? 2 : 1,
        repairFix: async ({ originalFiles, candidateFiles, problems }) => {
          const { context: candCtx } = buildFilesPromptContext(candidateFiles, redactBeforeSend);
          const origFns = originalFiles.map((f) => f.path).join(', ');
          const repairPrompt = [
            `A previous fix candidate for (${origFns}) failed validation checks.`,
            `Detected problems in the candidate code that MUST be fixed:\n${problems.map((p) => `- ${p}`).join('\n')}`,
            `Candidate Source Code (line-numbered):\n\n${candCtx}`,
            `Return ONLY valid JSON conforming to the schema with updated COMPLETE correctedFiles fixing every listed problem while preserving all original function signatures and working behavior.`,
          ].join('\n\n');

          const repairAi = await callDeepSeekChat({
            systemInstruction: buildModeSystemPrompt('fix'),
            userContent: repairPrompt,
            jsonMode: true,
            maxTokens: 6144,
            modelOverride,
          });
          const repairData = extractJsonObject(repairAi.content);
          const parsedRepair = await parseCorrectedFilesFromModel(repairData, originalFiles, redactBeforeSend);
          // Re-anchor baseHash against original uploaded content so Apply Fix compares properly
          return parsedRepair.correctedFiles;
        },
        reanalyze: async (candidateFiles) => {
          const { checks: reChecks, astIssues: reAst } = await runStaticSyntaxChecksWithAst(candidateFiles);
          const reLocal = mergeUniqueIssues(reAst, runLocalStaticRules(candidateFiles));
          const { context: reCtx } = buildFilesPromptContext(candidateFiles, redactBeforeSend);
          const reStaticSummary = reChecks
            .map((c) => `- ${c.filePath} [${c.status}]: ${c.message}${c.line ? ` (line ${c.line})` : ''}`)
            .join('\n');
          const reHintLines = reLocal
            .slice(0, 15)
            .map((i) => `- ${i.fileName}:${i.lineNumber ?? '?'} [${i.severity}/${i.confidence}] ${i.title} — ${i.rootCause}`);

          const rePrompt = [
            'Analysis Mode: ANALYZE (Automatic Post-Fix Re-Analysis)',
            `Files Provided (${candidateFiles.length}): ${candidateFiles.map((f) => f.path).join(', ')}`,
            `Local Static Syntax Check Results:\n${reStaticSummary}`,
            ...(reHintLines.length > 0 ? [`Local AST / Static Hints:\n${reHintLines.join('\n')}`] : []),
            `Corrected Source Code to Re-Analyze (line-numbered):\n\n${reCtx}`,
            'Evaluate ONLY the corrected code strictly. Report any remaining bugs, unresolved security/financial/validation flaws, or newly introduced issues. If zero defects remain, return issues: []. Do NOT generate correctedFiles.',
          ].join('\n\n');

          const reAi = await callDeepSeekChat({
            systemInstruction: buildModeSystemPrompt('analyze'),
            userContent: rePrompt,
            jsonMode: true,
            maxTokens: 3072,
            modelOverride,
          });
          const reData = extractJsonObject(reAi.content);
          const parsedRe = parseAiIssues(reData, candidateFiles, reChecks);
          return {
            issues: mergeUniqueIssues(parsedRe.finalIssues, reLocal),
            staticChecks: reChecks,
            engine: 'ai+static',
          };
        },
      });

      safeCorrectedFiles = validationRun.correctedFiles;
      fixValidation = validationRun.fixValidation;
    }

    const staticFailed = staticChecks.filter((c) => c.status === 'failed').map((c) => `${c.filePath}: ${c.message}`);
    const staticPassed = staticChecks.filter((c) => c.status === 'passed').map((c) => `${c.filePath}: ${c.message}`);

    const healthScore = computeHealthScore(combinedIssues);
    const projectLabel =
      normalizedFiles.length === 1
        ? normalizedFiles[0].path
        : `${normalizedFiles[0].path.split('/')[0] || 'Project'} (${normalizedFiles.length} files)`;

    const runtimeExecuted = Boolean(fixValidation?.runtimeTestsPerformed.executed);
    const runtimeVerifiedItems = (fixValidation?.runtimeTestsPerformed.tests ?? [])
      .filter((t) => t.status === 'passed')
      .map((t) => `${t.name}: ${t.details}`);
    const runtimeUnverifiedItems = (fixValidation?.runtimeTestsPerformed.tests ?? [])
      .filter((t) => t.status !== 'passed')
      .map((t) => `${t.name} [${t.status}]: ${t.details}`);

    const result: AnalysisResult = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      mode,
      sourceType: 'ai',
      providerLabel: activeProviderLabel,
      modelUsed: aiResult.model,
      projectLabel,
      summary: redactSecrets(String(modelData.summary ?? 'Analysis completed.')).redactedText,
      languagesDetected: Array.isArray(modelData.languagesDetected)
        ? modelData.languagesDetected.map(String)
        : Array.from(new Set(normalizedFiles.map((f) => f.language))),
      filesInspected: normalizedFiles.map((f) => f.path),
      missingContextQuestions: [
        ...(screenshotWarning ? [screenshotWarning] : []),
        ...(Array.isArray(modelData.missingContextQuestions) ? modelData.missingContextQuestions.map(String) : []),
      ],
      issues: combinedIssues,
      correctedFiles: safeCorrectedFiles,
      securityHighlights: Array.isArray(modelData.securityHighlights)
        ? modelData.securityHighlights.map((s) => redactSecrets(String(s)).redactedText)
        : [],
      performanceHighlights: Array.isArray(modelData.performanceHighlights)
        ? modelData.performanceHighlights.map((s) => redactSecrets(String(s)).redactedText)
        : [],
      architectureNotes: Array.isArray(modelData.architectureNotes)
        ? modelData.architectureNotes.map((n) => {
            const note = (n ?? {}) as Record<string, unknown>;
            return {
              area: String(note.area ?? 'Architecture'),
              observation: redactSecrets(String(note.observation ?? '')).redactedText,
              recommendation: redactSecrets(String(note.recommendation ?? '')).redactedText,
            };
          })
        : [],
      testingStatus: {
        executed: runtimeExecuted,
        environment: fixValidation
          ? `${fixValidation.runtimeTestsPerformed.environment} + ${activeProviderLabel} (${aiResult.model})`
          : `Static parser (Python AST / JSON / esbuild) + ${activeProviderLabel} (${aiResult.model}) inspection only`,
        summary: fixValidation
          ? `Fix Confidence: ${fixValidation.finalFixConfidence}. ${fixValidation.runtimeTestsPerformed.summary}`
          : staticFailed.length > 0
          ? `Static syntax parsing detected ${staticFailed.length} parse error(s). No user code was executed.`
          : staticPassed.length > 0
          ? `Static syntax parsing passed for ${staticPassed.length} file(s). Runtime behavior was not executed.`
          : `No local syntax parser matched these file types. Inspection was static ${activeProviderLabel} AI analysis only.`,
        verifiedItems: [
          ...staticPassed,
          ...safeCorrectedFiles
            .filter((f) => f.syntaxStatus === 'passed')
            .map((f) => `Proposed fix syntax-checked: ${f.path} (${f.syntaxMessage ?? 'OK'})`),
          ...runtimeVerifiedItems,
        ],
        unverifiedItems: [
          ...staticFailed,
          ...rejectedFixNotes,
          ...runtimeUnverifiedItems,
          ...(droppedIssuesCount > 0
            ? [`Filtered ${droppedIssuesCount} duplicate or ungrounded AI finding(s) that did not match submitted files.`]
            : []),
          ...(screenshotWarning ? ['Uploaded screenshot image was not inspected by the text-only AI model.'] : []),
          ...(Array.isArray(modelData.unverifiedItems) ? modelData.unverifiedItems.map(String) : []),
          ...(!runtimeExecuted
            ? ['Runtime execution, external APIs, and database queries were not executed in this environment.']
            : []),
        ],
        suggestedTestCases: Array.isArray(modelData.suggestedTestCases)
          ? modelData.suggestedTestCases.map(String)
          : [],
        staticChecks,
      },
      projectGraph,
      redactedSecretsCount,
      healthScore,
      healthBasis: `Calculated from ${combinedIssues.length} grounded finding(s), weighted by severity and confirmed/possible classification.`,
      unifiedAudit: buildOnePassAuditSummary({
        sourceType: 'ai',
        files: normalizedFiles,
        issues: combinedIssues,
        staticChecks,
        correctedFiles: safeCorrectedFiles,
        fixValidation,
        runtimeExecuted,
        duplicatesRemoved: Math.max(0, finalIssues.length + localRuleIssues.length - combinedIssues.length) + droppedIssuesCount,
        droppedIssuesCount,
        rejectedFixNotes,
        screenshotSkipped: Boolean(screenshotWarning),
      }),
      ...(fixValidation ? { fixValidation } : {}),
    };

    res.json({ result, ...(screenshotWarning ? { warning: screenshotWarning } : {}) });
  } catch (err) {
    const mapped = mapDeepSeekError(err, modelOverride);
    const fallbackStaticResult = await buildLocalStaticAnalysis(normalizedFiles, mode, errorLog);
    res.status(mapped.status).json({ error: mapped.message, fallbackStaticResult });
  }
});

apiRouter.post('/chat', async (req, res) => {
  const parsed = chatRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid chat message payload.' });
    return;
  }

  const {
    message,
    history,
    files,
    errorLog,
    latestSummary,
    latestIssues,
    correctedFiles,
    fixValidationSummary,
    projectGraphSummary,
    modelOverride,
  } = parsed.data;

  const totalBytes = files.reduce((acc, f) => acc + Buffer.byteLength(f.content, 'utf8'), 0);
  if (totalBytes > MAX_TOTAL_BYTES) {
    res.status(400).json({ error: 'Combined project files exceed the 4 MB chat context limit.' });
    return;
  }

  const fileContext = files
    .map((f) => {
      const safe = redactSecrets(f.content).redactedText;
      const truncated = safe.length > 18_000 ? `${safe.slice(0, 18_000)}\n... [truncated for context budget]` : safe;
      return `=== FILE: ${f.path} (${f.language}) ===\n${truncated}`;
    })
    .join('\n\n');

  const issueContext = latestIssues
    .map((i) => `- [${i.severity}] ${i.title} (${i.fileName}${i.lineNumber ? `:${i.lineNumber}` : ''}): ${i.rootCause}`)
    .join('\n');

  const fixContext = correctedFiles
    .map((f) => {
      const safe = redactSecrets(f.content).redactedText;
      const snippet = safe.length > 6_000 ? `${safe.slice(0, 6_000)}\n... [truncated]` : safe;
      return `=== PROPOSED FIX: ${f.path} ===\nSummary: ${f.summary || 'Proposed fix'}\n${snippet}`;
    })
    .join('\n\n');

  const systemInstruction = [
    'You are Code Analyzer, a senior software engineer and debugging specialist answering follow-up questions about the active code project.',
    'Ground every answer strictly in the files, logs, analysis summary, detected issues, proposed fixes, validation summary, and dependency graph provided below.',
    'Never pretend to have executed code or inspected files not provided.',
    'Answer concisely, accurately, and clearly (match the language the user asks in if helpful, e.g. English or Roman Urdu).',
    'Redact any secrets as [REDACTED_CREDENTIAL].',
    latestSummary ? `\nActive Analysis Summary:\n${latestSummary}` : '',
    fixValidationSummary ? `\nFix Validation Status:\n${fixValidationSummary}` : '',
    projectGraphSummary ? `\nProject Dependency Graph:\n${projectGraphSummary}` : '',
    issueContext ? `\nActive Detected Issues:\n${issueContext}` : '',
    fixContext ? `\nProposed Corrected Files:\n${fixContext}` : '',
    errorLog.trim() ? `\nActive Error Log:\n${redactSecrets(errorLog).redactedText.slice(0, 4000)}` : '',
    fileContext ? `\nActive Project Files:\n${fileContext}` : '\nNo project files are currently loaded.',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const messages: DeepSeekMessage[] = [
      ...history
        .slice(-12)
        .filter((msg) => msg.content.trim().length > 0)
        .map((msg) => ({
          role: msg.role,
          content: redactSecrets(msg.content).redactedText,
        })),
      {
        role: 'user',
        content: redactSecrets(message).redactedText,
      },
    ];

    const aiResult = await callDeepSeekChat({
      systemInstruction,
      messages,
      jsonMode: false,
      maxTokens: 2048,
      modelOverride,
    });

    if (!aiResult.content.trim()) {
      res.status(502).json({ error: 'The AI assistant returned an empty response. Please try again.' });
      return;
    }

    res.json({ reply: redactSecrets(aiResult.content).redactedText });
  } catch (err) {
    const mapped = mapDeepSeekError(err, modelOverride);
    res.status(mapped.status).json({ error: mapped.message });
  }
});
