import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bug,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Wrench,
} from 'lucide-react';
import type { CodeIssue, ConfidenceLevel, IssueSeverity } from '../shared/types';
import { normalizeConfidence, normalizeSeverity } from '../shared/types';
import { highlightCodeToNodes } from '../utils/highlight';

interface IssueListProps {
  issues: CodeIssue[];
  languageLookup: (fileName: string) => string;
  onJumpToLine: (fileName: string, lineNumber: number | null) => void;
  onApplySnippetFix: (issue: CodeIssue) => void;
  onDebugFocus: (issue: CodeIssue) => void;
}

const SEVERITY_RANK: Record<IssueSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  informational: 4,
};

const SEVERITY_LABEL: Record<IssueSeverity, string> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  informational: 'Info',
};

const SEVERITY_COLOR: Record<IssueSeverity, string> = {
  critical: 'text-[#ff2e3d]',
  high: 'text-[#ff6b57]',
  medium: 'text-[#f5b971]',
  low: 'text-[#d1d5db]',
  informational: 'text-[#9ca3af]',
};

export function IssueList({
  issues,
  languageLookup,
  onJumpToLine,
  onApplySnippetFix,
  onDebugFocus,
}: IssueListProps) {
  const [tierFilter, setTierFilter] = useState<'all' | ConfidenceLevel>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | IssueSeverity>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const normalized = useMemo(
    () =>
      issues
        .map((i) => ({
          ...i,
          severity: normalizeSeverity(i.severity),
          confidence: normalizeConfidence(i.confidence),
        }))
        .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]),
    [issues]
  );

  const counts = useMemo(() => {
    let confirmed = 0;
    let possible = 0;
    let recommendation = 0;
    for (const i of normalized) {
      if (i.confidence === 'confirmed') confirmed += 1;
      else if (i.confidence === 'recommendation') recommendation += 1;
      else possible += 1;
    }
    return { confirmed, possible, recommendation };
  }, [normalized]);

  const filtered = useMemo(() => {
    return normalized
      .filter((i) => (tierFilter === 'all' ? true : i.confidence === tierFilter))
      .filter((i) => (severityFilter === 'all' ? true : i.severity === severityFilter));
  }, [normalized, tierFilter, severityFilter]);

  if (normalized.length === 0) {
    return (
      <div className="cyber-card-border-green flex items-center gap-3 p-4">
        <CheckCircle2 className="h-6 w-6 shrink-0 text-[#22c55e]" aria-hidden="true" />
        <div>
          <div className="font-display text-base font-bold text-[#22c55e]">No Errors Found</div>
          <p className="text-xs text-[#d1d5db]">
            Static inspection and AI review reported zero defects in the current code. Note: runtime tests were not executed.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Top Crimson Alert Summary Box matching reference */}
      <div className="border border-[#6e151d] bg-gradient-to-b from-[#2a0a0e]/95 to-[#120608] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-5 w-5 shrink-0 text-[#ff2e3d]" aria-hidden="true" />
            <span className="font-display text-lg font-bold text-[#ff2e3d] tabular-nums">
              Found {normalized.length} {normalized.length === 1 ? 'Issue' : 'Issues'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#9ca3af] tabular-nums">
            <span className="text-[#fca5a5]">{counts.confirmed} Confirmed</span>
            <span aria-hidden="true">·</span>
            <span>{counts.possible} Possible</span>
            <span aria-hidden="true">·</span>
            <span>{counts.recommendation} Advisory</span>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#421317] pt-2">
          <div className="flex flex-wrap items-center gap-1 text-[11px]">
            {(
              [
                ['all', 'All'],
                ['confirmed', 'Confirmed'],
                ['possible', 'Possible'],
                ['recommendation', 'Recommendations'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTierFilter(key)}
                className={`px-2 py-0.5 font-medium transition-colors whitespace-nowrap ${
                  tierFilter === key
                    ? 'border border-[#b91c1c] bg-[#360c11] text-white'
                    : 'border border-transparent text-[#9ca3af] hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <select
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value as 'all' | IssueSeverity)}
            aria-label="Filter by severity"
            className="border border-[#4a1218] bg-[#080506] px-2 py-0.5 text-[11px] text-[#d1d5db] focus:border-[#ff2e3d] focus:outline-none"
          >
            <option value="all">All Severities</option>
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
            <option value="informational">Informational</option>
          </select>
        </div>
      </div>

      {/* Numbered Findings List matching reference layout */}
      <div className="divide-y divide-[#2b1215] border border-[#3a1216] bg-[#0b0708]">
        {filtered.length === 0 ? (
          <p className="p-4 text-xs text-[#9ca3af]">No findings match the selected filter.</p>
        ) : (
          filtered.map((issue, idx) => {
            const expanded = expandedId === issue.id;
            const lang = languageLookup(issue.fileName);
            const fixPreview = issue.correctedCode
              ? issue.correctedCode.split('\n')[0].slice(0, 72)
              : issue.recommendedSolution.slice(0, 78);

            return (
              <div key={issue.id} className="transition-colors hover:bg-[#13080b]">
                <button
                  type="button"
                  onClick={() => setExpandedId(expanded ? null : issue.id)}
                  aria-expanded={expanded}
                  className="flex w-full items-start justify-between gap-2 px-3.5 py-2.5 text-left"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
                      <span className="font-mono font-bold text-[#ff2e3d] tabular-nums">{idx + 1}.</span>
                      <span className={`font-semibold ${SEVERITY_COLOR[issue.severity]}`}>
                        {SEVERITY_LABEL[issue.severity]}:
                      </span>
                      <span className="font-semibold text-white">{issue.title}</span>
                    </div>

                    <div className="pl-5 font-mono text-[11px] text-[#d1d5db]">
                      <span className="text-[#9ca3af]">Line:</span>{' '}
                      <span className="tabular-nums text-white">{issue.lineNumber ?? '—'}</span>
                      <span className="mx-1.5 text-[#5e1118]">|</span>
                      <span className="text-[#9ca3af]">File:</span>{' '}
                      <span className="text-[#fca5a5]">{issue.fileName}</span>
                      <span className="mx-1.5 text-[#5e1118]">|</span>
                      <span className="capitalize text-[#9ca3af]">{issue.category}</span>
                      {issue.applied && (
                        <>
                          <span className="mx-1.5 text-[#5e1118]">|</span>
                          <span className="font-semibold text-[#22c55e]">Applied</span>
                        </>
                      )}
                    </div>

                    {issue.problematicCode && !expanded && (
                      <div className="truncate pl-5 font-mono text-[11px] text-[#9ca3af]">
                        Issue: <span className="text-[#e5e7eb]">{issue.problematicCode.split('\n')[0]}</span>
                      </div>
                    )}

                    <div className="truncate pl-5 text-[11px] text-[#d1d5db]">
                      <span className="font-semibold text-white">Fix:</span>{' '}
                      <span className="text-[#9ca3af]">{fixPreview}</span>
                    </div>
                  </div>

                  {expanded ? (
                    <ChevronDown className="mt-1 h-4 w-4 shrink-0 text-[#ff2e3d]" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-[#6b7280]" aria-hidden="true" />
                  )}
                </button>

                {expanded && (
                  <div className="space-y-2.5 border-t border-[#2b1215] bg-[#060507] px-4 py-3 text-xs leading-relaxed">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#9ca3af]">
                      <span className="capitalize text-white">{issue.confidence}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Verification:{' '}
                        <span className={issue.verificationState === 'syntax-checked' || issue.verificationState === 'verified' ? 'text-[#22c55e]' : 'text-[#f5b971]'}>
                          {issue.verificationState === 'syntax-checked'
                            ? 'Syntax-checked'
                            : issue.verificationState === 'verified'
                            ? 'Verified'
                            : 'AI-suggested'}
                        </span>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{issue.source === 'static-rule' ? 'Static Rule' : 'AI Engine'}</span>
                    </div>

                    <div>
                      <span className="font-semibold text-[#fca5a5]">Root Cause: </span>
                      <span className="text-[#e5e7eb]">{issue.rootCause}</span>
                    </div>
                    <div>
                      <span className="font-semibold text-[#9ca3af]">Why It Occurs: </span>
                      <span className="text-[#d1d5db]">{issue.explanation}</span>
                    </div>
                    {issue.failureSequence && (
                      <div>
                        <span className="font-semibold text-[#f5b971]">Failure Sequence: </span>
                        <span className="text-[#d1d5db]">{issue.failureSequence}</span>
                      </div>
                    )}
                    {issue.downstreamImpact && (
                      <div>
                        <span className="font-semibold text-[#f5b971]">After Fixing Watch For: </span>
                        <span className="text-[#d1d5db]">{issue.downstreamImpact}</span>
                      </div>
                    )}
                    <div>
                      <span className="font-semibold text-white">Recommended Solution: </span>
                      <span className="text-[#d1d5db]">{issue.recommendedSolution}</span>
                    </div>

                    {issue.problematicCode && (
                      <pre className="overflow-x-auto border border-[#5e1118] bg-[#16070a] p-2.5 font-mono text-[11px] leading-5">
                        <code>{highlightCodeToNodes(issue.problematicCode, lang)}</code>
                      </pre>
                    )}

                    {issue.correctedCode && (
                      <pre className="overflow-x-auto border border-[#1f7a44] bg-[#07150d] p-2.5 font-mono text-[11px] leading-5">
                        <code>{highlightCodeToNodes(issue.correctedCode, lang)}</code>
                      </pre>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => onJumpToLine(issue.fileName, issue.lineNumber)}
                        className="border border-[#4a1218] bg-[#14080a] px-2.5 py-1 text-[11px] font-medium text-white hover:border-[#ff2e3d]"
                      >
                        Jump to Line
                      </button>
                      <button
                        type="button"
                        onClick={() => onDebugFocus(issue)}
                        className="inline-flex items-center gap-1 border border-[#5e1118] bg-[#1a080b] px-2.5 py-1 text-[11px] font-medium text-[#fca5a5] hover:border-[#ff2e3d] hover:text-white"
                      >
                        <Bug className="h-3 w-3" aria-hidden="true" />
                        Debug Root Cause
                      </button>
                      {issue.problematicCode && issue.correctedCode && (
                        <button
                          type="button"
                          onClick={() => onApplySnippetFix(issue)}
                          className="inline-flex items-center gap-1 bg-[#16a34a] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#15803d]"
                        >
                          <Wrench className="h-3 w-3" aria-hidden="true" />
                          Apply Fix
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
