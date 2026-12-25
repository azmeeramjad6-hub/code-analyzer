import { useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, Loader2, Search, Send, Trash2, X } from 'lucide-react';
import type { AnalysisResult, ProjectFile } from '../shared/types';
import { authFetch } from '../utils/authClient';
import { copyTextSafe } from '../utils/exportUtils';

interface QaEntry {
  id: string;
  question: string;
  answer: string;
  error?: boolean;
}

interface CodeAskBarProps {
  files: ProjectFile[];
  errorLog: string;
  analysisResult: AnalysisResult | null;
  modelOverride?: string;
}

const STARTER_PROMPTS = [
  'Explain root cause',
  'Why is fix unverified?',
  'List security risks',
  'How do I test this?',
];

function renderInlineFormatted(text: string): React.ReactNode[] {
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return (
        <strong key={i} className="font-semibold text-white">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code key={i} className="bg-[#1b0c10] px-1 py-0.5 font-mono text-[10px] text-[#fca5a5]">
          {tok.slice(1, -1)}
        </code>
      );
    }
    return <span key={i}>{tok}</span>;
  });
}

function renderAnswerBlocks(answer: string): React.ReactNode {
  const segments = answer.split(/(```[\s\S]*?```)/g);
  return segments.map((seg, idx) => {
    if (seg.startsWith('```') && seg.endsWith('```') && seg.length >= 6) {
      const inner = seg.slice(3, -3).replace(/^[a-zA-Z0-9_+-]*\n/, '');
      return (
        <pre
          key={idx}
          className="my-1 overflow-x-auto border border-[#2b1215] bg-[#040406] p-2 font-mono text-[10px] leading-4 text-[#86efac]"
        >
          <code>{inner.trimEnd()}</code>
        </pre>
      );
    }
    const trimmed = seg.replace(/^\n+|\n+$/g, '');
    if (!trimmed) return null;
    return (
      <p key={idx} className="whitespace-pre-wrap leading-relaxed text-[#d1d5db]">
        {renderInlineFormatted(trimmed)}
      </p>
    );
  });
}

