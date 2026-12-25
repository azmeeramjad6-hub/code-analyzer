import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, CheckCircle2, Copy, Download, FileDiff, Loader2, ShieldCheck, XCircle } from 'lucide-react';
import { computeLineDiff } from '../shared/diffUtils';
import { hasFileChangedSinceAnalysis } from '../shared/issueValidator';
import type {
  CodeIssue,
  CorrectedFileOutput,
  FixConfidenceStatus,
  FixValidationReport,
  ProjectFile,
  RuntimeTestOutcome,
  StaticCheckResult,
} from '../shared/types';
import { authFetch } from '../utils/authClient';
import { copyTextSafe, downloadTextFile } from '../utils/exportUtils';

interface DiffViewerProps {
  files: ProjectFile[];
  correctedFiles: CorrectedFileOutput[];
  fixValidation?: FixValidationReport;
  onOpenReport?: () => void;
  onApplyCorrectedFile: (path: string, content: string, force?: boolean) => void;
  onApplyAllFixes: (force?: boolean) => void;
  onDownloadAllRepaired: () => void;
}

interface RecheckOutcome {
  syntaxCheck: StaticCheckResult;
  remainingIssues: CodeIssue[];
  executed: boolean;
  runtimeTests?: RuntimeTestOutcome[];
  runtimeSummary?: string;
  confidence?: FixConfidenceStatus;
  confidenceReason?: string;
  verificationState?: string;
  validationWarnings?: string[];
  behaviorPreservation?: FixValidationReport['originalBehaviorPreservation'] | null;
  note: string;
}

