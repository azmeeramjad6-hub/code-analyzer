import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Bug,
  Check,
  CheckCircle2,
  Copy,
  Gauge,
  Loader2,
  Play,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { Header } from './components/Header';
import { Sidebar, type NavSection } from './components/Sidebar';
import { CodeEditor } from './components/CodeEditor';
import { IssueList } from './components/IssueList';
import { DiffViewer } from './components/DiffViewer';
import { ReportView } from './components/ReportView';
import { CodeAskBar } from './components/CodeAskBar';
import { HistoryView } from './components/HistoryView';
import { SettingsView, type RuntimeHealthInfo } from './components/SettingsView';
import { buildProjectChunks } from './shared/chunker';
import { compareAnalysisResults } from './shared/compareUtils';
import {
  applySnippetFixAtLine,
  hasFileChangedSinceAnalysis,
  mergeUniqueIssues,
} from './shared/issueValidator';
import { detectLanguage } from './shared/languageDetect';
import { analyzeProjectGraph } from './shared/projectGraph';
import { computeHealthScore, formatReportMarkdown } from './shared/reportUtils';
import { SAMPLE_PROJECTS } from './shared/samples';
import {
  DEFAULT_APP_SETTINGS,
  type AnalysisMode,
  type AnalysisResult,
  type AppSettings,
  type CodeIssue,
  type CorrectedFileOutput,
  type HistoryEntry,
  type ProjectFile,
} from './shared/types';
import {
  MAX_FILE_COUNT,
  MAX_SINGLE_FILE_BYTES,
  MAX_TOTAL_BYTES,
  MAX_ZIP_BYTES,
  isBinaryFileName,
  isLikelyBinaryContent,
  sanitizeProjectPath,
} from './shared/validation';
import { authFetch } from './utils/authClient';
import { highlightCodeToNodes } from './utils/highlight';
import {
  copyTextSafe,
  downloadRepairedZip,
  fileToBase64,
  readFileAsText,
} from './utils/exportUtils';

const HISTORY_KEY = 'code_analyzer_history_v2';
const SETTINGS_KEY = 'code_analyzer_settings_v2';
const MAX_HISTORY = 40;
const MAX_UNDO_STEPS = 25;

type ResultTab = 'findings' | 'diff' | 'report';

function loadHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_APP_SETTINGS;
    return { ...DEFAULT_APP_SETTINGS, ...(JSON.parse(raw) as Partial<AppSettings>) };
  } catch {
    return DEFAULT_APP_SETTINGS;
  }
}

function cloneFiles(list: ProjectFile[]): ProjectFile[] {
  return list.map((f) => ({ ...f }));
}

function makeUniqueFile(path: string, content: string): ProjectFile {
  const safePath = sanitizeProjectPath(path) ?? path.split('/').pop() ?? 'untitled.py';
  const name = safePath.split('/').pop() ?? safePath;
  return {
    id: crypto.randomUUID(),
    name,
    path: safePath,
    language: detectLanguage(safePath, content),
    content,
    originalContent: content,
    sizeBytes: new Blob([content]).size,
  };
}

