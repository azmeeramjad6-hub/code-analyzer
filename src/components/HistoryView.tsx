import { useMemo, useState } from 'react';
import { History, RotateCcw, Search, Trash2 } from 'lucide-react';
import { computeReportMetrics } from '../shared/reportUtils';
import type { HistoryEntry } from '../shared/types';

interface HistoryViewProps {
  entries: HistoryEntry[];
  onRestore: (entry: HistoryEntry) => void;
  onDelete: (id: string) => void;
  onClearAll: () => void;
}

export function HistoryView({
  entries,
  onRestore,
  onDelete,
  onClearAll,
}: HistoryViewProps) {
  const [query, setQuery] = useState('');
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (entry) =>
        entry.projectLabel.toLowerCase().includes(q) ||
        entry.mode.toLowerCase().includes(q) ||
        (entry.languages ?? entry.result.languagesDetected).join(' ').toLowerCase().includes(q) ||
        entry.result.summary.toLowerCase().includes(q)
    );
  }, [entries, query]);

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#3a1216] pb-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-white">Analysis History</h2>
          <p className="mt-1 text-xs text-[#9ca3af]">
            Saved reports, applied fixes, and verification statuses ({entries.length} scan{entries.length === 1 ? '' : 's'}).
          </p>
        </div>

        {entries.length > 0 && (
          <div>
            {!confirmClearAll ? (
              <button
                type="button"
                onClick={() => setConfirmClearAll(true)}
                className="border border-[#6e151d] bg-[#160709] px-3 py-1.5 text-xs text-[#fca5a5] hover:border-[#ff2e3d] hover:text-white"
              >
                Clear History
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onClearAll();
                    setConfirmClearAll(false);
                  }}
                  className="bg-[#dc2626] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#b91c1c]"
                >
                  Confirm Delete All
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(false)}
                  className="border border-[#4a1218] px-3 py-1.5 text-xs text-[#d1d5db]"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 text-center">
          <History className="h-9 w-9 text-[#5e1118]" aria-hidden="true" />
          <p className="mt-3 font-display text-base font-semibold text-white">No saved analyses yet</p>
          <p className="mt-1 max-w-md text-xs text-[#9ca3af]">
            Every analysis run on Home is automatically saved here so you can reopen reports, inspect applied fixes, and continue working.
          </p>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <div className="relative max-w-md">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9ca3af]"
              aria-hidden="true"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by project, language, mode, or summary..."
              aria-label="Search analysis history"
              className="w-full border border-[#4a1218] bg-[#0a0a0e] py-2 pl-9 pr-3 text-xs text-white placeholder:text-[#6b7280] focus:border-[#ff2e3d] focus:outline-none"
            />
          </div>

          <div className="cyber-card-border-subtle divide-y divide-[#2b1215]">
            {filtered.length === 0 ? (
              <p className="p-6 text-center text-xs text-[#9ca3af]">No history entries match your search.</p>
            ) : (
              filtered.map((entry) => {
                const metrics = computeReportMetrics(entry.result);
                const langs = entry.languages ?? entry.result.languagesDetected;
                const appliedCount = entry.appliedFixesCount ?? 0;
                const verification =
                  entry.verificationStatus ??
                  (entry.result.testingStatus.verifiedItems.length > 0 ? 'syntax-checked' : 'ai-suggested');
                return (
                  <div
                    key={entry.id}
                    className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-[#14090c]"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono font-semibold text-white">{entry.projectLabel}</span>
                        <span aria-hidden="true" className="text-[#4a1218]">·</span>
                        <span className="capitalize text-[#ff4554]">{entry.mode}</span>
                        {langs.length > 0 && (
                          <>
                            <span aria-hidden="true" className="text-[#4a1218]">·</span>
                            <span className="text-[#d1d5db]">{langs.join(', ')}</span>
                          </>
                        )}
                        <span aria-hidden="true" className="text-[#4a1218]">·</span>
                        <span className="text-[#9ca3af] tabular-nums">
                          {new Date(entry.timestamp).toLocaleString()}
                        </span>
                      </div>
                      <p className="line-clamp-1 text-xs text-[#9ca3af]">{entry.result.summary}</p>
                      {metrics && (
                        <div className="flex flex-wrap items-center gap-2 text-[11px] tabular-nums text-[#d1d5db]">
                          <span>{metrics.totalIssues} finding{metrics.totalIssues === 1 ? '' : 's'}</span>
                          <span aria-hidden="true" className="text-[#4a1218]">·</span>
                          <span className={metrics.critical > 0 ? 'text-[#ff4554]' : ''}>
                            {metrics.critical} critical
                          </span>
                          <span aria-hidden="true" className="text-[#4a1218]">·</span>
                          <span>{metrics.high} high</span>
                          <span aria-hidden="true" className="text-[#4a1218]">·</span>
                          <span>{metrics.medium + metrics.low + metrics.informational} med/low/info</span>
                          {appliedCount > 0 && (
                            <>
                              <span aria-hidden="true" className="text-[#4a1218]">·</span>
                              <span className="text-[#22c55e]">{appliedCount} fix applied</span>
                            </>
                          )}
                          <span aria-hidden="true" className="text-[#4a1218]">·</span>
                          <span className={verification === 'syntax-checked' || verification === 'verified' ? 'text-[#22c55e]' : 'text-[#f5b971]'}>
                            {verification === 'syntax-checked'
                              ? 'Syntax-checked'
                              : verification === 'verified'
                              ? 'Verified'
                              : 'AI-suggested'}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => onRestore(entry)}
                        className="cyber-btn-sm inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        Open
                      </button>

                      {confirmDeleteId === entry.id ? (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              onDelete(entry.id);
                              setConfirmDeleteId(null);
                            }}
                            className="bg-[#dc2626] px-2 py-1.5 text-[11px] font-semibold text-white"
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="border border-[#4a1218] px-2 py-1.5 text-[11px] text-[#d1d5db]"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(entry.id)}
                          aria-label={`Delete history entry for ${entry.projectLabel}`}
                          className="border border-transparent p-1.5 text-[#6b7280] hover:border-[#6e151d] hover:text-[#ff4554]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </main>
  );
}
