import { compareAnalysisResults } from '../src/shared/compareUtils.ts';
import { verifyBehaviorPreservation } from '../src/shared/behaviorVerifier.ts';
import {
  auditGeneratedFixSecurity,
  hashContent,
  mergeUniqueIssues,
  validateCorrectedFileCandidate,
} from '../src/shared/issueValidator.ts';
import { analyzeProjectGraph } from '../src/shared/projectGraph.ts';
import { runLocalStaticRules } from '../src/shared/staticAnalyzer.ts';
import { normalizeConfidence, normalizeSeverity } from '../src/shared/types.ts';
import type {
  AnalysisMode,
  AnalysisResult,
  CodeIssue,
  CorrectedFileOutput,
  FixConfidenceStatus,
  FixValidationReport,
  ProjectFile,
  StaticCheckResult,
} from '../src/shared/types.ts';
import { runIsolatedRuntimeChecks } from './sandboxRunner.ts';
import { runStaticSyntaxChecksWithAst } from './staticChecks.ts';

export interface AnalyzerPassOutput {
  issues: CodeIssue[];
  staticChecks: StaticCheckResult[];
  engine: 'ai+static' | 'static-only';
}

export type ReanalyzeCallback = (files: ProjectFile[]) => Promise<AnalyzerPassOutput>;
export type RepairFixCallback = (params: {
  originalFiles: ProjectFile[];
  candidateFiles: ProjectFile[];
  problems: string[];
}) => Promise<CorrectedFileOutput[]>;

