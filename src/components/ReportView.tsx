import { CheckCircle2, Download, ShieldAlert, TrendingUp, AlertTriangle, GitBranch } from 'lucide-react';
import { computeReportMetrics, formatReportMarkdown } from '../shared/reportUtils';
import type { AnalysisResult } from '../shared/types';
import { downloadTextFile } from '../utils/exportUtils';

interface ReportViewProps {
  result: AnalysisResult | null;
}

export function ReportView({ result }: ReportViewProps) {
  if (!result) {
    return (
      <div className="border border-[#3a1216] bg-[#0a0708] p-6 text-center text-xs text-[#9ca3af]">
        Run Analyze Code, Debug, Security Audit, or Optimize to view the full report, before/after comparison, and dependency graph.
      </div>
    );
  }

  const metrics = computeReportMetrics(result);

  return (
    <div className="space-y-3 text-xs">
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
            <div className="text-[11px] font-semibold text-[#22c55e]">Syntax-Checked</div>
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
          Dynamic execution is disabled on this server for security. AI fixes are clearly labeled <span className="text-[#f5b971]">AI-suggested</span> until checked with static parsers (<span className="text-[#22c55e]">Syntax-checked</span>).
        </div>
      </section>
    </div>
  );
}
