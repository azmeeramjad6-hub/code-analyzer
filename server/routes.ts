import { Router } from 'express';
import crypto from 'crypto';
import JSZip from 'jszip';
import { z } from 'zod';
import {
  buildModeSystemPrompt,
  callDeepSeekChat,
  extractJsonObject,
  inspectDeepSeekKey,
  listAvailableModels,
  mapDeepSeekError,
} from './deepseek';
import type { DeepSeekMessage } from './deepseek';
import { runStaticSyntaxChecks, runStaticSyntaxChecksWithAst } from './staticChecks';
import {
  auditGeneratedFixSecurity,
  groundAndValidateIssues,
  hashContent,
  mergeUniqueIssues,
  validateCorrectedFileCandidate,
} from '../src/shared/issueValidator';
import { detectLanguage } from '../src/shared/languageDetect';
import { redactSecrets } from '../src/shared/redactor';
import { computeHealthScore } from '../src/shared/reportUtils';
import { analyzeProjectGraph } from '../src/shared/projectGraph';
import { runLocalStaticRules } from '../src/shared/staticAnalyzer';
import {
  MAX_FILE_COUNT,
  MAX_SINGLE_FILE_BYTES,
  MAX_TOTAL_BYTES,
  MAX_ZIP_BYTES,
  isBinaryFileName,
  isLikelyBinaryContent,
  sanitizeProjectPath,
} from '../src/shared/validation';
import { normalizeConfidence, normalizeSeverity } from '../src/shared/types';
import type { AnalysisMode, AnalysisResult, CodeIssue, ProjectFile } from '../src/shared/types';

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
});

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