export function computeFixConfidence(input: {
  correctedCount: number;
  syntaxFailedCount: number;
  syntaxUnsupportedCount: number;
  codeIntegrityStatus: FixValidationReport['codeIntegrityStatus']['status'];
  securityValidationStatus: FixValidationReport['securityValidationStatus']['status'];
  behaviorStatus: FixValidationReport['originalBehaviorPreservation']['status'];
  runtimeTests: FixValidationReport['runtimeTestsPerformed'];
  issuesRemaining: CodeIssue[];
  newIssuesIntroduced: CodeIssue[];
  reanalysisEngine: 'ai+static' | 'static-only';
}): { status: FixConfidenceStatus; reason: string } {
  if (input.correctedCount === 0) {
    return {
      status: 'UNVERIFIED',
      reason: 'No corrected files were produced to validate.',
    };
  }

  const hasRuntimeFailure = input.runtimeTests.tests.some((t) => t.status === 'failed');
  const hasNewCriticalOrHigh = input.newIssuesIntroduced.some((i) => {
    const s = normalizeSeverity(i.severity);
    return s === 'critical' || s === 'high';
  });

  // 1. FAILED: Any syntax error, code integrity failure, security failure, runtime crash, dropped functions, or newly introduced critical/high bug
  if (input.syntaxFailedCount > 0) {
    return {
      status: 'FAILED',
      reason: `${input.syntaxFailedCount} corrected file(s) failed static syntax parsing.`,
    };
  }
  if (hasRuntimeFailure) {
    return {
      status: 'FAILED',
      reason: 'Isolated runtime execution failed with a runtime error on the corrected code.',
    };
  }
  if (input.securityValidationStatus === 'failed') {
    return {
      status: 'FAILED',
      reason: 'Security validation detected an unsafe or regressive pattern in the proposed fix.',
    };
  }
  if (input.codeIntegrityStatus === 'failed') {
    return {
      status: 'FAILED',
      reason: 'Code integrity checks failed (missing functions, undefined names, or broken structure).',
    };
  }
  if (input.behaviorStatus === 'incomplete') {
    return {
      status: 'FAILED',
      reason: 'Original functions or classes were removed from the corrected file.',
    };
  }
  if (hasNewCriticalOrHigh) {
    return {
      status: 'FAILED',
      reason: 'Re-analysis detected newly introduced critical or high severity issue(s) in the corrected code.',
    };
  }

  // 2. Check unresolved confirmed issues (severe or lower confirmed defects block VERIFIED)
  const remainingConfirmed = input.issuesRemaining.filter(
    (i) => normalizeConfidence(i.confidence) === 'confirmed'
  );
  const remainingSevere = remainingConfirmed.filter((i) => {
    const s = normalizeSeverity(i.severity);
    return s === 'critical' || s === 'high';
  });

  if (remainingSevere.length > 0) {
    return {
      status: 'PARTIALLY VERIFIED',
      reason: `Syntax and security structure passed, but ${remainingSevere.length} confirmed critical/high issue(s) still remain after re-analysis.`,
    };
  }
  if (remainingConfirmed.length > 0) {
    return {
      status: 'PARTIALLY VERIFIED',
      reason: `Severe checks passed, but ${remainingConfirmed.length} confirmed issue(s) remain unresolved after re-analysis.`,
    };
  }

  // 3. Check completeness of verification (runtime skipped/unavailable, AI re-analysis fallback, behavior shifts, warnings)
  const runtimeAllPassed =
    input.runtimeTests.executed &&
    input.runtimeTests.tests.length > 0 &&
    input.runtimeTests.tests.every((t) => t.status === 'passed');

  const incompleteReasons: string[] = [];
  if (input.syntaxUnsupportedCount > 0) {
    incompleteReasons.push('local syntax parser unavailable for at least one corrected file type');
  }
  if (input.reanalysisEngine !== 'ai+static') {
    incompleteReasons.push('AI semantic re-analysis did not complete (static re-analysis only)');
  }
  if (!runtimeAllPassed) {
    incompleteReasons.push('runtime execution skipped/unavailable for external dependencies or unsupported runtime');
  }
  if (input.behaviorStatus === 'behavior-changed') {
    incompleteReasons.push('function parameter signature(s) changed');
  }
  if (input.securityValidationStatus === 'warnings' || input.codeIntegrityStatus === 'warnings') {
    incompleteReasons.push('non-fatal validation warnings remain');
  }
  if (input.newIssuesIntroduced.length > 0) {
    incompleteReasons.push(`${input.newIssuesIntroduced.length} lower-severity new note(s) surfaced`);
  }

  if (incompleteReasons.length === 0) {
    return {
      status: 'VERIFIED',
      reason:
        'Syntax parsing, AST code integrity, security audit, original behavior preservation, AI + static re-analysis, and isolated runtime execution all passed with zero remaining severe or newly introduced defects.',
    };
  }

  // If neither static parsing nor AI re-analysis nor runtime execution verified the files
  if (
    input.syntaxUnsupportedCount === input.correctedCount &&
    input.reanalysisEngine !== 'ai+static' &&
    !input.runtimeTests.executed
  ) {
    return {
      status: 'UNVERIFIED',
      reason: 'Insufficient automated verification evidence: no parser, sandbox runtime, or AI re-analysis could verify these files.',
    };
  }

  return {
    status: 'PARTIALLY VERIFIED',
    reason: `Checks passed for syntax and core safety, but verification is incomplete: ${incompleteReasons.join('; ')}.`,
  };
}

function buildWorkspaceWithFixes(
  originalFiles: ProjectFile[],
  correctedFiles: CorrectedFileOutput[]
): ProjectFile[] {
  const fixMap = new Map(correctedFiles.map((cf) => [cf.path, cf.content]));
  return originalFiles.map((f) => {
    const replacement = fixMap.get(f.path);
    if (replacement === undefined) return f;
    return {
      ...f,
      content: replacement,
      sizeBytes: Buffer.byteLength(replacement, 'utf8'),
    };
  });
}

