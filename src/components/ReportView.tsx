import {
  CheckCircle2,
  Download,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  AlertTriangle,
  GitBranch,
  Terminal,
  XCircle,
  HelpCircle,
} from 'lucide-react';
import { computeReportMetrics, formatReportMarkdown } from '../shared/reportUtils';
import type { AnalysisResult, FixConfidenceStatus } from '../shared/types';
import { downloadTextFile } from '../utils/exportUtils';

interface ReportViewProps {
  result: AnalysisResult | null;
}

function confidenceBadgeStyle(status: FixConfidenceStatus): string {
  switch (status) {
    case 'VERIFIED':
      return 'border-[#1f7a44] bg-[#082012] text-[#4ade80]';
    case 'PARTIALLY VERIFIED':
      return 'border-[#b45309] bg-[#211407] text-[#fcd34d]';
    case 'FAILED':
      return 'border-[#b91c1c] bg-[#2d090e] text-[#fca5a5]';
    default:
      return 'border-[#4b5563] bg-[#111318] text-[#d1d5db]';
  }
}

export function ReportView({ result }: ReportViewProps) {
  if (!result) {
    return (
      <div className="border border-[#3a1216] bg-[#0a0708] p-6 text-center text-xs text-[#9ca3af]">
        Run Analyze Code, Debug, Security Audit, or Optimize to view the full report, fix validation status, before/after comparison, and dependency graph.
      </div>
    );
  }

  const metrics = computeReportMetrics(result);
  const fv = result.fixValidation;

  return (
    <div className="space-y-3 text-xs">
      {/* Unified One-Pass Audit Coverage & Readiness */}
      {result.unifiedAudit && (
        <section
          aria-label="One-Pass Audit Coverage and Readiness"
          className="border border-[#3a1216] bg-[#0a0708] p-3 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2b1215] pb-2">
            <div className="flex items-center gap-1.5 font-display text-sm font-bold text-white">
              <ShieldCheck className="h-4 w-4 text-[#ff2e3d]" aria-hidden="true" />
              One-Pass Audit Coverage &amp; Readiness
            </div>
            <span
              className={`border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider ${
                result.unifiedAudit.productionReadiness === 'ready'
                  ? 'border-[#1f7a44] bg-[#082012] text-[#4ade80]'
                  : result.unifiedAudit.productionReadiness === 'not-ready'
                  ? 'border-[#b91c1c] bg-[#2d090e] text-[#fca5a5]'
                  : 'border-[#b45309] bg-[#211407] text-[#fcd34d]'
              }`}
            >
              {result.unifiedAudit.productionReadiness}
            </span>
          </div>

          <div className="grid gap-2 sm:grid-cols-2 text-[11px]">
            <div className="border border-[#241013] bg-[#060609] p-2 space-y-0.5">
              <div className="font-semibold text-white">Security Assessment</div>
              <p className="text-[#d1d5db]">{result.unifiedAudit.overallSecurityAssessment}</p>
            </div>
            <div className="border border-[#241013] bg-[#060609] p-2 space-y-0.5">
              <div className="font-semibold text-white">Production Readiness</div>
              <p className="text-[#d1d5db]">{result.unifiedAudit.productionReadinessReason}</p>
            </div>
          </div>

          <div className="flex flex-wrap gap-3 text-[11px] text-[#9ca3af] tabular-nums">
            <span>Files inspected: <strong className="text-white">{result.unifiedAudit.filesInspectedCount}</strong></span>
            <span>·</span>
            <span>Duplicates removed: <strong className="text-white">{result.unifiedAudit.duplicatesRemoved}</strong></span>
            <span>·</span>
            <span>Parser-skipped: <strong className="text-white">{result.unifiedAudit.filesSkipped.length}</strong></span>
          </div>

          <div className="space-y-1 text-[11px] text-[#d1d5db]">
            <p><span className="font-semibold text-white">False-positive note:</span> {result.unifiedAudit.falsePositiveAssessment}</p>
            <p><span className="font-semibold text-white">Fix readiness:</span> {result.unifiedAudit.fixReadinessNote}</p>
          </div>

          <div className="grid gap-2 sm:grid-cols-2 text-[11px]">
            <div className="border border-[#1f7a44]/50 bg-[#06120b] p-2">
              <div className="font-semibold text-[#86efac]">Completed Checks ({result.unifiedAudit.categoriesCompleted.length})</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[#d1fae5]">
                {result.unifiedAudit.categoriesCompleted.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
            <div className="border border-[#4a2b12] bg-[#140d07] p-2">
              <div className="font-semibold text-[#fcd34d]">Unavailable / Out of Scope ({result.unifiedAudit.categoriesUnavailable.length})</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[#e5e7eb]">
                {result.unifiedAudit.categoriesUnavailable.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          </div>

          {result.unifiedAudit.filesSkipped.length > 0 && (
            <details className="text-[10px] text-[#9ca3af]">
              <summary className="cursor-pointer hover:text-white">
                View {result.unifiedAudit.filesSkipped.length} file(s) without dedicated local syntax parser
              </summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {result.unifiedAudit.filesSkipped.map((f, idx) => (
                  <li key={idx}>
                    <span className="font-mono text-[#e5e7eb]">{f.path}</span> — {f.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}

      {/* Fix Validation Report (10-part upgrade) */}
      {fv && (
        <section
          aria-label="Fix Validation Report"
          className={`space-y-3 p-3 ${
            fv.finalFixConfidence === 'VERIFIED'
              ? 'cyber-card-border-green'
              : fv.finalFixConfidence === 'FAILED'
              ? 'border border-[#b91c1c] bg-[#140709]'
              : 'border border-[#7c2d12] bg-[#0f0a07]'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2b1215] pb-2">
            <div className="flex items-center gap-2 font-display text-sm font-bold text-white">
              <ShieldCheck
                className={`h-4 w-4 ${
                  fv.finalFixConfidence === 'VERIFIED'
                    ? 'text-[#22c55e]'
                    : fv.finalFixConfidence === 'FAILED'
                    ? 'text-[#ff2e3d]'
                    : 'text-[#f5b971]'
                }`}
                aria-hidden="true"
              />
              Fix Validation Report
            </div>

            <span
              data-testid="fix-confidence-badge"
              className={`inline-flex items-center gap-1 border px-2.5 py-0.5 font-display text-[11px] font-bold tracking-wider ${confidenceBadgeStyle(
                fv.finalFixConfidence
              )}`}
            >
              {fv.finalFixConfidence === 'VERIFIED' ? (
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              ) : fv.finalFixConfidence === 'FAILED' ? (
                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
              ) : fv.finalFixConfidence === 'PARTIALLY VERIFIED' ? (
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {fv.finalFixConfidence}
            </span>
          </div>

          <p className="text-[#e5e7eb] leading-relaxed">{fv.confidenceReason}</p>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#9ca3af] tabular-nums">
            <span>
              Re-Analysis Engine:{' '}
              <span className="text-white">
                {fv.reanalysisEngine === 'ai+static' ? 'AI + Static Parsers' : 'Static Parsers Only'}
              </span>
            </span>
            <span aria-hidden="true">·</span>
            <span>{fv.reanalysisAttempts} re-analysis pass</span>
            <span aria-hidden="true">·</span>
            <span>{fv.repairRetriesUsed} auto-repair retry(s)</span>
          </div>

          {/* 1-4: Before vs After Issue Counters */}
          <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4 tabular-nums">
            <div className="border border-[#3a1216] bg-[#060609] p-2">
              <div className="font-mono text-base font-bold text-[#e5e7eb]">
                {fv.originalIssuesDetected.length}
              </div>
              <div className="text-[10px] text-[#9ca3af]">1. Original Issues Detected</div>
            </div>
            <div className="border border-[#1f7a44] bg-[#06140c] p-2">
              <div className="font-mono text-base font-bold text-[#22c55e]">
                {fv.issuesResolved.length}
              </div>
              <div className="text-[10px] text-[#86efac]">2. Issues Resolved</div>
            </div>
            <div className="border border-[#5e1118] bg-[#140709] p-2">
              <div className="font-mono text-base font-bold text-[#f5b971]">
                {fv.issuesRemaining.length}
              </div>
              <div className="text-[10px] text-[#fcd34d]">3. Still Remaining</div>
            </div>
            <div className="border border-[#5e1118] bg-[#140709] p-2">
              <div className="font-mono text-base font-bold text-[#ff4554]">
                {fv.newIssuesIntroduced.length}
              </div>
              <div className="text-[10px] text-[#fca5a5]">4. New Introduced</div>
            </div>
          </div>

          {fv.issuesResolved.length > 0 && (
            <div className="border border-[#1f7a44] bg-[#06140c] p-2.5 space-y-1">
              <div className="text-[11px] font-semibold text-[#86efac]">
                Issues Successfully Resolved ({fv.issuesResolved.length})
              </div>
              <ul className="list-disc pl-4 text-[11px] text-[#d1fae5] space-y-0.5">
                {fv.issuesResolved.slice(0, 6).map((item, idx) => (
                  <li key={idx}>
                    <span className="font-mono text-[#86efac]">{item.fileName}{item.lineNumber ? `:${item.lineNumber}` : ''}</span> — {item.title}
                  </li>
                ))}
                {fv.issuesResolved.length > 6 && (
                  <li className="text-[#86efac]/80">…and {fv.issuesResolved.length - 6} more resolved issue(s).</li>
                )}
              </ul>
            </div>
          )}

          {fv.issuesRemaining.length > 0 && (
            <div className="border border-[#7c2d12] bg-[#160d07] p-2.5 space-y-1">
              <div className="text-[11px] font-semibold text-[#fcd34d]">
                Issues Still Remaining ({fv.issuesRemaining.length})
              </div>
              <ul className="list-disc pl-4 text-[11px] text-[#e5e7eb] space-y-0.5">
                {fv.issuesRemaining.slice(0, 6).map((item, idx) => (
                  <li key={idx}>
                    <span className="font-mono text-[#fca5a5]">{item.fileName}{item.lineNumber ? `:${item.lineNumber}` : ''}</span> — {item.title}
                  </li>
                ))}
                {fv.issuesRemaining.length > 6 && (
                  <li className="text-[#fcd34d]/80">…and {fv.issuesRemaining.length - 6} more remaining issue(s).</li>
                )}
              </ul>
            </div>
          )}

          {fv.newIssuesIntroduced.length > 0 && (
            <div className="border border-[#991b1b] bg-[#21090d] p-2.5 space-y-1">
              <div className="text-[11px] font-semibold text-[#fca5a5]">
                New Issues Introduced ({fv.newIssuesIntroduced.length})
              </div>
              <ul className="list-disc pl-4 text-[11px] text-[#fecaca] space-y-0.5">
                {fv.newIssuesIntroduced.slice(0, 6).map((item, idx) => (
                  <li key={idx}>
                    <span className="font-mono">{item.fileName}{item.lineNumber ? `:${item.lineNumber}` : ''}</span> — {item.title}
                  </li>
                ))}
                {fv.newIssuesIntroduced.length > 6 && (
                  <li className="text-[#fca5a5]/80">…and {fv.newIssuesIntroduced.length - 6} more new issue(s).</li>
                )}
              </ul>
            </div>
          )}

          {/* 5: Code Integrity Status */}
          <div className="border border-[#2b1215] bg-[#060609] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-white">5. Code Integrity Status</span>
              <span
                className={`font-mono text-[10px] font-bold uppercase ${
                  fv.codeIntegrityStatus.status === 'passed'
                    ? 'text-[#22c55e]'
                    : fv.codeIntegrityStatus.status === 'failed'
                    ? 'text-[#ff4554]'
                    : 'text-[#f5b971]'
                }`}
              >
                {fv.codeIntegrityStatus.status}
              </span>
            </div>
            <p className="text-[11px] text-[#d1d5db]">{fv.codeIntegrityStatus.summary}</p>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {fv.codeIntegrityStatus.checks.map((chk, idx) => (
                <div key={idx} className="border border-[#241013] bg-[#0a080a] p-2 text-[11px]">
                  <div className="flex items-center justify-between gap-1 font-medium text-white">
                    <span>{chk.name}</span>
                    <span
                      className={
                        chk.status === 'passed'
                          ? 'text-[#22c55e]'
                          : chk.status === 'failed'
                          ? 'text-[#ff4554]'
                          : 'text-[#f5b971]'
                      }
                    >
                      {chk.status.toUpperCase()}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[#9ca3af]">{chk.detail}</p>
                </div>
              ))}
            </div>
          </div>

          {/* 6: Security Validation Status */}
          <div className="border border-[#2b1215] bg-[#060609] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-white">6. Security Validation Status</span>
              <span
                className={`font-mono text-[10px] font-bold uppercase ${
                  fv.securityValidationStatus.status === 'passed'
                    ? 'text-[#22c55e]'
                    : fv.securityValidationStatus.status === 'failed'
                    ? 'text-[#ff4554]'
                    : 'text-[#f5b971]'
                }`}
              >
                {fv.securityValidationStatus.status}
              </span>
            </div>
            <p className="text-[11px] text-[#d1d5db]">{fv.securityValidationStatus.summary}</p>
            {fv.securityValidationStatus.warnings.length > 0 && (
              <ul className="list-disc pl-4 text-[11px] text-[#fca5a5] space-y-0.5">
                {fv.securityValidationStatus.warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            )}
            {fv.securityValidationStatus.checks.length > 0 && (
              <details className="pt-1 text-[10px] text-[#9ca3af]">
                <summary className="cursor-pointer hover:text-white">
                  View {fv.securityValidationStatus.checks.length} security &amp; financial rules checked
                </summary>
                <ul className="mt-1 list-disc pl-4 space-y-0.5">
                  {fv.securityValidationStatus.checks.map((c, idx) => (
                    <li key={idx}>{c}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>

          {/* 7: Runtime Tests Actually Performed */}
          <div className="border border-[#2b1215] bg-[#060609] p-2.5 space-y-1.5">
            <div className="flex items-center gap-1.5 font-semibold text-white">
              <Terminal className="h-3.5 w-3.5 text-[#ff2e3d]" aria-hidden="true" />
              7. Runtime Tests Actually Performed
            </div>
            <p className="text-[11px] text-[#d1d5db]">{fv.runtimeTestsPerformed.summary}</p>
            <div className="space-y-1">
              {fv.runtimeTestsPerformed.tests.map((rt, idx) => (
                <div key={idx} className="border border-[#241013] bg-[#0a080a] p-1.5 text-[11px]">
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-mono text-white truncate">{rt.filePath}</span>
                    <span
                      className={`font-mono text-[10px] font-bold uppercase ${
                        rt.status === 'passed'
                          ? 'text-[#22c55e]'
                          : rt.status === 'failed'
                          ? 'text-[#ff4554]'
                          : 'text-[#f5b971]'
                      }`}
                    >
                      {rt.status}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[#9ca3af]">{rt.details}</p>
                </div>
              ))}
            </div>
          </div>

          {/* 8 & 9: Static Analysis Results & Original Behavior Preservation */}
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="border border-[#2b1215] bg-[#060609] p-2.5 space-y-1.5">
              <div className="font-semibold text-white">8. Static Analysis Results</div>
              <div className="text-[11px] text-[#d1d5db] tabular-nums space-y-1">
                <p>
                  Syntax parsing: <span className="text-[#22c55e]">{fv.staticAnalysisResults.syntaxPassedCount} passed</span>
                  {' · '}
                  <span className={fv.staticAnalysisResults.syntaxFailedCount > 0 ? 'text-[#ff4554]' : 'text-[#9ca3af]'}>
                    {fv.staticAnalysisResults.syntaxFailedCount} failed
                  </span>
                  {' · '}
                  <span>{fv.staticAnalysisResults.syntaxUnsupportedCount} unsupported</span>
                </p>
                <p>
                  Static rule findings: {fv.staticAnalysisResults.originalStaticCount} before -&gt; {fv.staticAnalysisResults.correctedStaticCount} after fix
                </p>
              </div>
            </div>

            <div className="border border-[#2b1215] bg-[#060609] p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-white">9. Original Behavior Preservation</span>
                <span
                  className={`font-mono text-[10px] font-bold uppercase ${
                    fv.originalBehaviorPreservation.status === 'preserved' ||
                    fv.originalBehaviorPreservation.status === 'modified-safely'
                      ? 'text-[#22c55e]'
                      : 'text-[#ff4554]'
                  }`}
                >
                  {fv.originalBehaviorPreservation.status}
                </span>
              </div>
              <p className="text-[11px] text-[#9ca3af]">{fv.originalBehaviorPreservation.summary}</p>
              {fv.originalBehaviorPreservation.missingFunctions.length > 0 && (
                <p className="text-[11px] text-[#fca5a5]">
                  Missing: {fv.originalBehaviorPreservation.missingFunctions.join(', ')}
                </p>
              )}
              {fv.originalBehaviorPreservation.signatureChanges.length > 0 && (
                <ul className="list-disc pl-4 text-[11px] text-[#fcd34d]">
                  {fv.originalBehaviorPreservation.signatureChanges.map((sc, i) => (
                    <li key={i}>
                      {sc.filePath}: {sc.original} -&gt; {sc.corrected}
                    </li>
                  ))}
                </ul>
              )}
              {fv.originalBehaviorPreservation.dependencyChanges.length > 0 && (
                <ul className="list-disc pl-4 text-[10px] text-[#9ca3af]">
                  {fv.originalBehaviorPreservation.dependencyChanges.map((dc, i) => (
                    <li key={i}>
                      {dc.filePath} deps: {dc.removed.length > 0 ? `-${dc.removed.join(', -')}` : ''}{' '}
                      {dc.added.length > 0 ? `+${dc.added.join(', +')}` : ''}
                    </li>
                  ))}
                </ul>
              )}
              {fv.originalBehaviorPreservation.notes.length > 0 && (
                <ul className="list-disc pl-4 text-[11px] text-[#fcd34d]">
                  {fv.originalBehaviorPreservation.notes.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* 10: Final Fix Confidence */}
          <div className="flex flex-wrap items-center justify-between gap-2 border border-[#2b1215] bg-[#060609] px-2.5 py-2 text-[11px]">
            <span className="font-semibold text-white">10. Final Fix Confidence</span>
            <span className="font-mono font-bold text-white">{fv.finalFixConfidence}</span>
          </div>
        </section>
      )}

      {/* Before & After Comparison after Run Again */}
      {result.comparison && (
        <section className="cyber-card-border-green space-y-2 p-3">
          <div className="flex items-center gap-2 font-display text-sm font-bold text-[#22c55e]">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            Before &amp; After Comparison (Run Again)
          </div>
          <div className="grid grid-cols-3 gap-2 text-center tabular-nums">
            <div className="border border-[#1f7a44] bg-[#06140c] p-2">
              <div className="font-mono text-lg font-bold text-[#22c55e]">
                {result.comparison.fixedIssues.length}
              </div>
              <div className="text-[10px] text-[#86efac]">Fixed</div>
            </div>
            <div className="border border-[#5e1118] bg-[#16070a] p-2">
              <div className="font-mono text-lg font-bold text-[#f5b971]">
                {result.comparison.remainingIssues.length}
              </div>
              <div className="text-[10px] text-[#fcd34d]">Remaining</div>
            </div>
            <div className="border border-[#5e1118] bg-[#16070a] p-2">
              <div className="font-mono text-lg font-bold text-[#ff4554]">
                {result.comparison.newIssues.length}
              </div>
              <div className="text-[10px] text-[#fca5a5]">New Issues</div>
            </div>
          </div>
          {result.comparison.verifiedSyntaxFiles.length > 0 && (
            <p className="text-[11px] text-[#86efac]">
              Syntax-checked files: {result.comparison.verifiedSyntaxFiles.join(', ')}
            </p>
          )}
        </section>
      )}

      {/* Metrics & Export */}
      {metrics && (
        <section className="border border-[#3a1216] bg-[#0a0708] p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-display text-sm font-bold text-white">Executive Summary</div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => downloadTextFile(formatReportMarkdown(result), `code-analyzer-report.md`, 'text/markdown')}
                className="inline-flex items-center gap-1 border border-[#5e1118] bg-[#140709] px-2 py-1 text-[11px] text-white hover:border-[#ff2e3d]"
              >
                <Download className="h-3 w-3" aria-hidden="true" />
                Markdown
              </button>
              <button
                type="button"
                onClick={() => downloadTextFile(JSON.stringify(result, null, 2), `code-analyzer-report.json`, 'application/json')}
                className="inline-flex items-center gap-1 border border-[#5e1118] bg-[#140709] px-2 py-1 text-[11px] text-white hover:border-[#ff2e3d]"
              >
                <Download className="h-3 w-3" aria-hidden="true" />
                JSON
              </button>
            </div>
          </div>

          <p className="text-[#d1d5db] leading-relaxed">{result.summary}</p>

          <div className="grid grid-cols-2 gap-2 pt-1 sm:grid-cols-5 tabular-nums text-center">
            <div className="border border-[#3a1216] bg-[#050507] p-2">
              <div className="font-mono text-base font-bold text-[#ff2e3d]">{metrics.critical}</div>
              <div className="text-[10px] text-[#9ca3af]">Critical</div>
            </div>
            <div className="border border-[#3a1216] bg-[#050507] p-2">
              <div className="font-mono text-base font-bold text-[#ff6b57]">{metrics.high}</div>
              <div className="text-[10px] text-[#9ca3af]">High</div>
            </div>
            <div className="border border-[#3a1216] bg-[#050507] p-2">
              <div className="font-mono text-base font-bold text-[#f5b971]">{metrics.medium}</div>
              <div className="text-[10px] text-[#9ca3af]">Medium</div>
            </div>
            <div className="border border-[#3a1216] bg-[#050507] p-2">
              <div className="font-mono text-base font-bold text-[#d1d5db]">{metrics.low}</div>
              <div className="text-[10px] text-[#9ca3af]">Low</div>
            </div>
            <div className="border border-[#3a1216] bg-[#050507] p-2">
              <div className="font-mono text-base font-bold text-[#9ca3af]">{metrics.informational}</div>
              <div className="text-[10px] text-[#9ca3af]">Info</div>
            </div>
          </div>
        </section>
      )}

      {/* Security Highlights */}
      {result.securityHighlights.length > 0 && (
        <section className="border border-[#5e1118] bg-[#140709] p-3 space-y-1.5">
          <div className="flex items-center gap-1.5 font-display text-xs font-bold text-[#ff4554]">
            <ShieldAlert className="h-4 w-4" aria-hidden="true" />
            Security Audit Highlights
          </div>
          <ul className="list-disc space-y-1 pl-4 text-[#e5e7eb]">
            {result.securityHighlights.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        </section>
      )}

      {/* Optimization Highlights */}
      {result.performanceHighlights.length > 0 && (
        <section className="border border-[#3a1216] bg-[#0a0708] p-3 space-y-1.5">
          <div className="flex items-center gap-1.5 font-display text-xs font-bold text-[#f5b971]">
            <TrendingUp className="h-4 w-4" aria-hidden="true" />
            Optimization Notes
          </div>
          <ul className="list-disc space-y-1 pl-4 text-[#d1d5db]">
            {result.performanceHighlights.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        </section>
      )}

      {/* Cross-File Dependencies */}
      {result.projectGraph && (
        <section className="border border-[#3a1216] bg-[#0a0708] p-3 space-y-1.5">
          <div className="flex items-center gap-1.5 font-display text-xs font-bold text-white">
            <GitBranch className="h-4 w-4 text-[#ff2e3d]" aria-hidden="true" />
            Project Dependencies &amp; Graph
          </div>
          <div className="flex flex-wrap gap-3 text-[11px] text-[#9ca3af] tabular-nums">
            <span>{result.projectGraph.edges.length} imports</span>
            <span>·</span>
            <span>{result.projectGraph.externalPackages.length} packages</span>
            <span>·</span>
            <span className={result.projectGraph.unresolvedImports.length > 0 ? 'text-[#f5b971]' : ''}>
              {result.projectGraph.unresolvedImports.length} unresolved
            </span>
            <span>·</span>
            <span className={result.projectGraph.circularDependencies.length > 0 ? 'text-[#ff4554]' : ''}>
              {result.projectGraph.circularDependencies.length} cycle(s)
            </span>
          </div>
          {result.projectGraph.unresolvedImports.length > 0 && (
            <div className="pt-1 text-[11px]">
              <div className="font-semibold text-[#fcd34d]">Unresolved Local Imports</div>
              <ul className="mt-0.5 list-disc space-y-0.5 pl-4 font-mono text-[10px] text-[#e5e7eb]">
                {result.projectGraph.unresolvedImports.slice(0, 15).map((u, idx) => (
                  <li key={idx}>
                    {u.fromFile}:{u.line} -&gt; {u.specifier}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {result.projectGraph.circularDependencies.length > 0 && (
            <div className="pt-1 text-[11px]">
              <div className="font-semibold text-[#fca5a5]">Circular Dependencies</div>
              <ul className="mt-0.5 list-disc space-y-0.5 pl-4 font-mono text-[10px] text-[#fecaca]">
                {result.projectGraph.circularDependencies.slice(0, 10).map((cycle, idx) => (
                  <li key={idx}>{cycle.join(' -> ')}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {/* Testing & Verification Honesty Status */}
      <section className="border border-[#3a1216] bg-[#0a0708] p-3 space-y-2">
        <div className="flex items-center gap-1.5 font-display text-xs font-bold text-white">
          <AlertTriangle className="h-4 w-4 text-[#f5b971]" aria-hidden="true" />
          Testing &amp; Verification Status
        </div>
        <p className="text-[#d1d5db]">{result.testingStatus.summary}</p>
        <div className="text-[11px] text-[#9ca3af]">
          Environment: <span className="font-mono text-[#e5e7eb]">{result.testingStatus.environment}</span>
        </div>
        {result.testingStatus.verifiedItems.length > 0 && (
          <div>
            <div className="text-[11px] font-semibold text-[#22c55e]">Verified / Passed Checks</div>
            <ul className="list-disc pl-4 text-[11px] text-[#86efac]">
              {result.testingStatus.verifiedItems.map((v, i) => (
                <li key={i}>{v}</li>
              ))}
            </ul>
          </div>
        )}
        {result.testingStatus.suggestedTestCases.length > 0 && (
          <div>
            <div className="text-[11px] font-semibold text-white">Suggested Test Cases</div>
            <ul className="list-disc pl-4 text-[11px] text-[#d1d5db]">
              {result.testingStatus.suggestedTestCases.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="border-t border-[#2b1215] pt-2 text-[11px] text-[#9ca3af]">
          External DB/IO/system code is never executed. Only pure-logic Python/JS snippets without system dependencies execute inside the isolated zero-permission sandbox; all runtime outcomes are distinguished clearly from static analysis.
        </div>
      </section>
    </div>
  );
}
