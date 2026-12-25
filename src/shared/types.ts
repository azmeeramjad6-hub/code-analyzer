export type AnalysisMode = 'analyze' | 'debug' | 'fix' | 'optimize' | 'security';

export type IssueSeverity = 'critical' | 'high' | 'medium' | 'low' | 'informational';

export type LegacyIssueSeverity = 'major' | 'minor' | 'info';

export type IssueCategory =
  | 'syntax'
  | 'runtime'
  | 'logic'
  | 'type'
  | 'security'
  | 'performance'
  | 'memory'
  | 'async'
  | 'database'
  | 'api'
  | 'dependency'
  | 'architecture'
  | 'compatibility'
  | 'maintainability';

export type ConfidenceLevel = 'confirmed' | 'possible' | 'recommendation';

export type FixVerificationState =
  | 'ai-suggested'
  | 'syntax-checked'
  | 'test-executed'
  | 'verified';

export interface ProjectFile {
  id: string;
  name: string;
  path: string;
  language: string;
  content: string;
  sizeBytes: number;
  originalContent?: string;
}

export interface ErrorScreenshot {
  name: string;
  mimeType: string;
  base64Data: string;
}

export interface CodeIssue {
  id: string;
  title: string;
  category: IssueCategory;
  severity: IssueSeverity;
  confidence: ConfidenceLevel;
  source?: 'ai' | 'static-rule';
  fileName: string;
  lineNumber: number | null;
  endLineNumber: number | null;
  problematicCode: string;
  rootCause: string;
  explanation: string;
  recommendedSolution: string;
  correctedCode: string;
  downstreamImpact?: string;
  failureSequence?: string;
  verificationState?: FixVerificationState;
  applied?: boolean;
}

export type FixConfidenceStatus =
  | 'VERIFIED'
  | 'PARTIALLY VERIFIED'
  | 'UNVERIFIED'
  | 'FAILED';

export interface CorrectedFileOutput {
  path: string;
  content: string;
  summary: string;
  changesExplained?: string[];
  baseHash?: string;
  applied?: boolean;
  syntaxStatus?: 'passed' | 'failed' | 'unsupported';
  syntaxMessage?: string;
  validationWarnings?: string[];
}

export interface RuntimeTestOutcome {
  filePath: string;
  name: string;
  status: 'passed' | 'failed' | 'skipped' | 'unavailable';
  details: string;
  durationMs?: number;
}

export interface BehaviorPreservationReport {
  status: 'preserved' | 'modified-safely' | 'behavior-changed' | 'incomplete';
  summary: string;
  preservedFunctions: string[];
  missingFunctions: string[];
  signatureChanges: Array<{
    filePath: string;
    name: string;
    original: string;
    corrected: string;
  }>;
  dependencyChanges: Array<{
    filePath: string;
    removed: string[];
    added: string[];
  }>;
  notes: string[];
}

export interface FixValidationReport {
  originalIssuesDetected: CodeIssue[];
  issuesResolved: CodeIssue[];
  issuesRemaining: CodeIssue[];
  newIssuesIntroduced: CodeIssue[];
  codeIntegrityStatus: {
    status: 'passed' | 'warnings' | 'failed';
    summary: string;
    checks: Array<{ name: string; status: 'passed' | 'warning' | 'failed'; detail: string }>;
  };
  securityValidationStatus: {
    status: 'passed' | 'warnings' | 'failed';
    summary: string;
    checks: string[];
    warnings: string[];
  };
  runtimeTestsPerformed: {
    executed: boolean;
    environment: string;
    summary: string;
    tests: RuntimeTestOutcome[];
  };
  staticAnalysisResults: {
    originalStaticCount: number;
    correctedStaticCount: number;
    syntaxPassedCount: number;
    syntaxFailedCount: number;
    syntaxUnsupportedCount: number;
    checks: StaticCheckResult[];
  };
  originalBehaviorPreservation: BehaviorPreservationReport;
  reanalysisAttempts: number;
  repairRetriesUsed: number;
  reanalysisEngine: 'ai+static' | 'static-only';
  finalFixConfidence: FixConfidenceStatus;
  confidenceReason: string;
}

export interface StaticCheckResult {
  filePath: string;
  language: string;
  status: 'passed' | 'failed' | 'unsupported';
  message: string;
  line?: number;
  column?: number;
}

export interface ImportEdge {
  fromFile: string;
  specifier: string;
  resolvedFile: string | null;
  kind: 'relative' | 'package' | 'include' | 'sql-table';
  line: number;
}