function applyDeterministicValidationToFixes(
  originalFiles: ProjectFile[],
  correctedFiles: CorrectedFileOutput[],
  staticChecks: StaticCheckResult[],
  staticIssues: CodeIssue[]
): CorrectedFileOutput[] {
  const origMap = new Map(originalFiles.map((f) => [f.path, f]));
  const syntaxMap = new Map(staticChecks.map((c) => [c.filePath, c]));

  return correctedFiles.map((cf) => {
    const orig = origMap.get(cf.path);
    const syntax = syntaxMap.get(cf.path);
    const warnings: string[] = [];

    if (orig) {
      const candidateCheck = validateCorrectedFileCandidate(orig, cf.content);
      warnings.push(...candidateCheck.warnings);
      warnings.push(...auditGeneratedFixSecurity(orig, cf.content));
    }
    if (syntax?.status === 'failed') {
      warnings.push(
        `Syntax check failed on proposed fix: ${syntax.message}${syntax.line ? ` (line ${syntax.line})` : ''}`
      );
    }

    const fileStaticIssues = staticIssues.filter(
      (i) => i.fileName === cf.path && normalizeConfidence(i.confidence) === 'confirmed'
    );
    for (const issue of fileStaticIssues) {
      if (
        issue.category === 'security' ||
        issue.category === 'runtime' ||
        issue.category === 'database' ||
        issue.id.includes('finance-')
      ) {
        warnings.push(`${issue.title}${issue.lineNumber ? ` (line ${issue.lineNumber})` : ''}`);
      }
    }

    const dedupedWarnings = Array.from(new Set(warnings));
    return {
      ...cf,
      syntaxStatus: syntax?.status,
      syntaxMessage: syntax?.message,
      validationWarnings: dedupedWarnings.length > 0 ? dedupedWarnings : undefined,
    };
  });
}

export interface FixValidationEngineInput {
  mode: AnalysisMode;
  originalFiles: ProjectFile[];
  originalIssues: CodeIssue[];
  originalStaticCount: number;
  initialCorrectedFiles: CorrectedFileOutput[];
  reanalyze: ReanalyzeCallback;
  repairFix?: RepairFixCallback;
  maxRepairRetries?: number;
  startedAtMs?: number;
}