export function DiffViewer({
  files,
  correctedFiles,
  fixValidation,
  onOpenReport,
  onApplyCorrectedFile,
  onApplyAllFixes,
  onDownloadAllRepaired,
}: DiffViewerProps) {
  const [selectedPath, setSelectedPath] = useState<string>(correctedFiles[0]?.path ?? '');
  const [viewStyle, setViewStyle] = useState<'split' | 'unified'>('split');
  const [copied, setCopied] = useState(false);
  const [isRechecking, setIsRechecking] = useState(false);
  const [recheckByPath, setRecheckByPath] = useState<Record<string, RecheckOutcome>>({});
  const [recheckError, setRecheckError] = useState<string | null>(null);
  const [confirmOverwritePath, setConfirmOverwritePath] = useState<string | null>(null);

  useEffect(() => {
    if (correctedFiles.length === 0) {
      setSelectedPath('');
      return;
    }
    if (!correctedFiles.some((f) => f.path === selectedPath)) {
      setSelectedPath(correctedFiles[0].path);
    }
  }, [correctedFiles, selectedPath]);

  const activeCorrection = useMemo(
    () => correctedFiles.find((f) => f.path === selectedPath) ?? correctedFiles[0] ?? null,
    [correctedFiles, selectedPath]
  );

  const originalFile = useMemo(
    () => files.find((f) => f.path === activeCorrection?.path) ?? null,
    [files, activeCorrection]
  );

  const diff = useMemo(() => {
    if (!originalFile || !activeCorrection) return null;
    return computeLineDiff(originalFile.content, activeCorrection.content);
  }, [originalFile, activeCorrection]);

  const activeRecheck = activeCorrection ? recheckByPath[activeCorrection.path] : undefined;
  const activeFileModified = Boolean(
    originalFile && activeCorrection && hasFileChangedSinceAnalysis(originalFile.content, activeCorrection.baseHash)
  );
  const activePatchHasSecurityOrSyntaxIssue = Boolean(
    activeCorrection &&
      (activeCorrection.syntaxStatus === 'failed' ||
        activeCorrection.validationWarnings?.some((w) => w.startsWith('SECURITY WARNING:') || w.startsWith('SAFETY WARNING:')))
  );

  if (correctedFiles.length === 0) {
    return (
      <div className="border border-[#3a1216] bg-[#0a0708] p-6 text-center">
        <FileDiff className="mx-auto h-6 w-6 text-[#6e151d]" aria-hidden="true" />
        <p className="mt-2 font-display text-sm font-semibold text-white">No generated diff yet</p>
        <p className="mt-1 text-xs text-[#9ca3af]">
          Click Analyze Code, Debug, or Auto Fix below to generate side-by-side corrected files.
        </p>
      </div>
    );
  }

  const handleCopy = async () => {
    if (!activeCorrection) return;
    await copyTextSafe(activeCorrection.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleRecheckFix = async () => {
    if (!activeCorrection || !originalFile) return;
    setIsRechecking(true);
    setRecheckError(null);
    try {
      const resp = await authFetch('/api/validate-fix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: activeCorrection.path,
          language: originalFile.language,
          content: activeCorrection.content,
          originalContent: originalFile.content,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setRecheckError(data.error || 'Could not validate corrected file.');
        return;
      }
      setRecheckByPath((prev) => ({ ...prev, [activeCorrection.path]: data as RecheckOutcome }));
    } catch (err) {
      setRecheckError(err instanceof Error ? err.message : 'Validation request failed.');
    } finally {
      setIsRechecking(false);
    }
  };

  return (
    <div className="flex flex-col border border-[#3a1216] bg-[#060609]">
      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#3a1216] bg-[#120709] px-3 py-2">
        <select
          value={activeCorrection?.path ?? ''}
          onChange={(e) => setSelectedPath(e.target.value)}
          aria-label="Select repaired file"
          className="min-w-0 flex-1 border border-[#4a1218] bg-[#050507] px-2 py-1 font-mono text-[11px] text-white focus:border-[#ff2e3d] focus:outline-none"
        >
          {correctedFiles.map((f) => (
            <option key={f.path} value={f.path}>
              {f.path}
            </option>
          ))}
        </select>

        <div className="flex items-center border border-[#4a1218] bg-[#050507] p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setViewStyle('split')}
            className={`px-2 py-0.5 ${viewStyle === 'split' ? 'bg-[#360c11] text-white' : 'text-[#9ca3af]'}`}
          >
            Side by Side
          </button>
          <button
            type="button"
            onClick={() => setViewStyle('unified')}
            className={`px-2 py-0.5 ${viewStyle === 'unified' ? 'bg-[#360c11] text-white' : 'text-[#9ca3af]'}`}
          >
            Unified
          </button>
        </div>

        <button
          type="button"
          onClick={onDownloadAllRepaired}
          className="inline-flex items-center gap-1 border border-[#5e1118] bg-[#140709] px-2.5 py-1 text-[11px] text-white hover:border-[#ff2e3d] whitespace-nowrap"
        >
          <Download className="h-3 w-3" aria-hidden="true" />
          ZIP
        </button>
      </div>

      {activeCorrection && diff && (
        <>
          <div className="space-y-2 border-b border-[#2b1215] bg-[#0b0708] px-3 py-2.5">
            {fixValidation && (
              <div className="flex flex-wrap items-center justify-between gap-2 border border-[#2b1215] bg-[#07070b] px-2.5 py-1.5 text-[11px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`border px-2 py-0.5 font-display text-[10px] font-bold tracking-wider ${
                      fixValidation.finalFixConfidence === 'VERIFIED'
                        ? 'border-[#1f7a44] bg-[#082012] text-[#4ade80]'
                        : fixValidation.finalFixConfidence === 'FAILED'
                        ? 'border-[#b91c1c] bg-[#2d090e] text-[#fca5a5]'
                        : 'border-[#b45309] bg-[#211407] text-[#fcd34d]'
                    }`}
                  >
                    {fixValidation.finalFixConfidence}
                  </span>
                  <span className="text-[#d1d5db] tabular-nums">
                    {fixValidation.issuesResolved.length} resolved · {fixValidation.issuesRemaining.length} remaining ·{' '}
                    {fixValidation.newIssuesIntroduced.length} new
                  </span>
                </div>
                {onOpenReport && (
                  <button
                    type="button"
                    onClick={onOpenReport}
                    className="text-[11px] font-medium text-[#fca5a5] underline-offset-2 hover:text-white hover:underline"
                  >
                    Full Validation Report
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-start justify-between gap-2">
              <p className="min-w-0 flex-1 text-xs text-[#d1d5db]">{activeCorrection.summary}</p>
              {activeCorrection.syntaxStatus === 'passed' && (
                <span className="inline-flex shrink-0 items-center gap-1 border border-[#1f7a44] bg-[#081a0f] px-2 py-0.5 text-[10px] font-semibold text-[#4ade80]">
                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                  Syntax Checked
                </span>
              )}
              {activeCorrection.syntaxStatus === 'failed' && (
                <span className="inline-flex shrink-0 items-center gap-1 border border-[#b91c1c] bg-[#2a090d] px-2 py-0.5 text-[10px] font-semibold text-[#fca5a5]">
                  <XCircle className="h-3 w-3" aria-hidden="true" />
                  Syntax Failed
                </span>
              )}
            </div>

            {activeCorrection.changesExplained && activeCorrection.changesExplained.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-[#9ca3af]">
                {activeCorrection.changesExplained.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            )}

            {activeCorrection.validationWarnings && activeCorrection.validationWarnings.length > 0 && (
              <div className="space-y-1 border border-[#7c2d12] bg-[#1f0d06] px-2.5 py-2 text-[11px] text-[#fdba74]">
                {activeCorrection.validationWarnings.map((w, idx) => (
                  <p key={idx} className="flex items-start gap-1.5">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{w}</span>
                  </p>
                ))}
              </div>
            )}

            {activeFileModified && (
              <div className="flex flex-wrap items-center justify-between gap-2 border border-[#b45309] bg-[#1f1206] px-2.5 py-2 text-[11px] text-[#fcd34d]">
                <span className="flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  You edited this file after analysis ran. Applying will replace your latest edits.
                </span>
              </div>
            )}

            {confirmOverwritePath === activeCorrection.path && (
              <div className="flex flex-wrap items-center justify-between gap-2 border border-[#b91c1c] bg-[#24090c] px-2.5 py-2 text-[11px] text-[#fca5a5]">
                <span>
                  {activePatchHasSecurityOrSyntaxIssue
                    ? 'This proposed fix has syntax or security warnings above. Review before applying.'
                    : 'Confirm overwriting your latest editor changes with the proposed fix.'}
                </span>
                <span className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmOverwritePath(null);
                      onApplyCorrectedFile(activeCorrection.path, activeCorrection.content, true);
                    }}
                    className="bg-[#dc2626] px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-[#b91c1c]"
                  >
                    Apply Anyway
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmOverwritePath(null)}
                    className="border border-[#5e1118] px-2 py-0.5 text-[11px] text-[#d1d5db] hover:text-white"
                  >
                    Cancel
                  </button>
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                <span className="text-[#22c55e]">+{diff.additions} added</span>
                <span aria-hidden="true" className="text-[#4a1218]">·</span>
                <span className="text-[#ff4554]">-{diff.deletions} removed</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleRecheckFix}
                  disabled={isRechecking}
                  className="inline-flex items-center gap-1 border border-[#1f7a44] bg-[#08190f] px-2 py-1 text-[11px] font-medium text-[#4ade80] hover:bg-[#0e2a19] disabled:opacity-50"
                >
                  {isRechecking ? (
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                  )}
                  Validate Fix
                </button>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1 border border-[#4a1218] bg-[#140709] px-2 py-1 text-[11px] text-[#d1d5db] hover:text-white"
                >
                  {copied ? <Check className="h-3 w-3 text-[#22c55e]" aria-hidden="true" /> : <Copy className="h-3 w-3" aria-hidden="true" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
                <button
                  type="button"
                  onClick={() => downloadTextFile(activeCorrection.content, activeCorrection.path.split('/').pop() ?? 'fixed.txt')}
                  className="inline-flex items-center gap-1 border border-[#4a1218] bg-[#140709] px-2 py-1 text-[11px] text-[#d1d5db] hover:text-white"
                >
                  <Download className="h-3 w-3" aria-hidden="true" />
                  File
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (activeFileModified || activePatchHasSecurityOrSyntaxIssue) {
                      setConfirmOverwritePath(activeCorrection.path);
                    } else {
                      onApplyCorrectedFile(activeCorrection.path, activeCorrection.content, false);
                    }
                  }}
                  className="bg-[#16a34a] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#15803d]"
                >
                  Apply Fix
                </button>
                {correctedFiles.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onApplyAllFixes(false)}
                    className="border border-[#1f7a44] bg-[#0b2314] px-2.5 py-1 text-[11px] font-semibold text-[#4ade80] hover:bg-[#143c23]"
                  >
                    Apply All ({correctedFiles.length})
                  </button>
                )}
              </div>
            </div>

            {recheckError && <p className="text-[11px] text-[#fca5a5]">{recheckError}</p>}

            {activeRecheck && (
              <div className="border border-[#2b1215] bg-[#050507] p-2.5 text-[11px] space-y-1">
                <div className="flex flex-wrap items-center gap-1.5 font-medium">
                  {activeRecheck.syntaxCheck.status === 'failed' ? (
                    <>
                      <XCircle className="h-3.5 w-3.5 text-[#ff2e3d]" aria-hidden="true" />
                      <span className="text-[#ff4554]">Syntax check failed</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5 text-[#22c55e]" aria-hidden="true" />
                      <span className="text-[#22c55e]">Syntax {activeRecheck.syntaxCheck.status}</span>
                    </>
                  )}
                  <span aria-hidden="true" className="text-[#4a1218]">·</span>
                  <span className="text-[#d1d5db] tabular-nums">
                    {activeRecheck.remainingIssues.length} static alert(s)
                  </span>
                  {activeRecheck.confidence && (
                    <>
                      <span aria-hidden="true" className="text-[#4a1218]">·</span>
                      <span className="font-mono text-white">{activeRecheck.confidence}</span>
                    </>
                  )}
                </div>
                <p className="text-[#9ca3af]">{activeRecheck.syntaxCheck.message}</p>
                {activeRecheck.behaviorPreservation && (
                  <p className="text-[#d1d5db]">
                    Behavior [{activeRecheck.behaviorPreservation.status.toUpperCase()}]: {activeRecheck.behaviorPreservation.summary}
                  </p>
                )}
                {activeRecheck.validationWarnings && activeRecheck.validationWarnings.length > 0 && (
                  <ul className="list-disc space-y-0.5 pl-4 text-[#fca5a5]">
                    {activeRecheck.validationWarnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                )}
                {activeRecheck.runtimeTests && activeRecheck.runtimeTests.length > 0 && (
                  <p className="text-[#d1d5db]">
                    Sandbox [{activeRecheck.runtimeTests[0].status.toUpperCase()}]: {activeRecheck.runtimeTests[0].details}
                  </p>
                )}
                <p className="text-[#6b7280]">{activeRecheck.note}</p>
              </div>
            )}
          </div>

          <div className="max-h-[380px] overflow-auto font-mono text-[12px] leading-5">
            {!diff.hasChanges ? (
              <p className="p-4 text-xs text-[#9ca3af]">No line differences between editor code and proposed fix.</p>
            ) : viewStyle === 'unified' ? (
              <table className="w-full border-collapse">
                <tbody>
                  {diff.lines.map((line, idx) => {
                    const rowClass =
                      line.type === 'add'
                        ? 'bg-[#092414] text-[#86efac]'
                        : line.type === 'remove'
                        ? 'bg-[#2a0a0f] text-[#fca5a5]'
                        : 'text-[#d1d5db]';
                    const sign = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';
                    return (
                      <tr key={idx} className={rowClass}>
                        <td className="w-9 select-none border-r border-[#241013] px-1.5 text-right text-[10px] text-[#6b7280] tabular-nums">
                          {line.oldLineNumber ?? ''}
                        </td>
                        <td className="w-9 select-none border-r border-[#241013] px-1.5 text-right text-[10px] text-[#6b7280] tabular-nums">
                          {line.newLineNumber ?? ''}
                        </td>
                        <td className="w-5 select-none px-1 text-center">{sign}</td>
                        <td className="whitespace-pre pr-4">{line.content}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <div className="grid w-full grid-cols-1 divide-y divide-[#3a1216] sm:grid-cols-2 sm:divide-x sm:divide-y-0">
                <div className="min-w-0 overflow-x-auto">
                  <div className="sticky top-0 left-0 border-b border-[#3a1216] bg-[#140709] px-2.5 py-1 text-[10px] font-semibold text-[#fca5a5]">
                    Original
                  </div>
                  <div className="w-max min-w-full">
                    {(originalFile?.content ?? '').split('\n').map((line, idx) => (
                      <div key={idx} className="flex">
                        <span className="w-8 shrink-0 select-none pr-2 text-right text-[10px] text-[#6b7280] tabular-nums">
                          {idx + 1}
                        </span>
                        <span className="whitespace-pre pr-4 text-[#d1d5db]">{line}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="min-w-0 overflow-x-auto">
                  <div className="sticky top-0 left-0 border-b border-[#1f7a44] bg-[#081a0f] px-2.5 py-1 text-[10px] font-semibold text-[#4ade80]">
                    Corrected
                  </div>
                  <div className="w-max min-w-full">
                    {activeCorrection.content.split('\n').map((line, idx) => (
                      <div key={idx} className="flex">
                        <span className="w-8 shrink-0 select-none pr-2 text-right text-[10px] text-[#6b7280] tabular-nums">
                          {idx + 1}
                        </span>
                        <span className="whitespace-pre pr-4 text-[#86efac]">{line}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