export interface ProjectGraph {
  edges: ImportEdge[];
  unresolvedImports: ImportEdge[];
  circularDependencies: string[][];
  externalPackages: string[];
  sqlTablesReferenced: string[];
}

export interface TestingStatus {
  executed: boolean;
  environment: string;
  summary: string;
  verifiedItems: string[];
  unverifiedItems: string[];
  suggestedTestCases: string[];
  staticChecks: StaticCheckResult[];
}

export interface ArchitectureNote {
  area: string;
  observation: string;
  recommendation: string;
}

export interface AnalysisComparison {
  baselineTimestamp: string;
  baselineIssueCount: number;
  currentIssueCount: number;
  fixedIssues: CodeIssue[];
  remainingIssues: CodeIssue[];
  newIssues: CodeIssue[];
  verifiedSyntaxFiles: string[];
}

export interface AnalysisChunkProgress {
  totalChunks: number;
  completedChunks: number;
  failedChunkIndex: number | null;
  lastError?: string;
}

export interface OnePassAuditSummary {
  overallSecurityAssessment: string;
  productionReadiness: 'ready' | 'conditional' | 'not-ready';
  productionReadinessReason: string;
  categoriesCompleted: string[];
  categoriesUnavailable: string[];
  filesInspectedCount: number;
  filesSkipped: Array<{ path: string; reason: string }>;
  duplicatesRemoved: number;
  falsePositiveAssessment: string;
  fixReadinessNote: string;
}

export interface AnalysisResult {
  id: string;
  timestamp: string;
  mode: AnalysisMode;
  sourceType?: 'ai' | 'local-static';
  providerLabel?: string;
  modelUsed?: string;
  projectLabel: string;
  summary: string;
  languagesDetected: string[];
  filesInspected: string[];
  missingContextQuestions: string[];
  issues: CodeIssue[];
  correctedFiles: CorrectedFileOutput[];
  securityHighlights: string[];
  performanceHighlights: string[];
  architectureNotes: ArchitectureNote[];
  testingStatus: TestingStatus;
  projectGraph?: ProjectGraph;
  redactedSecretsCount: number;
  healthScore: number | null;
  healthBasis: string;
  comparison?: AnalysisComparison;
  fixValidation?: FixValidationReport;
  unifiedAudit?: OnePassAuditSummary;
  chunkProgress?: AnalysisChunkProgress;
}

export interface DiffLine {
  type: 'context' | 'add' | 'remove';
  content: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface DiffSummary {
  lines: DiffLine[];
  additions: number;
  deletions: number;
  hasChanges: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
}

export interface HistoryEntry {
  id: string;
  timestamp: string;
  mode: AnalysisMode;
  projectLabel: string;
  languages?: string[];
  appliedFixesCount?: number;
  verificationStatus?: FixVerificationState;
  files: ProjectFile[];
  errorLog: string;
  result: AnalysisResult;
}

export interface RedactionReport {
  redactedText: string;
  count: number;
  findings: Array<{ label: string; line: number }>;
}

export interface ReportMetrics {
  totalIssues: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  informational: number;
  confirmed: number;
  possible: number;
  recommendations: number;
  securityCount: number;
  performanceCount: number;
  filesWithIssues: number;
  healthScore: number | null;
  healthLabel: string;
  byCategory: Array<{ category: string; count: number }>;
}

export interface AppSettings {
  editorFontSize: number;
  tabSize: 2 | 4;
  wordWrap: boolean;
  showMinimapHint: boolean;
  autoStaticOnEdit: boolean;
  redactSecrets: boolean;
  preferredModel: string;
  accentIntensity: 'subtle' | 'standard' | 'sharp';
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  editorFontSize: 14,
  tabSize: 4,
  wordWrap: false,
  showMinimapHint: true,
  autoStaticOnEdit: false,
  redactSecrets: true,
  preferredModel: '',
  accentIntensity: 'standard',
};

export function normalizeSeverity(raw: string | undefined): IssueSeverity {
  const s = (raw ?? '').toLowerCase().trim();
  if (s === 'critical') return 'critical';
  if (s === 'high' || s === 'major') return 'high';
  if (s === 'medium') return 'medium';
  if (s === 'low' || s === 'minor') return 'low';
  if (s === 'informational' || s === 'info') return 'informational';
  return 'medium';
}

export function normalizeConfidence(raw: string | undefined): ConfidenceLevel {
  const c = (raw ?? '').toLowerCase().trim();
  if (c === 'confirmed') return 'confirmed';
  if (c === 'recommendation' || c === 'suggestion' || c === 'advisory') return 'recommendation';
  return 'possible';
}