export async function validateAndReanalyzeFixes(input: FixValidationEngineInput): Promise<{
  correctedFiles: CorrectedFileOutput[];
  fixValidation: FixValidationReport;
}> {
  const maxRetries = input.maxRepairRetries ?? (input.mode === 'fix' ? 2 : 0);
  // Track validation/repair budget from validation start so slow initial LLM calls never starve repair or re-analysis
  const validationStartedAt = Date.now();
  const VALIDATION_BUDGET_MS = 45_000;
  const startedAt = validationStartedAt;
  const TIME_BUDGET_MS = VALIDATION_BUDGET_MS;

  let currentCorrected = input.initialCorrectedFiles;
  let repairRetriesUsed = 0;
  const seenCandidateHashes = new Set<string>();

  const computeWorkspaceHash = (list: CorrectedFileOutput[]) =>
    list
      .slice()
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((c) => `${c.path}:${hashContent(c.content)}`)
      .join('|');

  let candidateWorkspace = buildWorkspaceWithFixes(input.originalFiles, currentCorrected);
  let currentHash = computeWorkspaceHash(currentCorrected);
  seenCandidateHashes.add(currentHash);

  type CachedEval = {
    hash: string;
    syntaxChecks: StaticCheckResult[];
    astIssues: CodeIssue[];
    localIssues: CodeIssue[];
    runtimeTests: FixValidationReport['runtimeTestsPerformed'];
    correctedFiles: CorrectedFileOutput[];
  };
  let cachedEval: CachedEval | null = null;
  let staticEvalCount = 0;

  const evaluateCandidate = async (): Promise<CachedEval> => {
    if (cachedEval && cachedEval.hash === currentHash) {
      return cachedEval;
    }
    const correctedPathsSet = new Set(currentCorrected.map((cf) => cf.path));
    const correctedOnly = candidateWorkspace.filter((f) => correctedPathsSet.has(f.path));
    const [{ checks: syntaxChecks, astIssues }, runtimeTests] = await Promise.all([
      runStaticSyntaxChecksWithAst(candidateWorkspace),
      runIsolatedRuntimeChecks(correctedOnly),
    ]);
    const localIssues = mergeUniqueIssues(astIssues, runLocalStaticRules(candidateWorkspace));
    const validatedFiles = applyDeterministicValidationToFixes(
      input.originalFiles,
      currentCorrected,
      syntaxChecks,
      localIssues
    );
    staticEvalCount += 1;
    cachedEval = {
      hash: currentHash,
      syntaxChecks,
      astIssues,
      localIssues,
      runtimeTests,
      correctedFiles: validatedFiles,
    };
    return cachedEval;
  };

  const scoreCandidate = (ev: CachedEval, missingCount: number): number => {
    const syntaxFails = ev.syntaxChecks.filter((c) => c.status === 'failed').length;
    const runtimeFails = ev.runtimeTests.tests.filter((t) => t.status === 'failed').length;
    const securityWarns = ev.correctedFiles.reduce(
      (sum, cf) =>
        sum +
        (cf.validationWarnings ?? []).filter(
          (w) => w.includes('SECURITY WARNING:') || w.includes('SAFETY WARNING:')
        ).length,
      0
    );
    const confirmedSevere = ev.localIssues.filter(
      (i) =>
        normalizeConfidence(i.confidence) === 'confirmed' &&
        (i.severity === 'critical' || i.severity === 'high')
    ).length;
    return syntaxFails * 100 + runtimeFails * 80 + missingCount * 60 + securityWarns * 40 + confirmedSevere * 10 + ev.localIssues.length;
  };
  let bestSnap: { score: number; corrected: CorrectedFileOutput[]; workspace: ProjectFile[]; hash: string; evalSnap: CachedEval } | null = null;

  // Bounded repair retry loop when deterministic checks reveal fixable flaws
  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    if (Date.now() - startedAt > TIME_BUDGET_MS || !input.repairFix) break;

    const evalSnap = await evaluateCandidate();
    currentCorrected = evalSnap.correctedFiles;

    const pairs = currentCorrected
      .map((cf) => {
        const orig = input.originalFiles.find((f) => f.path === cf.path);
        return orig ? { original: orig, correctedContent: cf.content } : null;
      })
      .filter((x): x is { original: ProjectFile; correctedContent: string } => x !== null);

    const behavior = verifyBehaviorPreservation(pairs);

    const problems: string[] = [];
    for (const c of evalSnap.syntaxChecks) {
      if (c.status === 'failed') {
        problems.push(`${c.filePath}:${c.line ?? '?'} Syntax error — ${c.message}`);
      }
    }
    for (const cf of currentCorrected) {
      for (const w of cf.validationWarnings ?? []) {
        problems.push(`${cf.path}: ${w}`);
      }
    }
    for (const missing of behavior.missingFunctions) {
      problems.push(`Missing original symbol: ${missing}`);
    }
    for (const rt of evalSnap.runtimeTests.tests) {
      if (rt.status === 'failed') {
        problems.push(`Runtime failure in ${rt.filePath}: ${rt.details}`);
      }
    }
    for (const issue of evalSnap.localIssues) {
      if (
        normalizeConfidence(issue.confidence) === 'confirmed' &&
        (issue.severity === 'critical' || issue.severity === 'high')
      ) {
        problems.push(
          `${issue.fileName}:${issue.lineNumber ?? '?'} [${issue.severity}] ${issue.title} — ${issue.rootCause}`
        );
      }
    }

    const candidateScore = scoreCandidate(evalSnap, behavior.missingFunctions.length);
    if (!bestSnap || candidateScore < bestSnap.score) {
      bestSnap = {
        score: candidateScore,
        corrected: currentCorrected,
        workspace: candidateWorkspace,
        hash: currentHash,
        evalSnap,
      };
    }

    if (problems.length === 0) break;

    try {
      const repaired = await input.repairFix({
        originalFiles: input.originalFiles,
        candidateFiles: candidateWorkspace,
        problems: Array.from(new Set(problems)).slice(0, 14),
      });
      if (repaired.length === 0) break;

      // Merge repaired files by path so partial repair replies do not silently drop other corrected files
      const mergedMap = new Map(currentCorrected.map((cf) => [cf.path, cf]));
      for (const rf of repaired) {
        mergedMap.set(rf.path, rf);
      }
      const nextCorrected = Array.from(mergedMap.values());
      const nextHash = computeWorkspaceHash(nextCorrected);
      if (seenCandidateHashes.has(nextHash)) break; // Avoid duplicate work on identical output
      seenCandidateHashes.add(nextHash);

      currentCorrected = nextCorrected;
      currentHash = nextHash;
      candidateWorkspace = buildWorkspaceWithFixes(input.originalFiles, currentCorrected);
      repairRetriesUsed += 1;
    } catch {
      break;
    }
  }

  // Evaluate latest candidate and roll back to the best candidate if a repair retry introduced a regression
  let finalEval = await evaluateCandidate();
  if (bestSnap && bestSnap.hash !== currentHash) {
    const latestPairs = finalEval.correctedFiles
      .map((cf) => {
        const orig = input.originalFiles.find((f) => f.path === cf.path);
        return orig ? { original: orig, correctedContent: cf.content } : null;
      })
      .filter((x): x is { original: ProjectFile; correctedContent: string } => x !== null);
    const latestBehavior = verifyBehaviorPreservation(latestPairs);
    const latestScore = scoreCandidate(finalEval, latestBehavior.missingFunctions.length);
    if (latestScore > bestSnap.score) {
      currentCorrected = bestSnap.corrected;
      currentHash = bestSnap.hash;
      candidateWorkspace = bestSnap.workspace;
      finalEval = bestSnap.evalSnap;
    }
  }
  const finalSyntaxChecks = finalEval.syntaxChecks;
  const finalAstIssues = finalEval.astIssues;
  const finalLocalIssues = finalEval.localIssues;
  const runtimeTestsPerformed = finalEval.runtimeTests;
  currentCorrected = finalEval.correctedFiles;
  const finalGraph = analyzeProjectGraph(candidateWorkspace);

  // Automatic Re-Analysis via Analyzer (avoid duplicate pass if time budget is exhausted)
  let reanalysisEngine: 'ai+static' | 'static-only' = 'static-only';
  let reanalyzedIssues: CodeIssue[] = finalLocalIssues;
  let reanalysisAttempts = 0;

  if (Date.now() - startedAt <= TIME_BUDGET_MS + 10_000) {
    reanalysisAttempts = 1;
    try {
      const pass = await input.reanalyze(candidateWorkspace);
      reanalyzedIssues = mergeUniqueIssues(finalLocalIssues, pass.issues);
      reanalysisEngine = pass.engine;
    } catch {
      reanalysisEngine = 'static-only';
      reanalyzedIssues = finalLocalIssues;
    }
  }

  // Build baseline vs post-fix comparison
  const makePseudoResult = (issues: CodeIssue[], checks: StaticCheckResult[]): AnalysisResult => ({
    id: 'compare',
    timestamp: new Date().toISOString(),
    mode: input.mode,
    projectLabel: 'fix-validation',
    summary: '',
    languagesDetected: [],
    filesInspected: candidateWorkspace.map((f) => f.path),
    missingContextQuestions: [],
    issues,
    correctedFiles: [],
    securityHighlights: [],
    performanceHighlights: [],
    architectureNotes: [],
    testingStatus: {
      executed: false,
      environment: '',
      summary: '',
      verifiedItems: [],
      unverifiedItems: [],
      suggestedTestCases: [],
      staticChecks: checks,
    },
    redactedSecretsCount: 0,
    healthScore: null,
    healthBasis: '',
  });

  const cmp = compareAnalysisResults(
    makePseudoResult(input.originalIssues, []),
    makePseudoResult(reanalyzedIssues, finalSyntaxChecks)
  );

  // Code Integrity Evaluation (scope unsupported parser count strictly to corrected files for confidence grading)
  const correctedPathsSet = new Set(currentCorrected.map((cf) => cf.path));
  const correctedSyntaxChecks = finalSyntaxChecks.filter((c) => correctedPathsSet.has(c.filePath));
  const syntaxPassedCount = finalSyntaxChecks.filter((c) => c.status === 'passed').length;
  const syntaxFailedCount = finalSyntaxChecks.filter((c) => c.status === 'failed').length;
  const syntaxUnsupportedCount = finalSyntaxChecks.filter((c) => c.status === 'unsupported').length;
  const correctedSyntaxUnsupportedCount = correctedSyntaxChecks.filter((c) => c.status === 'unsupported').length;

  const pairs = currentCorrected
    .map((cf) => {
      const orig = input.originalFiles.find((f) => f.path === cf.path);
      return orig ? { original: orig, correctedContent: cf.content } : null;
    })
    .filter((x): x is { original: ProjectFile; correctedContent: string } => x !== null);
  const originalBehaviorPreservation = verifyBehaviorPreservation(pairs);

  const undefinedIssues = finalAstIssues.filter((i) => i.id.includes('undefined_name'));
  const argCountIssues = finalAstIssues.filter((i) => i.id.includes('arg_count'));
  const duplicateIssues = finalAstIssues.filter((i) => i.id.includes('duplicate'));
  const missingReturnIssues = finalAstIssues.filter((i) => i.id.includes('missing_return'));

  const integrityChecks: FixValidationReport['codeIntegrityStatus']['checks'] = [
    {
      name: 'Syntax & Indentation Parsing',
      status: syntaxFailedCount > 0 ? 'failed' : syntaxUnsupportedCount > 0 ? 'warning' : 'passed',
      detail:
        syntaxFailedCount > 0
          ? `${syntaxFailedCount} file(s) failed syntax/indentation parsing.`
          : syntaxPassedCount > 0
          ? `${syntaxPassedCount} file(s) parsed cleanly without syntax or indentation errors.`
          : 'No local syntax parser matched these file extensions.',
    },
    {
      name: 'Imports & Unresolved Dependencies',
      status: finalGraph.unresolvedImports.length > 0 ? 'warning' : 'passed',
      detail:
        finalGraph.unresolvedImports.length > 0
          ? `${finalGraph.unresolvedImports.length} relative import(s) unresolved in uploaded workspace.`
          : 'All local imports resolved cleanly within workspace.',
    },
    {
      name: 'Undefined Variables & Function Call Contracts',
      status: undefinedIssues.length > 0 || argCountIssues.length > 0 ? 'failed' : 'passed',
      detail:
        undefinedIssues.length > 0 || argCountIssues.length > 0
          ? `Detected ${undefinedIssues.length} undefined symbol(s) and ${argCountIssues.length} wrong argument count call(s).`
          : candidateWorkspace.some((f) => f.language === 'python' || f.path.toLowerCase().endsWith('.py'))
          ? 'Python AST scope and call arity checks found no undefined symbols or argument count mismatches.'
          : 'No local AST scope/arity checker for these languages (verified by syntax parser and AI analysis only).',
    },
    {
      name: 'Duplicate Definitions & Return Consistency',
      status: duplicateIssues.length > 0 ? 'failed' : missingReturnIssues.length > 0 ? 'warning' : 'passed',
      detail:
        duplicateIssues.length > 0
          ? `${duplicateIssues.length} duplicate function/class definition(s) remain.`
          : missingReturnIssues.length > 0
          ? `${missingReturnIssues.length} function(s) may have implicit None return branch.`
          : 'No duplicate definitions or inconsistent returns detected.',
    },
  ];

  const codeIntegrityStatus: FixValidationReport['codeIntegrityStatus'] = {
    status: integrityChecks.some((c) => c.status === 'failed')
      ? 'failed'
      : integrityChecks.some((c) => c.status === 'warning')
      ? 'warnings'
      : 'passed',
    summary: integrityChecks.some((c) => c.status === 'failed')
      ? 'One or more code integrity checks failed on the corrected code.'
      : integrityChecks.some((c) => c.status === 'warning')
      ? 'Core code integrity passed with minor structural warnings.'
      : 'Syntax, imports, symbol definitions, call arity, and structure checks passed.',
    checks: integrityChecks,
  };

  // Security Validation Evaluation
  const allAuditWarnings = currentCorrected.flatMap((cf) =>
    (cf.validationWarnings ?? []).map((w) => `${cf.path}: ${w}`)
  );
  const remainingSecurityIssues = reanalyzedIssues.filter((i) => i.category === 'security');
  const confirmedSecurityFailures = remainingSecurityIssues.filter(
    (i) => normalizeConfidence(i.confidence) === 'confirmed'
  );
  const securityCriticalWarnings = allAuditWarnings.filter(
    (w) => w.includes('SECURITY WARNING:') || w.includes('SAFETY WARNING:')
  );

  const securityChecksSummary = [
    'Checked password storage for Argon2id/bcrypt (no plain SHA-256/MD5/static salts)',
    'Checked registration paths for duplicate username overwrite guards',
    'Checked Argon2 verification calls for exception handling (VerifyMismatchError / InvalidHash)',
    'Checked sensitive credential/hash exposure in logs and return values',
    'Checked temporary in-memory storage vs persistence claims',
    'Checked financial validation (negative/zero amounts & insufficient funds)',
    'Checked SQL/command/eval injection sinks and DB transaction rollback/cleanup',
  ];

  const combinedSecurityWarnings = Array.from(
    new Set([
      ...allAuditWarnings,
      ...remainingSecurityIssues.map(
        (i) => `${i.fileName}:${i.lineNumber ?? '?'} [${i.severity}/${i.confidence}] ${i.title}`
      ),
    ])
  );

  const securityValidationStatus: FixValidationReport['securityValidationStatus'] = {
    status:
      securityCriticalWarnings.length > 0 || confirmedSecurityFailures.length > 0
        ? 'failed'
        : combinedSecurityWarnings.length > 0
        ? 'warnings'
        : 'passed',
    summary:
      securityCriticalWarnings.length > 0 || confirmedSecurityFailures.length > 0
        ? 'Security validation detected unresolved security/safety issues in the corrected code.'
        : combinedSecurityWarnings.length > 0
        ? 'No critical security regressions detected; advisory warnings noted.'
        : 'All deterministic security and financial validation checks passed.',
    checks: securityChecksSummary,
    warnings: combinedSecurityWarnings,
  };

  const confidence = computeFixConfidence({
    correctedCount: currentCorrected.length,
    syntaxFailedCount,
    syntaxUnsupportedCount: correctedSyntaxUnsupportedCount,
    codeIntegrityStatus: codeIntegrityStatus.status,
    securityValidationStatus: securityValidationStatus.status,
    behaviorStatus: originalBehaviorPreservation.status,
    runtimeTests: runtimeTestsPerformed,
    issuesRemaining: cmp.remainingIssues,
    newIssuesIntroduced: cmp.newIssues,
    reanalysisEngine,
  });

  const fixValidation: FixValidationReport = {
    originalIssuesDetected: input.originalIssues,
    issuesResolved: cmp.fixedIssues,
    issuesRemaining: cmp.remainingIssues,
    newIssuesIntroduced: cmp.newIssues,
    codeIntegrityStatus,
    securityValidationStatus,
    runtimeTestsPerformed,
    staticAnalysisResults: {
      originalStaticCount: input.originalStaticCount,
      correctedStaticCount: finalLocalIssues.length,
      syntaxPassedCount,
      syntaxFailedCount,
      syntaxUnsupportedCount,
      checks: finalSyntaxChecks,
    },
    originalBehaviorPreservation,
    reanalysisAttempts,
    repairRetriesUsed,
    reanalysisEngine,
    finalFixConfidence: confidence.status,
    confidenceReason: confidence.reason,
  };

  return { correctedFiles: currentCorrected, fixValidation };
}