apiRouter.get('/health', (_req, res) => {
  const keyCheck = inspectDeepSeekKey();
  const providerLabel =
    keyCheck.provider === 'groq' ? 'Groq API' : keyCheck.provider === 'deepseek' ? 'DeepSeek API' : 'Custom OpenAI-compatible API';
  res.json({
    ok: true,
    provider: keyCheck.provider,
    providerLabel,
    keySourceEnv: keyCheck.keySourceEnv,
    model: keyCheck.model,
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
    runtimeExecutionAvailable: false,
    runtimeNote: `Untrusted code is never executed on this server. Static syntax parsing (Python AST, JSON, JS/TS/CSS) and ${providerLabel} inspection are active.`,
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

apiRouter.post('/recheck-fix', async (req, res) => {
  const parsed = z
    .object({
      path: z.string().min(1).max(500),
      language: z.string().min(1).max(60),
      content: z.string().max(MAX_SINGLE_FILE_BYTES),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid recheck payload.' });
    return;
  }

  try {
    const candidate: ProjectFile = {
      id: 'recheck',
      name: parsed.data.path.split('/').pop() ?? parsed.data.path,
      path: parsed.data.path,
      language: parsed.data.language || detectLanguage(parsed.data.path, parsed.data.content),
      content: parsed.data.content,
      sizeBytes: Buffer.byteLength(parsed.data.content, 'utf8'),
    };
    const [syntaxChecks, remainingIssues] = await Promise.all([
      runStaticSyntaxChecks([candidate]),
      Promise.resolve(runLocalStaticRules([candidate])),
    ]);
    res.json({
      syntaxCheck: syntaxChecks[0],
      remainingIssues,
      executed: false,
      verificationState: syntaxChecks[0]?.status === 'passed' ? 'syntax-checked' : 'ai-suggested',
      note: 'Checked with static syntax parsing and deterministic rules only; runtime tests were not executed.',
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Fix recheck failed.' });
  }
});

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

apiRouter.post('/analyze', async (req, res) => {
  const parsed = analyzeRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid analysis request.',
      details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).slice(0, 5),
    });
    return;
  }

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

  let redactedSecretsCount = 0;
  const preparedFilesContext = normalizedFiles
    .map((file) => {
      const textToSend = redactBeforeSend ? redactSecrets(file.content) : { redactedText: file.content, count: 0 };
      redactedSecretsCount += textToSend.count;
      const numbered = textToSend.redactedText
        .split('\n')
        .map((line, idx) => `${idx + 1} | ${line}`)
        .join('\n');
      return `=== FILE: ${file.path} (language: ${file.language}) ===\n${numbered}`;
    })
    .join('\n\n');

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
      ? 'Return ONLY valid JSON conforming to the schema. You MUST include a complete, working corrected file entry in correctedFiles (with exact path matching the submitted file) preserving all unrelated logic and fixing every confirmed security/database/validation/logic issue.'
      : 'Return ONLY valid JSON conforming to the schema. Include complete corrected file contents in correctedFiles for any file needing fixes.'
  );

  try {
    const aiResult = await callDeepSeekChat({
      systemInstruction: buildModeSystemPrompt(mode),
      userContent: textPromptParts.join('\n\n'),
      jsonMode: true,
      maxTokens: mode === 'fix' ? 6144 : 4096,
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
      res.status(502).json({ error: `${activeProviderLabel} returned malformed JSON. Please retry the analysis.` });
      return;
    }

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

    // Preserve confirmed static parser syntax errors and verified AST/local rules without duplicating AI findings.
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

    const finalIssues = mergeUniqueIssues(verifiedStaticSyntaxIssues, groundedAiIssues);

    const rawCorrected = Array.isArray(modelData.correctedFiles) ? modelData.correctedFiles : [];
    const filesByPath = new Map(normalizedFiles.map((f) => [f.path, f]));
    const rejectedFixNotes: string[] = [];
    const safeCorrectedFiles: AnalysisResult['correctedFiles'] = [];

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

      const contentStr = redactBeforeSend
        ? redactSecrets(String(obj.content ?? '')).redactedText
        : String(obj.content ?? '');
      const validation = validateCorrectedFileCandidate(originalFile, contentStr);
      if (!validation.valid) {
        rejectedFixNotes.push(`Skipped proposed fix for ${pathStr}: ${validation.rejectedReason}`);
        continue;
      }

      // Run real static syntax check (Python AST / JSON / esbuild) on the generated fix itself.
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

      safeCorrectedFiles.push({
        path: pathStr,
        content: contentStr,
        summary: redactSecrets(String(obj.summary ?? 'Proposed correction')).redactedText,
        baseHash: hashContent(originalFile.content),
        syntaxStatus: fixSyntax?.status,
        syntaxMessage: fixSyntax?.message,
        validationWarnings: warnings.length > 0 ? warnings : undefined,
      });
    }

    const staticFailed = staticChecks.filter((c) => c.status === 'failed').map((c) => `${c.filePath}: ${c.message}`);
    const staticPassed = staticChecks.filter((c) => c.status === 'passed').map((c) => `${c.filePath}: ${c.message}`);

    const healthScore = computeHealthScore(finalIssues);
    const projectLabel =
      normalizedFiles.length === 1
        ? normalizedFiles[0].path
        : `${normalizedFiles[0].path.split('/')[0] || 'Project'} (${normalizedFiles.length} files)`;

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
      issues: finalIssues,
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
        executed: false,
        environment: `Static parser (Python AST / JSON / esbuild) + ${activeProviderLabel} (${aiResult.model}) inspection only`,
        summary:
          staticFailed.length > 0
            ? `Static syntax parsing detected ${staticFailed.length} parse error(s). No user code was executed.`
            : staticPassed.length > 0
            ? `Static syntax parsing passed for ${staticPassed.length} file(s). Runtime behavior was not executed.`
            : `No local syntax parser matched these file types. Inspection was static ${activeProviderLabel} AI analysis only.`,
        verifiedItems: [
          ...staticPassed,
          ...safeCorrectedFiles
            .filter((f) => f.syntaxStatus === 'passed')
            .map((f) => `Proposed fix syntax-checked: ${f.path} (${f.syntaxMessage ?? 'OK'})`),
        ],
        unverifiedItems: [
          ...staticFailed,
          ...rejectedFixNotes,
          ...(droppedIssuesCount > 0
            ? [`Filtered ${droppedIssuesCount} duplicate or ungrounded AI finding(s) that did not match submitted files.`]
            : []),
          ...(screenshotWarning ? ['Uploaded screenshot image was not inspected by the text-only AI model.'] : []),
          ...(Array.isArray(modelData.unverifiedItems) ? modelData.unverifiedItems.map(String) : []),
          'Runtime execution, external APIs, and database queries were not executed in this environment.',
        ],
        suggestedTestCases: Array.isArray(modelData.suggestedTestCases)
          ? modelData.suggestedTestCases.map(String)
          : [],
        staticChecks,
      },
      projectGraph,
      redactedSecretsCount,
      healthScore,
      healthBasis: `Calculated from ${finalIssues.length} grounded finding(s), weighted by severity and confirmed/possible classification.`,
    };

    res.json({ result, ...(screenshotWarning ? { warning: screenshotWarning } : {}) });
  } catch (err) {
    const mapped = mapDeepSeekError(err);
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

  const { message, history, files, errorLog, latestSummary, latestIssues, modelOverride } = parsed.data;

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

  const systemInstruction = [
    'You are Code Analyzer, a senior software engineer and debugging specialist answering follow-up questions about the active code project.',
    'Ground every answer strictly in the files, logs, and analysis summary provided below.',
    'Never pretend to have executed code or inspected files not provided.',
    'Redact any secrets as [REDACTED_CREDENTIAL].',
    latestSummary ? `\nActive Analysis Summary:\n${latestSummary}` : '',
    issueContext ? `\nActive Detected Issues:\n${issueContext}` : '',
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
    const mapped = mapDeepSeekError(err);
    res.status(mapped.status).json({ error: mapped.message });
  }
});