function CodeAnalyzerDashboard() {
  const [navSection, setNavSection] = useState<NavSection>('home');
  const [resultTab, setResultTab] = useState<ResultTab>('findings');

  const [initialFile] = useState<ProjectFile>(() => makeUniqueFile('main.py', ''));
  const [files, setFiles] = useState<ProjectFile[]>(() => [initialFile]);
  const [activeFileId, setActiveFileId] = useState<string | null>(initialFile.id);
  const [errorLog, setErrorLog] = useState<string>('');
  const [highlightedLine, setHighlightedLine] = useState<number | null>(null);

  const [settings, setSettings] = useState<AppSettings>(loadSettings);
  const [history, setHistory] = useState<HistoryEntry[]>(loadHistory);
  const [runtimeHealth, setRuntimeHealth] = useState<RuntimeHealthInfo | null>(null);

  const [analysisResult, setAnalysisResult] = useState<AnalysisResult | null>(null);
  const [baselineResult, setBaselineResult] = useState<AnalysisResult | null>(null);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [activeAction, setActiveAction] = useState<AnalysisMode | 'static' | null>(null);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [pendingResume, setPendingResume] = useState<{
    mode: AnalysisMode;
    nextChunkIndex: number;
    chunks: ReturnType<typeof buildProjectChunks>;
    accumulated: AnalysisResult;
    compareBaseline: AnalysisResult | null;
  } | null>(null);

  const [undoStack, setUndoStack] = useState<ProjectFile[][]>([]);
  const [redoStack, setRedoStack] = useState<ProjectFile[][]>([]);

  const [notice, setNotice] = useState<{ kind: 'error' | 'info' | 'success'; text: string } | null>(null);
  const [copiedSuggested, setCopiedSuggested] = useState(false);
  const [copiedResult, setCopiedResult] = useState(false);
  const [pendingOverwriteFiles, setPendingOverwriteFiles] = useState<string[] | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [splitPercent, setSplitPercent] = useState(50);

  const splitContainerRef = useRef<HTMLDivElement>(null);
  const draggingSplitRef = useRef(false);
  const inFlightRequestIdRef = useRef(0);

  const showNotice = useCallback((kind: 'error' | 'info' | 'success', text: string) => {
    setNotice({ kind, text });
  }, []);

  const refreshHealth = useCallback(() => {
    authFetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && typeof data.aiConfigured === 'boolean') {
          setRuntimeHealth(data as RuntimeHealthInfo);
        }
      })
      .catch(() => {
        setRuntimeHealth(null);
      });
  }, []);

  useEffect(() => {
    refreshHealth();
  }, [refreshHealth]);

  useEffect(() => {
    document.documentElement.dataset.accent = settings.accentIntensity;
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // Ignore storage errors
    }
  }, [settings]);

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, MAX_HISTORY)));
    } catch {
      // Ignore storage errors
    }
  }, [history]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingSplitRef.current || !splitContainerRef.current) return;
      const rect = splitContainerRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitPercent(Math.min(72, Math.max(30, pct)));
    };
    const onUp = () => {
      draggingSplitRef.current = false;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const activeFile = useMemo(
    () => files.find((f) => f.id === activeFileId) ?? files[0] ?? null,
    [files, activeFileId]
  );

  const issueLines = useMemo(() => {
    const lines = new Set<number>();
    if (!analysisResult || !activeFile) return lines;
    for (const issue of analysisResult.issues) {
      if (issue.fileName === activeFile.path || issue.fileName === activeFile.name) {
        if (issue.lineNumber && issue.lineNumber > 0) {
          const end = issue.endLineNumber && issue.endLineNumber >= issue.lineNumber ? issue.endLineNumber : issue.lineNumber;
          for (let ln = issue.lineNumber; ln <= Math.min(end, issue.lineNumber + 8); ln += 1) {
            lines.add(ln);
          }
        }
      }
    }
    return lines;
  }, [analysisResult, activeFile]);

  const primarySuggestedFix = useMemo(() => {
    if (!analysisResult) return null;
    if (analysisResult.correctedFiles.length > 0) {
      const cf =
        analysisResult.correctedFiles.find((f) => f.path === activeFile?.path) ??
        analysisResult.correctedFiles[0];
      return { path: cf.path, code: cf.content, isFullFile: true };
    }
    const issueWithFix = analysisResult.issues.find((i) => i.correctedCode.trim().length > 0);
    if (issueWithFix) {
      return {
        path: issueWithFix.fileName,
        code: issueWithFix.correctedCode,
        isFullFile: false,
      };
    }
    return null;
  }, [analysisResult, activeFile?.path]);

  const pushUndoSnapshot = useCallback((snapshot: ProjectFile[]) => {
    setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), cloneFiles(snapshot)]);
    setRedoStack([]);
  }, []);

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const last = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((r) => [...r.slice(-(MAX_UNDO_STEPS - 1)), cloneFiles(files)]);
    setFiles(last);
    // Clear applied markers so restored files can safely re-apply fixes.
    setAnalysisResult((prev) =>
      prev
        ? {
            ...prev,
            issues: prev.issues.map((i) => (i.applied ? { ...i, applied: false } : i)),
            correctedFiles: prev.correctedFiles.map((c) => (c.applied ? { ...c, applied: false } : c)),
          }
        : prev
    );
    showNotice('info', 'Restored previous code snapshot.');
  }, [undoStack, files, showNotice]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((u) => [...u.slice(-(MAX_UNDO_STEPS - 1)), cloneFiles(files)]);
    setFiles(next);
    showNotice('info', 'Re-applied undone code change.');
  }, [redoStack, files, showNotice]);

  const handleUpdateContent = (content: string) => {
    if (!activeFile) return;
    setFiles((prev) =>
      prev.map((f) =>
        f.id === activeFile.id
          ? {
              ...f,
              content,
              sizeBytes: new Blob([content]).size,
              language: f.language === 'plaintext' ? detectLanguage(f.path, content) : f.language,
            }
          : f
      )
    );
  };

  const handleUpdateLanguage = (language: string) => {
    if (!activeFile) return;
    setFiles((prev) => prev.map((f) => (f.id === activeFile.id ? { ...f, language } : f)));
  };

  const handleRevertFile = () => {
    if (!activeFile || activeFile.originalContent === undefined) return;
    pushUndoSnapshot(files);
    setFiles((prev) =>
      prev.map((f) => (f.id === activeFile.id ? { ...f, content: f.originalContent ?? f.content } : f))
    );
    showNotice('info', `Reverted ${activeFile.name} to original uploaded content.`);
  };

  const handleNewFile = () => {
    const idx = files.length + 1;
    const f = makeUniqueFile(`snippet_${idx}.py`, '');
    setFiles((prev) => [...prev, f]);
    setActiveFileId(f.id);
    setHighlightedLine(null);
  };

  const handleCloseFile = (id: string) => {
    if (files.length <= 1) return;
    const remaining = files.filter((f) => f.id !== id);
    setFiles(remaining);
    if (activeFileId === id) {
      setActiveFileId(remaining[0]?.id ?? null);
    }
  };

  const saveToHistory = useCallback(
    (result: AnalysisResult, currentFiles: ProjectFile[], appliedFixesCount = 0) => {
      const entry: HistoryEntry = {
        id: result.id,
        timestamp: result.timestamp,
        mode: result.mode,
        projectLabel: result.projectLabel,
        languages: result.languagesDetected,
        appliedFixesCount,
        verificationStatus:
          result.fixValidation?.finalFixConfidence === 'VERIFIED'
            ? 'verified'
            : result.testingStatus.verifiedItems.length > 0
            ? 'syntax-checked'
            : 'ai-suggested',
        files: cloneFiles(currentFiles),
        errorLog,
        result,
      };
      setHistory((prev) => [entry, ...prev.filter((e) => e.id !== entry.id)].slice(0, MAX_HISTORY));
    },
    [errorLog]
  );

  const runStaticScan = useCallback(
    async (targetFiles?: ProjectFile[]) => {
      const list = targetFiles ?? files;
      if (list.length === 0 || list.every((f) => f.content.trim().length === 0)) {
        showNotice('error', 'Paste or upload code before running a scan.');
        return;
      }
      const requestId = inFlightRequestIdRef.current + 1;
      inFlightRequestIdRef.current = requestId;
      setIsAnalyzing(true);
      setActiveAction('static');
      setProgressText('Running local static syntax & rule checks...');
      setNotice(null);
      try {
        const resp = await authFetch('/api/static-scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'analyze', files: list, errorLog }),
        });
        const data = await resp.json();
        if (inFlightRequestIdRef.current !== requestId) return;
        if (!resp.ok) {
          showNotice('error', data.error || 'Static scan failed.');
          return;
        }
        const res = data.result as AnalysisResult;
        setAnalysisResult(res);
        setResultTab('findings');
        saveToHistory(res, list);
        showNotice('success', `Static scan complete: ${res.issues.length} issue(s) found.`);
      } catch (err) {
        if (inFlightRequestIdRef.current === requestId) {
          showNotice('error', err instanceof Error ? err.message : 'Network error during static scan.');
        }
      } finally {
        if (inFlightRequestIdRef.current === requestId) {
          setIsAnalyzing(false);
          setActiveAction(null);
          setProgressText(null);
        }
      }
    },
    [errorLog, files, saveToHistory, showNotice]
  );

  const handleUploadFiles = async (fileList: FileList) => {
    const incoming: ProjectFile[] = [];
    const skipped: string[] = [];
    let totalBytes = files.reduce((acc, f) => acc + f.sizeBytes, 0);

    for (const rawFile of Array.from(fileList)) {
      if (files.length + incoming.length >= MAX_FILE_COUNT) {
        skipped.push(`${rawFile.name} (file limit reached)`);
        continue;
      }
      // Support folder uploads using webkitRelativePath
      const relPath =
        (rawFile as File & { webkitRelativePath?: string }).webkitRelativePath || rawFile.name;
      const safePath = sanitizeProjectPath(relPath);
      if (!safePath || isBinaryFileName(safePath)) {
        skipped.push(`${rawFile.name} (ignored/binary)`);
        continue;
      }
      if (rawFile.size > MAX_SINGLE_FILE_BYTES) {
        skipped.push(`${safePath} (>600 KB)`);
        continue;
      }
      if (totalBytes + rawFile.size > MAX_TOTAL_BYTES) {
        skipped.push(`${safePath} (project size limit)`);
        continue;
      }
      const text = await readFileAsText(rawFile);
      if (isLikelyBinaryContent(text)) {
        skipped.push(`${safePath} (binary)`);
        continue;
      }
      totalBytes += rawFile.size;
      incoming.push(makeUniqueFile(safePath, text));
    }

    if (incoming.length === 0) {
      showNotice('error', skipped.length > 0 ? `No readable source files added: ${skipped.slice(0, 3).join(', ')}` : 'No files selected.');
      return;
    }

    pushUndoSnapshot(files);
    const mergedMap = new Map<string, ProjectFile>();
    const hasOnlyEmptyPlaceholder =
      files.length === 1 && files[0].content.trim().length === 0 && files[0].path === 'main.py';
    if (!hasOnlyEmptyPlaceholder) {
      for (const f of files) mergedMap.set(f.path, f);
    }
    for (const f of incoming) mergedMap.set(f.path, f);
    const merged = Array.from(mergedMap.values());
    setFiles(merged);
    setActiveFileId(incoming[0].id);
    setHighlightedLine(null);
    setAnalysisResult(null);
    setPendingResume(null);
    showNotice(
      'success',
      `Added ${incoming.length} file(s)${skipped.length > 0 ? ` (${skipped.length} skipped)` : ''} — ${merged.length} total in workspace.`
    );
    if (settings.autoStaticOnEdit) {
      void runStaticScan(merged);
    }
  };

  const handleUploadZip = async (zipFile: File) => {
    if (zipFile.size > MAX_ZIP_BYTES) {
      showNotice('error', 'ZIP archive exceeds the 15 MB limit.');
      return;
    }
    setIsAnalyzing(true);
    setProgressText(`Unpacking ${zipFile.name}...`);
    try {
      const base64Data = await fileToBase64(zipFile);
      const resp = await authFetch('/api/upload-zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: zipFile.name, base64Data }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        showNotice('error', data.error || 'Could not unpack ZIP archive.');
        return;
      }
      const extracted = (data.files as ProjectFile[]).map((f) => ({ ...f, originalContent: f.content }));
      pushUndoSnapshot(files);
      setFiles(extracted);
      setActiveFileId(extracted[0]?.id ?? null);
      setAnalysisResult(null);
      setPendingResume(null);
      showNotice('success', `Extracted ${extracted.length} file(s) from ${zipFile.name}.`);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'ZIP upload failed.');
    } finally {
      setIsAnalyzing(false);
      setProgressText(null);
    }
  };

  const handleLoadSample = (sampleId: string) => {
    const sample = SAMPLE_PROJECTS.find((s) => s.id === sampleId);
    if (!sample) return;
    pushUndoSnapshot(files);
    const cloned = sample.files.map((f) => ({ ...f, originalContent: f.content }));
    setFiles(cloned);
    setActiveFileId(cloned[0]?.id ?? null);
    setErrorLog(sample.errorLog);
    setHighlightedLine(null);
    setAnalysisResult(null);
    setBaselineResult(null);
    setPendingResume(null);
    showNotice('info', `Loaded sample: ${sample.label}`);
  };

  const mergeChunkResults = (acc: AnalysisResult, next: AnalysisResult): AnalysisResult => {
    const correctedMap = new Map<string, CorrectedFileOutput>();
    for (const c of acc.correctedFiles) correctedMap.set(c.path, c);
    for (const c of next.correctedFiles) correctedMap.set(c.path, c);

    const issues = mergeUniqueIssues(acc.issues, next.issues);
    const confidenceRank: Record<string, number> = {
      FAILED: 0,
      UNVERIFIED: 1,
      'PARTIALLY VERIFIED': 2,
      VERIFIED: 3,
    };
    const statusRank: Record<string, number> = { failed: 0, warnings: 1, passed: 2 };
    const mergedFixValidation: AnalysisResult['fixValidation'] =
      acc.fixValidation && next.fixValidation
        ? {
            originalIssuesDetected: mergeUniqueIssues(
              acc.fixValidation.originalIssuesDetected,
              next.fixValidation.originalIssuesDetected
            ),
            issuesResolved: mergeUniqueIssues(acc.fixValidation.issuesResolved, next.fixValidation.issuesResolved),
            issuesRemaining: mergeUniqueIssues(acc.fixValidation.issuesRemaining, next.fixValidation.issuesRemaining),
            newIssuesIntroduced: mergeUniqueIssues(
              acc.fixValidation.newIssuesIntroduced,
              next.fixValidation.newIssuesIntroduced
            ),
            codeIntegrityStatus:
              statusRank[next.fixValidation.codeIntegrityStatus.status] <
              statusRank[acc.fixValidation.codeIntegrityStatus.status]
                ? next.fixValidation.codeIntegrityStatus
                : acc.fixValidation.codeIntegrityStatus,
            securityValidationStatus:
              statusRank[next.fixValidation.securityValidationStatus.status] <
              statusRank[acc.fixValidation.securityValidationStatus.status]
                ? next.fixValidation.securityValidationStatus
                : acc.fixValidation.securityValidationStatus,
            runtimeTestsPerformed: {
              executed: acc.fixValidation.runtimeTestsPerformed.executed || next.fixValidation.runtimeTestsPerformed.executed,
              environment: next.fixValidation.runtimeTestsPerformed.environment,
              summary: `${acc.fixValidation.runtimeTestsPerformed.summary} ${next.fixValidation.runtimeTestsPerformed.summary}`.trim(),
              tests: [
                ...acc.fixValidation.runtimeTestsPerformed.tests,
                ...next.fixValidation.runtimeTestsPerformed.tests,
              ],
            },
            staticAnalysisResults: {
              originalStaticCount:
                acc.fixValidation.staticAnalysisResults.originalStaticCount +
                next.fixValidation.staticAnalysisResults.originalStaticCount,
              correctedStaticCount:
                acc.fixValidation.staticAnalysisResults.correctedStaticCount +
                next.fixValidation.staticAnalysisResults.correctedStaticCount,
              syntaxPassedCount:
                acc.fixValidation.staticAnalysisResults.syntaxPassedCount +
                next.fixValidation.staticAnalysisResults.syntaxPassedCount,
              syntaxFailedCount:
                acc.fixValidation.staticAnalysisResults.syntaxFailedCount +
                next.fixValidation.staticAnalysisResults.syntaxFailedCount,
              syntaxUnsupportedCount:
                acc.fixValidation.staticAnalysisResults.syntaxUnsupportedCount +
                next.fixValidation.staticAnalysisResults.syntaxUnsupportedCount,
              checks: [
                ...acc.fixValidation.staticAnalysisResults.checks,
                ...next.fixValidation.staticAnalysisResults.checks,
              ],
            },
            originalBehaviorPreservation: (() => {
              const behaviorRank: Record<
                'incomplete' | 'behavior-changed' | 'modified-safely' | 'preserved',
                number
              > = {
                incomplete: 0,
                'behavior-changed': 1,
                'modified-safely': 2,
                preserved: 3,
              };
              return behaviorRank[next.fixValidation.originalBehaviorPreservation.status] <
                behaviorRank[acc.fixValidation.originalBehaviorPreservation.status]
                ? next.fixValidation.originalBehaviorPreservation
                : acc.fixValidation.originalBehaviorPreservation;
            })(),
            reanalysisAttempts: Math.max(acc.fixValidation.reanalysisAttempts, next.fixValidation.reanalysisAttempts),
            repairRetriesUsed: acc.fixValidation.repairRetriesUsed + next.fixValidation.repairRetriesUsed,
            reanalysisEngine:
              acc.fixValidation.reanalysisEngine === 'static-only' ||
              next.fixValidation.reanalysisEngine === 'static-only'
                ? 'static-only'
                : 'ai+static',
            finalFixConfidence:
              confidenceRank[next.fixValidation.finalFixConfidence] <
              confidenceRank[acc.fixValidation.finalFixConfidence]
                ? next.fixValidation.finalFixConfidence
                : acc.fixValidation.finalFixConfidence,
            confidenceReason: `${acc.fixValidation.confidenceReason} | ${next.fixValidation.confidenceReason}`,
          }
        : next.fixValidation ?? acc.fixValidation;

    return {
      ...acc,
      timestamp: next.timestamp,
      summary: next.summary && acc.filesInspected.length === 0 ? next.summary : `${acc.summary}\n\n${next.summary}`.trim(),
      languagesDetected: Array.from(new Set([...acc.languagesDetected, ...next.languagesDetected])),
      filesInspected: Array.from(new Set([...acc.filesInspected, ...next.filesInspected])),
      missingContextQuestions: Array.from(new Set([...acc.missingContextQuestions, ...next.missingContextQuestions])),
      issues,
      correctedFiles: Array.from(correctedMap.values()),
      fixValidation: mergedFixValidation,
      securityHighlights: Array.from(new Set([...acc.securityHighlights, ...next.securityHighlights])),
      performanceHighlights: Array.from(new Set([...acc.performanceHighlights, ...next.performanceHighlights])),
      architectureNotes: [...acc.architectureNotes, ...next.architectureNotes],
      testingStatus: {
        ...next.testingStatus,
        verifiedItems: Array.from(new Set([...acc.testingStatus.verifiedItems, ...next.testingStatus.verifiedItems])),
        unverifiedItems: Array.from(new Set([...acc.testingStatus.unverifiedItems, ...next.testingStatus.unverifiedItems])),
        suggestedTestCases: Array.from(new Set([...acc.testingStatus.suggestedTestCases, ...next.testingStatus.suggestedTestCases])),
        staticChecks: [...acc.testingStatus.staticChecks, ...next.testingStatus.staticChecks],
      },
      redactedSecretsCount: acc.redactedSecretsCount + next.redactedSecretsCount,
      healthScore: computeHealthScore(issues),
    };
  };

  const runAiWorkflow = async (
    mode: AnalysisMode,
    options?: { customFocus?: string; isRunAgain?: boolean; resume?: typeof pendingResume }
  ) => {
    if (isAnalyzing) return;
    if (files.length === 0 || files.every((f) => f.content.trim().length === 0)) {
      showNotice('error', 'Paste or upload code before running analysis.');
      return;
    }

    const requestId = inFlightRequestIdRef.current + 1;
    inFlightRequestIdRef.current = requestId;

    setNavSection('home');
    setIsAnalyzing(true);
    setActiveAction(mode);
    setNotice(null);
    setPendingOverwriteFiles(null);

    const compareBaseline = options?.resume
      ? options.resume.compareBaseline
      : options?.isRunAgain && analysisResult
      ? analysisResult
      : baselineResult;

    if (options?.isRunAgain && analysisResult) {
      setBaselineResult(analysisResult);
    }

    const snapshotFiles = cloneFiles(files);
    const graph = analyzeProjectGraph(snapshotFiles);
    const chunks = options?.resume?.chunks ?? buildProjectChunks(snapshotFiles, graph);
    const startIndex = options?.resume?.nextChunkIndex ?? 0;
    let accumulated: AnalysisResult | null = options?.resume?.accumulated ?? null;

    try {
      for (let i = startIndex; i < chunks.length; i += 1) {
        if (inFlightRequestIdRef.current !== requestId) return;
        const chunk = chunks[i];
        setProgressText(
          chunks.length > 1
            ? `Analyzing chunk ${i + 1} of ${chunks.length} (${chunk.files.length} files)...`
            : mode === 'debug'
            ? 'Tracing root causes and failure sequences...'
            : mode === 'fix'
            ? 'Generating fixes, re-analyzing, and validating...'
            : mode === 'security'
            ? 'Auditing security vulnerabilities...'
            : mode === 'optimize'
            ? 'Analyzing optimization opportunities...'
            : 'Analyzing code with DeepSeek / Groq...'
        );

        const resp = await authFetch('/api/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode,
            files: chunk.files,
            errorLog,
            customPrompt: options?.customFocus ?? '',
            redactBeforeSend: settings.redactSecrets,
            modelOverride: settings.preferredModel || undefined,
            chunkContext: chunks.length > 1 ? chunk.contextSummary : undefined,
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (inFlightRequestIdRef.current !== requestId) return;

        if (!resp.ok) {
          if (accumulated) {
            accumulated.chunkProgress = {
              totalChunks: chunks.length,
              completedChunks: i,
              failedChunkIndex: i,
              lastError: data.error || 'Chunk request failed.',
            };
            setAnalysisResult({ ...accumulated });
            setPendingResume({
              mode,
              nextChunkIndex: i,
              chunks,
              accumulated,
              compareBaseline,
            });
            showNotice('error', `Paused at chunk ${i + 1}/${chunks.length}: ${data.error || 'Request failed'}. Click Continue Analysis to resume.`);
          } else if (data.fallbackStaticResult) {
            setAnalysisResult(data.fallbackStaticResult as AnalysisResult);
            setResultTab('findings');
            showNotice('error', `${data.error || 'AI provider unavailable.'} Showing local static scan findings only.`);
          } else {
            showNotice('error', data.error || 'Analysis failed.');
          }
          return;
        }

        const chunkResult = data.result as AnalysisResult;
        accumulated = accumulated ? mergeChunkResults(accumulated, chunkResult) : chunkResult;
        accumulated.projectGraph = graph;
        accumulated.projectLabel =
          snapshotFiles.length === 1
            ? snapshotFiles[0].path
            : `${snapshotFiles[0].path.split('/')[0] || 'Project'} (${snapshotFiles.length} files)`;
        accumulated.chunkProgress =
          chunks.length > 1
            ? {
                totalChunks: chunks.length,
                completedChunks: i + 1,
                failedChunkIndex: null,
              }
            : undefined;
      }

      if (inFlightRequestIdRef.current !== requestId) return;

      if (accumulated) {
        if (options?.isRunAgain && compareBaseline) {
          accumulated.comparison = compareAnalysisResults(compareBaseline, accumulated);
        }
        setPendingResume(null);
        setAnalysisResult(accumulated);
        setResultTab(
          options?.isRunAgain && accumulated.comparison
            ? 'report'
            : mode === 'fix' && accumulated.correctedFiles.length > 0
            ? 'diff'
            : 'findings'
        );
        saveToHistory(accumulated, snapshotFiles);
        showNotice(
          'success',
          options?.isRunAgain && accumulated.comparison
            ? `Re-analysis complete: ${accumulated.comparison.fixedIssues.length} fixed, ${accumulated.comparison.remainingIssues.length} remaining, ${accumulated.comparison.newIssues.length} new.`
            : `${mode === 'fix' ? 'Auto Fix' : mode === 'debug' ? 'Debug' : 'One-pass analysis'} complete: ${accumulated.issues.length} finding(s)${accumulated.correctedFiles.length > 0 ? `, ${accumulated.correctedFiles.length} fix file(s) ready to apply` : ''}.`
        );
      }
    } catch (err) {
      if (inFlightRequestIdRef.current === requestId) {
        showNotice('error', err instanceof Error ? err.message : 'Network error during analysis.');
      }
    } finally {
      if (inFlightRequestIdRef.current === requestId) {
        setIsAnalyzing(false);
        setActiveAction(null);
        setProgressText(null);
      }
    }
  };

  const findWorkspaceFileForFixPath = (targetPath: string): ProjectFile | undefined => {
    const cleaned = targetPath.replace(/^\.\//, '');
    return (
      files.find((f) => f.path === targetPath || f.path === cleaned) ??
      files.find((f) => f.name === cleaned || f.path.endsWith(`/${cleaned}`))
    );
  };

  const handleApplyCorrectedFile = (path: string, content: string, force = false) => {
    const currentFile = findWorkspaceFileForFixPath(path);
    if (!currentFile) {
      showNotice('error', `File ${path} is not open in the workspace.`);
      return;
    }
    const meta = analysisResult?.correctedFiles.find((c) => c.path === path);
    if (!force && meta?.applied && currentFile.content === content) {
      showNotice('info', `Fix for ${currentFile.path} is already applied. Click Run Again to re-check.`);
      return;
    }
    if (!force && hasFileChangedSinceAnalysis(currentFile.content, meta?.baseHash)) {
      setPendingOverwriteFiles([currentFile.path]);
      setResultTab('diff');
      showNotice('info', `${currentFile.path} was modified after analysis ran. Review the diff and confirm Overwrite Anyway to apply.`);
      return;
    }

    pushUndoSnapshot(files);
    const nextFiles = files.map((f) =>
      f.id === currentFile.id ? { ...f, content, sizeBytes: new Blob([content]).size } : f
    );
    setFiles(nextFiles);
    setPendingOverwriteFiles(null);
    if (analysisResult) {
      const updated: AnalysisResult = {
        ...analysisResult,
        issues: analysisResult.issues.map((i) =>
          i.fileName === currentFile.path || i.fileName === currentFile.name || i.fileName === path
            ? { ...i, applied: true }
            : i
        ),
        correctedFiles: analysisResult.correctedFiles.map((c) =>
          c.path === path ? { ...c, baseHash: undefined, applied: true } : c
        ),
      };
      setAnalysisResult(updated);
      saveToHistory(updated, nextFiles, updated.issues.filter((i) => i.applied).length);
    }
    showNotice('success', `Applied fix to ${currentFile.path}. Use Undo anytime or click Run Again to verify.`);
  };

  const handleApplyAllFixes = (force = false) => {
    if (!analysisResult) return;
    if (analysisResult.correctedFiles.length > 0) {
      const pendingFixes = analysisResult.correctedFiles.filter((cf) => {
        const current = findWorkspaceFileForFixPath(cf.path);
        if (!current) return false;
        return force || !cf.applied || current.content !== cf.content;
      });
      if (pendingFixes.length === 0) {
        showNotice('info', 'All generated fixes are already applied. Click Run Again to verify.');
        return;
      }

      if (!force) {
        const flaggedPaths = pendingFixes
          .filter((cf) => {
            const current = findWorkspaceFileForFixPath(cf.path);
            const modified = current && hasFileChangedSinceAnalysis(current.content, cf.baseHash);
            const badSyntax = cf.syntaxStatus === 'failed';
            const badSecurity = cf.validationWarnings?.some(
              (w) => w.startsWith('SECURITY WARNING:') || w.startsWith('SAFETY WARNING:')
            );
            return modified || badSyntax || badSecurity;
          })
          .map((cf) => cf.path);
        if (flaggedPaths.length > 0) {
          setPendingOverwriteFiles(flaggedPaths);
          setResultTab('diff');
          showNotice(
            'info',
            `Review required before applying ${flaggedPaths.join(', ')} (modified after analysis, failed syntax, or security warning).`
          );
          return;
        }
      }

      const appliedFileIds = new Set<string>();
      const appliedPaths = new Set<string>();
      const nextFiles = files.map((f) => {
        const match = pendingFixes.find((cf) => findWorkspaceFileForFixPath(cf.path)?.id === f.id);
        if (!match) return f;
        appliedFileIds.add(f.id);
        appliedPaths.add(match.path);
        return { ...f, content: match.content, sizeBytes: new Blob([match.content]).size };
      });
      if (appliedFileIds.size === 0) {
        showNotice('info', 'No matching workspace files found for generated fixes.');
        return;
      }

      pushUndoSnapshot(files);
      setFiles(nextFiles);
      setPendingOverwriteFiles(null);
      const updated: AnalysisResult = {
        ...analysisResult,
        issues: analysisResult.issues.map((i) => {
          const target = findWorkspaceFileForFixPath(i.fileName);
          return target && appliedFileIds.has(target.id) ? { ...i, applied: true } : i;
        }),
        correctedFiles: analysisResult.correctedFiles.map((c) =>
          appliedPaths.has(c.path) ? { ...c, baseHash: undefined, applied: true } : c
        ),
      };
      setAnalysisResult(updated);
      saveToHistory(updated, nextFiles, appliedFileIds.size);
      showNotice('success', `Applied fixes to ${appliedFileIds.size} file(s). Click Run Again to compare before/after.`);
      return;
    }

    // Fallback: apply individual line-anchored issue snippet fixes if no full correctedFiles were returned
    const snippetIssues = analysisResult.issues.filter((i) => i.problematicCode && i.correctedCode && !i.applied);
    if (snippetIssues.length === 0) {
      showNotice('info', 'Run Auto Fix first to generate code corrections.');
      return;
    }
    const appliedIds = new Set<string>();
    const skippedAmbiguous: string[] = [];
    const nextFiles = files.map((f) => {
      let content = f.content;
      for (const issue of snippetIssues) {
        if (issue.fileName === f.path || issue.fileName === f.name) {
          const replaced = applySnippetFixAtLine(
            content,
            issue.problematicCode,
            issue.correctedCode,
            issue.lineNumber
          );
          if (replaced.ok) {
            content = replaced.content;
            appliedIds.add(issue.id);
          } else if (replaced.reason === 'ambiguous') {
            skippedAmbiguous.push(issue.title);
          }
        }
      }
      return content !== f.content ? { ...f, content, sizeBytes: new Blob([content]).size } : f;
    });
    if (appliedIds.size === 0) {
      showNotice(
        'info',
        skippedAmbiguous.length > 0
          ? 'Skipped ambiguous repeated snippet(s). Run Auto Fix to generate a full safe corrected file.'
          : 'Could not auto-match snippet text. Open Auto Fix to generate full corrected files.'
      );
      return;
    }
    pushUndoSnapshot(files);
    setFiles(nextFiles);
    const updated: AnalysisResult = {
      ...analysisResult,
      issues: analysisResult.issues.map((i) => (appliedIds.has(i.id) ? { ...i, applied: true } : i)),
    };
    setAnalysisResult(updated);
    saveToHistory(updated, nextFiles, appliedIds.size);
    showNotice(
      'success',
      `Applied ${appliedIds.size} snippet fix(es)${skippedAmbiguous.length > 0 ? ` (${skippedAmbiguous.length} ambiguous skipped)` : ''}. Click Run Again to re-check.`
    );
  };

  const handleApplySnippetFix = (issue: CodeIssue) => {
    const target = files.find((f) => f.path === issue.fileName || f.name === issue.fileName);
    if (!target) {
      showNotice('error', `File ${issue.fileName} is not open in the workspace.`);
      return;
    }
    const replaced = applySnippetFixAtLine(
      target.content,
      issue.problematicCode,
      issue.correctedCode,
      issue.lineNumber
    );
    if (!replaced.ok) {
      showNotice(
        'info',
        replaced.reason === 'ambiguous'
          ? 'Multiple identical snippets exist in this file. Run Auto Fix or open Diff / Fix to apply safely.'
          : 'Exact snippet was modified. Open Auto Fix or Diff / Fix tab to review the full file fix.'
      );
      return;
    }
    pushUndoSnapshot(files);
    setFiles((prev) =>
      prev.map((f) =>
        f.id === target.id
          ? { ...f, content: replaced.content, sizeBytes: new Blob([replaced.content]).size }
          : f
      )
    );
    setAnalysisResult((prev) =>
      prev ? { ...prev, issues: prev.issues.map((i) => (i.id === issue.id ? { ...i, applied: true } : i)) } : prev
    );
    setActiveFileId(target.id);
    setHighlightedLine(replaced.appliedLine ?? issue.lineNumber);
    showNotice('success', `Applied fix to ${target.name}${replaced.appliedLine ? ` (line ${replaced.appliedLine})` : ''}.`);
  };

  const handleJumpToLine = (fileName: string, lineNumber: number | null) => {
    const target = files.find((f) => f.path === fileName || f.name === fileName);
    if (target) {
      setActiveFileId(target.id);
      setHighlightedLine(lineNumber);
    }
  };

  const handleDebugIssue = (issue: CodeIssue) => {
    void runAiWorkflow('debug', {
      customFocus: `Deeply investigate and trace the root cause of "${issue.title}" in ${issue.fileName} around line ${issue.lineNumber ?? '?'}. Explain the failure sequence and downstream risks after fixing.`,
    });
  };

  const handleRestoreHistory = (entry: HistoryEntry) => {
    setFiles(entry.files.map((f) => ({ ...f, originalContent: f.originalContent ?? f.content })));
    setActiveFileId(entry.files[0]?.id ?? null);
    setErrorLog(entry.errorLog);
    setAnalysisResult(entry.result);
    setBaselineResult(entry.result);
    setNavSection('home');
    setResultTab('findings');
    showNotice('info', `Restored analysis for ${entry.projectLabel}.`);
  };

  const handleDownloadAllRepaired = async () => {
    if (!analysisResult || analysisResult.correctedFiles.length === 0) return;
    await downloadRepairedZip(files, analysisResult.correctedFiles);
    showNotice('success', 'Downloaded repaired project ZIP archive.');
  };

  const handleClearCode = () => {
    if (!activeFile || activeFile.content.length === 0) return;
    pushUndoSnapshot(files);
    setFiles((prev) =>
      prev.map((f) => (f.id === activeFile.id ? { ...f, content: '', sizeBytes: 0 } : f))
    );
    setHighlightedLine(null);
    showNotice('info', `Cleared code in ${activeFile.name}. Use Undo to restore.`);
  };

  const handleClearResults = () => {
    if (!analysisResult && !pendingResume) return;
    setAnalysisResult(null);
    setBaselineResult(null);
    setPendingResume(null);
    setHighlightedLine(null);
    setCopiedResult(false);
    setResultTab('findings');
    showNotice('info', 'Cleared analysis results.');
  };

  const handleCopyResult = async () => {
    if (!analysisResult) return;
    const sections = [formatReportMarkdown(analysisResult)];
    if (analysisResult.correctedFiles.length > 0) {
      sections.push('');
      sections.push('## Suggested Corrected Files');
      for (const file of analysisResult.correctedFiles) {
        sections.push('');
        sections.push(`### ${file.path}`);
        if (file.summary) sections.push(file.summary);
        sections.push('```');
        sections.push(file.content);
        sections.push('```');
      }
    }
    const text = sections.join('\n');
    await copyTextSafe(text);

    setCopiedResult(true);
    setTimeout(() => setCopiedResult(false), 1800);
    showNotice('success', 'Copied analysis result to clipboard.');
  };

  const handleToggleFullscreen = () => {
    setIsFullscreen((prev) => !prev);
  };

  const editorStatus = isAnalyzing
    ? progressText || 'Analyzing...'
    : analysisResult
    ? 'Analysis Complete'
    : 'Ready to Analyze...';

  return (
    <div
      className={`flex min-h-screen flex-col bg-[#050507] text-[#f2f4f8] ${
        navSection === 'home' ? 'lg:h-screen lg:overflow-hidden' : ''
      }`}
    >
      {/* Top Header Bar */}
      {!isFullscreen && (
        <Header
          provider={runtimeHealth?.provider}
          model={settings.preferredModel || runtimeHealth?.model}
          aiConfigured={Boolean(runtimeHealth?.aiConfigured)}
          hasDeepSeekModel={Boolean(runtimeHealth?.hasDeepSeekModelOnProvider)}
          isFullscreen={isFullscreen}
          onResetLayout={() => {
            setSplitPercent(50);
            setNotice(null);
            setIsFullscreen(false);
          }}
          onToggleFullscreen={handleToggleFullscreen}
          onOpenSettings={() => setNavSection('settings')}
        />
      )}

      {/* Main App Shell */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {!isFullscreen && (
          <Sidebar
            activeSection={navSection}
            historyCount={history.length}
            onSelect={setNavSection}
          />
        )}

        {/* Active View Content */}
        {navSection === 'history' ? (
          <div className="min-h-0 flex-1 overflow-y-auto bg-[#050507]">
            <HistoryView
              entries={history}
              onRestore={handleRestoreHistory}
              onDelete={(id) => setHistory((prev) => prev.filter((e) => e.id !== id))}
              onClearAll={() => setHistory([])}
            />
          </div>
        ) : navSection === 'settings' ? (
          <div className="min-h-0 flex-1 overflow-y-auto bg-[#050507]">
            <SettingsView
              settings={settings}
              runtimeHealth={runtimeHealth}
              historyCount={history.length}
              onUpdateSettings={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
              onRefreshHealth={refreshHealth}
              onClearHistory={() => setHistory([])}
            />
          </div>
        ) : (
          /* HOME WORKSPACE: 2-Column Angular Cyber Panels + Bottom 5-Button Action Dock */
          <main className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 bg-[#050507] p-3">
            {/* Compact Status Notice Toast */}
            {notice && (
              <div
                role="status"
                className={`flex shrink-0 items-center justify-between gap-3 border px-3.5 py-2 text-xs ${
                  notice.kind === 'error'
                    ? 'border-[#991b1b] bg-[#21090d] text-[#fca5a5]'
                    : notice.kind === 'success'
                    ? 'border-[#1f7a44] bg-[#081c11] text-[#86efac]'
                    : 'border-[#5e1118] bg-[#14090c] text-[#e5e7eb]'
                }`}
              >
                <span>{notice.text}</span>
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  aria-label="Dismiss notification"
                  className="text-current opacity-80 hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}

            {/* Split Workspace Panels */}
            <div
              ref={splitContainerRef}
              className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row lg:gap-0"
            >
              {/* LEFT: Your Code Panel */}
              <div
                className="min-h-0 min-w-0 lg:h-full"
                style={{ flexBasis: isFullscreen ? '100%' : `${splitPercent}%` }}
              >
                <CodeEditor
                  files={files}
                  activeFile={activeFile}
                  highlightedLine={highlightedLine}
                  issueLines={issueLines}
                  errorLog={errorLog}
                  statusLabel={editorStatus}
                  isBusy={isAnalyzing}
                  isFullscreen={isFullscreen}
                  settings={settings}
                  canUndo={undoStack.length > 0}
                  canRedo={redoStack.length > 0}
                  onSelectFile={(id) => {
                    setActiveFileId(id);
                    setHighlightedLine(null);
                  }}
                  onCloseFile={handleCloseFile}
                  onNewFile={handleNewFile}
                  onChangeContent={handleUpdateContent}
                  onChangeLanguage={handleUpdateLanguage}
                  onChangeErrorLog={setErrorLog}
                  onRevertFile={handleRevertFile}
                  onUndo={handleUndo}
                  onRedo={handleRedo}
                  onBeforeBulkEdit={() => pushUndoSnapshot(files)}
                  onUploadFiles={(list) => void handleUploadFiles(list)}
                  onUploadZip={(file) => void handleUploadZip(file)}
                  onLoadSample={handleLoadSample}
                  onClearCode={handleClearCode}
                  onToggleFullscreen={handleToggleFullscreen}
                />
              </div>

              {/* Resizable Divider */}
              {!isFullscreen && (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize code and analysis panels"
                  onMouseDown={() => {
                    draggingSplitRef.current = true;
                  }}
                  className="hidden w-3 shrink-0 cursor-col-resize items-center justify-center lg:flex"
                >
                  <div className="h-14 w-[2px] rounded-full bg-[#4a1218] transition-colors hover:bg-[#ff2e3d]" />
                </div>
              )}

              {/* RIGHT: Analysis Result Panel */}
              {!isFullscreen && (
                <section className="cyber-card-border flex min-h-[380px] min-w-0 flex-1 flex-col overflow-hidden rounded-[6px] lg:h-full">
                  {/* Panel Title Row matching reference */}
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#5e1118] bg-[#140709]/95 px-3.5 py-2.5">
                    <div className="flex items-center gap-2">
                      <BarChart3 className="h-5 w-5 text-[#ff2e3d]" aria-hidden="true" />
                      <h2 className="font-display text-lg font-bold tracking-wide text-white whitespace-nowrap">
                        Analysis Result
                      </h2>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <span
                        className={`cyber-btn-sm inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold whitespace-nowrap ${
                          isAnalyzing
                            ? 'cyber-btn-sm-active text-[#fca5a5]'
                            : analysisResult
                            ? 'text-white'
                            : 'cyber-btn-sm-muted text-[#9ca3af]'
                        }`}
                      >
                        {isAnalyzing ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#ff2e3d]" aria-hidden="true" />
                            Running...
                          </>
                        ) : analysisResult ? (
                          <>
                            <CheckCircle2 className="h-3.5 w-3.5 text-[#ff2e3d]" aria-hidden="true" />
                            Analysis Complete
                          </>
                        ) : (
                          'Awaiting Scan'
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={handleClearResults}
                        disabled={isAnalyzing || (!analysisResult && !pendingResume)}
                        title="Clear analysis results"
                        aria-label="Clear analysis results"
                        className="cyber-btn-sm cyber-btn-sm-muted inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-[#fca5a5] hover:text-white disabled:opacity-40 whitespace-nowrap"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Clear
                      </button>
                    </div>
                  </div>

                  {/* Secondary Tabs + Quick Audit Actions */}
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#2b1215] bg-[#08080c] px-3 py-1.5 text-[11px]">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setResultTab('findings')}
                        className={`px-2.5 py-1 font-medium transition-colors whitespace-nowrap ${
                          resultTab === 'findings'
                            ? 'border border-[#b91c1c] bg-[#2c0a0e] text-white'
                            : 'border border-transparent text-[#9ca3af] hover:text-white'
                        }`}
                      >
                        Findings{analysisResult ? ` (${analysisResult.issues.length})` : ''}
                      </button>
                      <button
                        type="button"
                        onClick={() => setResultTab('diff')}
                        className={`px-2.5 py-1 font-medium transition-colors whitespace-nowrap ${
                          resultTab === 'diff'
                            ? 'border border-[#b91c1c] bg-[#2c0a0e] text-white'
                            : 'border border-transparent text-[#9ca3af] hover:text-white'
                        }`}
                      >
                        Diff / Fix{analysisResult && analysisResult.correctedFiles.length > 0 ? ` (${analysisResult.correctedFiles.length})` : ''}
                      </button>
                      <button
                        type="button"
                        onClick={() => setResultTab('report')}
                        className={`px-2.5 py-1 font-medium transition-colors whitespace-nowrap ${
                          resultTab === 'report'
                            ? 'border border-[#b91c1c] bg-[#2c0a0e] text-white'
                            : 'border border-transparent text-[#9ca3af] hover:text-white'
                        }`}
                      >
                        Report
                      </button>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={isAnalyzing}
                        onClick={() => void runAiWorkflow('security')}
                        className="inline-flex items-center gap-1 border border-[#3a161a] bg-[#0d0709] px-2 py-1 text-[#d1d5db] hover:border-[#ff2e3d] hover:text-white disabled:opacity-45 whitespace-nowrap"
                      >
                        <ShieldCheck className="h-3 w-3 text-[#ff2e3d]" aria-hidden="true" />
                        Security
                      </button>
                      <button
                        type="button"
                        disabled={isAnalyzing}
                        onClick={() => void runAiWorkflow('optimize')}
                        className="inline-flex items-center gap-1 border border-[#3a161a] bg-[#0d0709] px-2 py-1 text-[#d1d5db] hover:border-[#ff2e3d] hover:text-white disabled:opacity-45 whitespace-nowrap"
                      >
                        <Gauge className="h-3 w-3 text-[#f5b971]" aria-hidden="true" />
                        Optimize
                      </button>
                      <button
                        type="button"
                        disabled={isAnalyzing}
                        onClick={() => void runStaticScan()}
                        className="inline-flex items-center gap-1 border border-[#1f7a44]/60 bg-[#08150d] px-2 py-1 text-[#86efac] hover:border-[#22c55e] disabled:opacity-45 whitespace-nowrap"
                      >
                        <ScanLine className="h-3 w-3" aria-hidden="true" />
                        Static
                      </button>
                    </div>
                  </div>

                  {/* Resume Chunk Progress Banner (large projects) */}
                  {pendingResume && (
                    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#6e151d] bg-[#24090c] px-3 py-2 text-xs text-[#fca5a5]">
                      <span className="tabular-nums">
                        Paused at chunk {pendingResume.nextChunkIndex + 1} of {pendingResume.chunks.length}
                      </span>
                      <button
                        type="button"
                        disabled={isAnalyzing}
                        onClick={() => void runAiWorkflow(pendingResume.mode, { resume: pendingResume })}
                        className="bg-[#dc2626] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#b91c1c]"
                      >
                        Continue Analysis
                      </button>
                    </div>
                  )}

                  {/* Top Ask / Search Bar for Code Q&A */}
                  <CodeAskBar
                    files={files}
                    errorLog={errorLog}
                    analysisResult={analysisResult}
                    modelOverride={settings.preferredModel || undefined}
                  />

                  {/* Safe Apply Fix Overwrite / Review Conflict Banner */}
                  {pendingOverwriteFiles && pendingOverwriteFiles.length > 0 && (() => {
                    const flaggedMeta = pendingOverwriteFiles.map((path) => {
                      const cf = analysisResult?.correctedFiles.find((c) => c.path === path);
                      const current = findWorkspaceFileForFixPath(path);
                      const reasons: string[] = [];
                      if (current && hasFileChangedSinceAnalysis(current.content, cf?.baseHash)) reasons.push('modified since analysis');
                      if (cf?.syntaxStatus === 'failed') reasons.push('syntax check failed');
                      if (cf?.validationWarnings?.some((w) => w.startsWith('SECURITY WARNING:') || w.startsWith('SAFETY WARNING:'))) {
                        reasons.push('security warning');
                      }
                      return `${path}${reasons.length > 0 ? ` (${reasons.join(', ')})` : ''}`;
                    });
                    return (
                      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#b45309] bg-[#1f1206] px-3 py-2 text-xs text-[#fcd34d]">
                        <span>Review required before applying: {flaggedMeta.join('; ')}.</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleApplyAllFixes(true)}
                            className="bg-[#dc2626] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#b91c1c]"
                          >
                            Apply Anyway
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingOverwriteFiles(null)}
                            className="border border-[#5e1118] px-2 py-1 text-[11px] text-[#e5e7eb] hover:text-white"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Scrollable Main Result Area */}
                  <div className="min-h-0 flex-1 overflow-y-auto bg-[#060609] p-3">
                    {isAnalyzing ? (
                      <div className="flex h-full flex-col items-center justify-center gap-3 py-12 text-center">
                        <Loader2 className="h-8 w-8 animate-spin text-[#ff2e3d]" aria-hidden="true" />
                        <p className="font-display text-base font-semibold text-white">
                          {progressText || 'Analyzing code...'}
                        </p>
                        <p className="max-w-xs text-xs text-[#9ca3af]">
                          Running one-pass syntax, security, logic, dependency, AI, and isolated pure-logic sandbox verification checks.
                        </p>
                      </div>
                    ) : !analysisResult ? (
                      <div className="flex h-full flex-col items-center justify-center gap-2 py-10 text-center">
                        <BarChart3 className="h-9 w-9 text-[#5e1118]" aria-hidden="true" />
                        <p className="font-display text-base font-semibold text-white">Ready to Analyze</p>
                        <p className="max-w-xs text-xs text-[#9ca3af]">
                          Click <span className="font-semibold text-white">Analyze Code</span> below for deep AI inspection powered by DeepSeek / Groq, or <span className="text-[#86efac]">Static</span> for instant local checks.
                        </p>
                      </div>
                    ) : resultTab === 'findings' ? (
                      <IssueList
                        issues={analysisResult.issues}
                        languageLookup={(fileName) =>
                          files.find((f) => f.path === fileName || f.name === fileName)?.language ?? 'plaintext'
                        }
                        onJumpToLine={handleJumpToLine}
                        onApplySnippetFix={handleApplySnippetFix}
                        onDebugFocus={handleDebugIssue}
                      />
                    ) : resultTab === 'diff' ? (
                      <DiffViewer
                        files={files}
                        correctedFiles={analysisResult.correctedFiles}
                        fixValidation={analysisResult.fixValidation}
                        onOpenReport={() => setResultTab('report')}
                        onApplyCorrectedFile={handleApplyCorrectedFile}
                        onApplyAllFixes={handleApplyAllFixes}
                        onDownloadAllRepaired={() => void handleDownloadAllRepaired()}
                      />
                    ) : (
                      <ReportView result={analysisResult} />
                    )}
                  </div>

                  {/* Pinned Green Suggested Fixed Code Box matching reference image */}
                  {primarySuggestedFix && resultTab === 'findings' && !isAnalyzing && (
                    <div className="cyber-card-border-green m-3 mt-0 shrink-0 overflow-hidden rounded-[4px]">
                      <div className="flex items-center justify-between gap-2 border-b border-[#1f7a44]/70 bg-[#0b2314] px-3 py-1.5">
                        <div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-[#4ade80]">
                          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span className="truncate font-display tracking-wide">
                            Suggested Fixed Code
                          </span>
                          <span className="hidden font-mono text-[10px] font-normal text-[#86efac] sm:inline">
                            ({primarySuggestedFix.path})
                          </span>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setResultTab('diff')}
                            className="border border-[#1f7a44] bg-[#06180d] px-2 py-0.5 text-[11px] text-[#86efac] hover:text-white"
                          >
                            Diff
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await copyTextSafe(primarySuggestedFix.code);
                              setCopiedSuggested(true);
                              setTimeout(() => setCopiedSuggested(false), 1500);
                            }}
                            className="inline-flex items-center gap-1 border border-[#1f7a44] bg-[#06180d] px-2 py-0.5 text-[11px] text-white hover:bg-[#123d23]"
                          >
                            {copiedSuggested ? (
                              <Check className="h-3 w-3 text-[#4ade80]" aria-hidden="true" />
                            ) : (
                              <Copy className="h-3 w-3" aria-hidden="true" />
                            )}
                            {copiedSuggested ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                      </div>
                      <pre className="max-h-[126px] overflow-auto bg-[#040a06] p-2.5 font-mono text-[12px] leading-5">
                        <code>
                          {highlightCodeToNodes(
                            primarySuggestedFix.code,
                            files.find((f) => f.path === primarySuggestedFix.path)?.language ?? 'python'
                          )}
                        </code>
                      </pre>
                    </div>
                  )}
                </section>
              )}
            </div>

            {/* Bottom 6-Button Chamfered Action Dock */}
            <footer className="grid shrink-0 grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
              <button
                type="button"
                disabled={isAnalyzing}
                onClick={() => void runAiWorkflow('analyze')}
                className={`cyber-btn flex h-12 items-center justify-center gap-2 font-display text-sm font-semibold tracking-wide text-white disabled:opacity-50 ${
                  isAnalyzing && activeAction === 'analyze' ? 'cyber-btn-active' : ''
                }`}
              >
                <Play className="h-4 w-4 shrink-0 fill-[#ff2e3d] text-[#ff2e3d]" aria-hidden="true" />
                <span className="truncate">Analyze Code</span>
              </button>

              <button
                type="button"
                disabled={isAnalyzing}
                onClick={() => void runAiWorkflow('debug')}
                className={`cyber-btn flex h-12 items-center justify-center gap-2 font-display text-sm font-semibold tracking-wide text-white disabled:opacity-50 ${
                  isAnalyzing && activeAction === 'debug' ? 'cyber-btn-active' : ''
                }`}
              >
                <Bug className="h-4 w-4 shrink-0 text-[#ff2e3d]" aria-hidden="true" />
                <span className="truncate">Debug</span>
              </button>

              <button
                type="button"
                disabled={isAnalyzing}
                onClick={() => void runAiWorkflow('fix')}
                className={`cyber-btn flex h-12 items-center justify-center gap-2 font-display text-sm font-semibold tracking-wide text-white disabled:opacity-50 ${
                  isAnalyzing && activeAction === 'fix' ? 'cyber-btn-active' : ''
                }`}
              >
                <Wrench className="h-4 w-4 shrink-0 text-[#ff2e3d]" aria-hidden="true" />
                <span className="truncate">Auto Fix</span>
              </button>

              <button
                type="button"
                disabled={isAnalyzing || !analysisResult}
                onClick={() => handleApplyAllFixes(false)}
                className="cyber-btn cyber-btn-green flex h-12 items-center justify-center gap-2 font-display text-sm font-semibold tracking-wide text-white disabled:opacity-45"
              >
                <Check className="h-4 w-4 shrink-0 text-[#ff2e3d]" aria-hidden="true" />
                <span className="truncate">Apply Fix</span>
              </button>

              <button
                type="button"
                disabled={isAnalyzing || !analysisResult}
                onClick={() => void handleCopyResult()}
                aria-label="Copy result"
                className={`cyber-btn cyber-btn-green flex h-12 items-center justify-center gap-2 font-display text-sm font-semibold tracking-wide disabled:opacity-45 ${
                  copiedResult ? 'text-[#4ade80]' : 'text-white'
                }`}
              >
                {copiedResult ? (
                  <Check className="h-4 w-4 shrink-0 text-[#22c55e]" aria-hidden="true" />
                ) : (
                  <Copy className="h-4 w-4 shrink-0 text-[#ff2e3d]" aria-hidden="true" />
                )}
                <span className="truncate">{copiedResult ? 'Copied!' : 'Copy Result'}</span>
              </button>

              <button
                type="button"
                disabled={isAnalyzing}
                onClick={() => void runAiWorkflow('analyze', { isRunAgain: true })}
                className="cyber-btn flex h-12 items-center justify-center gap-2 font-display text-sm font-semibold tracking-wide text-white disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 shrink-0 text-[#ff2e3d] ${isAnalyzing && activeAction === 'analyze' ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span className="truncate">Run Again</span>
              </button>
            </footer>
          </main>
        )}
      </div>
    </div>
  );
}

export default function App() {
  return <CodeAnalyzerDashboard />;
}

