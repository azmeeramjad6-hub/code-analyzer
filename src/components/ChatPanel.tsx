import { useRef, useState, useEffect } from 'react';
import { Loader2, Send } from 'lucide-react';
import type { ChatMessage } from '../shared/types';
import { highlightCodeToNodes } from '../utils/highlight';

interface ChatPanelProps {
  messages: ChatMessage[];
  isSending: boolean;
  hasProject: boolean;
  projectSummary: string;
  onSendMessage: (message: string) => void;
  onClearChat: () => void;
}

const QUICK_PROMPTS = [
  'Why is this error happening?',
  'Which file is causing this problem?',
  'Find hidden edge-case bugs',
  'Review the security risks',
  'Explain this code simply',
  'Compare original and corrected code',
];

function renderRichMessage(content: string) {
  const parts = content.split(/(```[\s\S]*?```)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('```') && part.endsWith('```')) {
      const inner = part.slice(3, -3);
      const firstNewline = inner.indexOf('\n');
      const lang = firstNewline > 0 ? inner.slice(0, firstNewline).trim() || 'plaintext' : 'plaintext';
      const code = firstNewline > 0 ? inner.slice(firstNewline + 1) : inner;
      return (
        <pre
          key={idx}
          className="my-2 overflow-x-auto rounded border border-[#1E293B] bg-[#0B0F17] p-3 font-mono text-xs leading-5"
        >
          <code>{highlightCodeToNodes(code, lang)}</code>
        </pre>
      );
    }
    return (
      <div key={idx} className="whitespace-pre-wrap leading-relaxed">
        {part}
      </div>
    );
  });
}

export function ChatPanel({
  messages,
  isSending,
  hasProject,
  projectSummary,
  onSendMessage,
  onClearChat,
}: ChatPanelProps) {
  const [input, setInput] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isSending]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isSending) return;
    onSendMessage(trimmed);
    setInput('');
  };

  return (
    <main className="mx-auto flex h-[calc(100vh-56px)] w-full max-w-4xl flex-col px-4 py-4 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E293B] pb-3">
        <div>
          <h1 className="text-lg font-semibold text-[#F8FAFC]">Engineering Assistant</h1>
          <p className="text-xs text-[#94A3B8]">
            {hasProject
              ? `Context active: ${projectSummary}`
              : 'Load code in the Workbench to ask context-grounded follow-up questions.'}
          </p>
        </div>
        {messages.length > 0 && (
          <button
            type="button"
            onClick={onClearChat}
            className="rounded border border-[#26344B] px-2.5 py-1 text-xs text-[#94A3B8] hover:text-[#F1F5F9]"
          >
            Clear Thread
          </button>
        )}
      </div>

      {/* Messages */}
      <div className="flex-1 space-y-4 overflow-y-auto py-4">
        {messages.length === 0 ? (
          <div className="space-y-4 py-8">
            <p className="text-sm text-[#CBD5E1]">
              Ask follow-up questions about your active project files, stack traces, detected bugs, or proposed repairs.
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {QUICK_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => onSendMessage(prompt)}
                  disabled={isSending}
                  className="rounded-md border border-[#223047] bg-[#101622] px-3 py-2.5 text-left text-xs text-[#CBD5E1] transition-colors hover:border-[#3B82F6]/60 hover:text-white disabled:opacity-50"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`rounded-lg border px-4 py-3 text-sm ${
                msg.role === 'user'
                  ? 'ml-auto max-w-[85%] border-[#1E3A5F] bg-[#122038] text-[#F1F5F9]'
                  : 'mr-auto max-w-[92%] border-[#1E293B] bg-[#101622] text-[#E2E8F0]'
              }`}
            >
              <div className="mb-1 text-[11px] font-medium text-[#94A3B8]">
                {msg.role === 'user' ? 'You' : 'OmniScope'}
                <span aria-hidden="true"> · </span>
                <span className="tabular-nums">
                  {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
              <div className="text-xs sm:text-sm">{renderRichMessage(msg.content)}</div>
            </div>
          ))
        )}

        {isSending && (
          <div className="mr-auto inline-flex items-center gap-2 rounded-lg border border-[#1E293B] bg-[#101622] px-4 py-3 text-xs text-[#CBD5E1]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#60A5FA]" aria-hidden="true" />
            Inspecting project context...
          </div>
        )}
        <div ref={endRef} />
      </div>

      {/* Composer */}
      <form onSubmit={handleSubmit} className="flex items-end gap-2 border-t border-[#1E293B] pt-3">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleSubmit(e);
            }
          }}
          placeholder="Ask about an error, function, vulnerability, or diff..."
          aria-label="Follow-up question"
          rows={2}
          className="flex-1 resize-none rounded-md border border-[#26344B] bg-[#0F1522] px-3 py-2 text-sm text-[#F1F5F9] placeholder:text-[#64748B] focus:border-[#3B82F6] focus:outline-none"
        />
        <button
          type="submit"
          disabled={!input.trim() || isSending}
          className="inline-flex h-10 items-center gap-1.5 rounded-md bg-[#2563EB] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <Send className="h-3.5 w-3.5" aria-hidden="true" />
          Send
        </button>
      </form>
    </main>
  );
}