export function CodeAskBar({ files, errorLog, analysisResult, modelOverride }: CodeAskBarProps) {
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<QaEntry[]>([]);
  const [isAsking, setIsAsking] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const buildGraphSummary = (): string => {
    const graph = analysisResult?.projectGraph;
    if (!graph) return '';
    const parts = [
      `${graph.edges.length} internal imports, ${graph.externalPackages.length} external packages, ${graph.unresolvedImports.length} unresolved, ${graph.circularDependencies.length} cycle(s).`,
    ];
    if (graph.unresolvedImports.length > 0) {
      parts.push(
        `Unresolved: ${graph.unresolvedImports
          .slice(0, 12)
          .map((u) => `${u.fromFile}:${u.line} -> ${u.specifier}`)
          .join(', ')}`
      );
    }
    if (graph.circularDependencies.length > 0) {
      parts.push(
        `Cycles: ${graph.circularDependencies
          .slice(0, 6)
          .map((c) => c.join(' -> '))
          .join('; ')}`
      );
    }
    return parts.join('\n').slice(0, 4000);
  };

  const buildFixValidationSummary = (): string => {
    const fv = analysisResult?.fixValidation;
    if (!fv) return '';
    return [
      `Confidence: ${fv.finalFixConfidence} (${fv.confidenceReason})`,
      `Resolved: ${fv.issuesResolved.length}, Remaining: ${fv.issuesRemaining.length}, New: ${fv.newIssuesIntroduced.length}`,
      `Engine: ${fv.reanalysisEngine}, Re-analysis passes: ${fv.reanalysisAttempts}, Repair retries: ${fv.repairRetriesUsed}`,
      `Integrity: ${fv.codeIntegrityStatus.status} — ${fv.codeIntegrityStatus.summary}`,
      `Security: ${fv.securityValidationStatus.status} — ${fv.securityValidationStatus.summary}`,
      `Behavior: ${fv.originalBehaviorPreservation.status} — ${fv.originalBehaviorPreservation.summary}`,
      `Runtime: ${fv.runtimeTestsPerformed.summary}`,
    ]
      .join('\n')
      .slice(0, 4000);
  };

  const askQuestion = async (rawQuestion: string) => {
    const question = rawQuestion.trim();
    if (!question || isAsking) return;

    const history = entries
      .filter((e) => !e.error)
      .slice(-6)
      .flatMap((e) => [
        { role: 'user' as const, content: e.question },
        { role: 'assistant' as const, content: e.answer },
      ]);

    setIsAsking(true);
    setExpanded(true);
    setQuery('');

    try {
      const resp = await authFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: question,
          history,
          files,
          errorLog,
          latestSummary: analysisResult?.summary ?? '',
          latestIssues: (analysisResult?.issues ?? []).slice(0, 60).map((i) => ({
            title: i.title,
            severity: i.severity,
            fileName: i.fileName,
            lineNumber: i.lineNumber ?? null,
            rootCause: i.rootCause,
          })),
          correctedFiles: (analysisResult?.correctedFiles ?? []).map((f) => ({
            path: f.path,
            summary: f.summary,
            content: f.content,
          })),
          fixValidationSummary: buildFixValidationSummary(),
          projectGraphSummary: buildGraphSummary(),
          modelOverride: modelOverride || undefined,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setEntries((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            question,
            answer: data.error || 'Could not get an answer right now.',
            error: true,
          },
        ]);
        return;
      }

      setEntries((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          question,
          answer: String(data.reply ?? '').trim() || 'No response returned.',
        },
      ]);
    } catch (err) {
      setEntries((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          question,
          answer: err instanceof Error ? err.message : 'Network error while asking about code.',
          error: true,
        },
      ]);
    } finally {
      setIsAsking(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void askQuestion(query);
  };

  const handleCopy = async (id: string, text: string) => {
    await copyTextSafe(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
  };

  return (
    <div className="shrink-0 border-b border-[#3a1216] bg-[#0b0608] px-3 py-2">
      <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
        <div className="relative flex min-w-0 flex-1 items-center">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#ff4554]" aria-hidden="true" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Ask anything about your code, bugs, or fixes..."
            aria-label="Ask anything about your code"
            disabled={isAsking}
            className="w-full border border-[#4a1218] bg-[#050507] py-1.5 pl-8 pr-7 text-xs text-white placeholder:text-[#6b7280] focus:border-[#ff2e3d] focus:outline-none disabled:opacity-60"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search query"
              className="absolute right-2 text-[#6b7280] hover:text-white"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        <button
          type="submit"
          disabled={isAsking || !query.trim()}
          className="inline-flex h-[30px] shrink-0 items-center gap-1 border border-[#7a1620] bg-[#2a0a0e] px-2.5 text-[11px] font-semibold text-white hover:border-[#ff2e3d] hover:bg-[#3a0d13] disabled:opacity-45"
        >
          {isAsking ? (
            <Loader2 className="h-3 w-3 animate-spin text-[#ff4554]" aria-hidden="true" />
          ) : (
            <Send className="h-3 w-3 text-[#ff4554]" aria-hidden="true" />
          )}
          Ask
        </button>

        {entries.length > 0 && (
          <>
            <button
              type="button"
              onClick={() => setExpanded((p) => !p)}
              aria-label={expanded ? 'Collapse answers' : 'Expand answers'}
              title={expanded ? 'Collapse answers' : 'Expand answers'}
              className="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center border border-[#3a161a] bg-[#0d0709] text-[#9ca3af] hover:text-white"
            >
              {expanded ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
            </button>
            <button
              type="button"
              onClick={() => setEntries([])}
              aria-label="Clear Q&A thread"
              title="Clear Q&A thread"
              className="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center border border-[#3a161a] bg-[#0d0709] text-[#fca5a5] hover:border-[#ff2e3d] hover:text-white"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </>
        )}
      </form>

      {entries.length === 0 && !isAsking && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {STARTER_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => void askQuestion(prompt)}
              className="border border-[#2e1418] bg-[#070609] px-2 py-0.5 text-[10px] text-[#d1d5db] transition-colors hover:border-[#7a1620] hover:text-white"
            >
              {prompt}
            </button>
          ))}
        </div>
      )}

      {(expanded || isAsking) && (entries.length > 0 || isAsking) && (
        <div className="mt-2 max-h-[210px] space-y-2 overflow-y-auto border-t border-[#241013] pt-2">
          {entries.map((entry) => (
            <div
              key={entry.id}
              className={`border p-2 text-[11px] ${
                entry.error
                  ? 'border-[#7f1d1d] bg-[#1f080b] text-[#fca5a5]'
                  : 'border-[#2e1418] bg-[#060609] text-[#e5e7eb]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <p className="font-semibold text-white">Q: {entry.question}</p>
                {!entry.error && (
                  <button
                    type="button"
                    onClick={() => void handleCopy(entry.id, entry.answer)}
                    title="Copy answer"
                    className="inline-flex shrink-0 items-center gap-1 border border-[#3a161a] px-1.5 py-0.5 text-[10px] text-[#9ca3af] hover:text-white"
                  >
                    {copiedId === entry.id ? (
                      <Check className="h-3 w-3 text-[#22c55e]" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3 w-3" aria-hidden="true" />
                    )}
                    {copiedId === entry.id ? 'Copied' : 'Copy'}
                  </button>
                )}
              </div>
              <div className="mt-1 space-y-1">{renderAnswerBlocks(entry.answer)}</div>
            </div>
          ))}
          {isAsking && (
            <div className="flex items-center gap-2 border border-[#2e1418] bg-[#060609] px-2.5 py-2 text-[11px] text-[#9ca3af]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#ff4554]" aria-hidden="true" />
              Checking active code, findings, and fixes...
            </div>
          )}
        </div>
      )}
    </div>
  );
}
