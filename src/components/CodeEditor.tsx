import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Download,
  FilePlus2,
  FolderOpen,
  FolderUp,
  Loader2,
  Maximize2,
  Minimize2,
  Plus,
  Redo2,
  Replace,
  RotateCcw,
  Search,
  Sparkles,
  TerminalSquare,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { SUPPORTED_LANGUAGES } from '../shared/languageDetect';
import { computeNextLineIndent, detectFoldRanges, formatCodeSimple } from '../shared/editorUtils';
import { SAMPLE_PROJECTS } from '../shared/samples';
import type { AppSettings, ProjectFile } from '../shared/types';
import { highlightCodeToNodes } from '../utils/highlight';
import { copyTextSafe, downloadTextFile } from '../utils/exportUtils';

interface CodeEditorProps {
  files: ProjectFile[];
  activeFile: ProjectFile | null;
  highlightedLine: number | null;
  issueLines: Set<number>;
  errorLog: string;
  statusLabel: string;
  isBusy: boolean;
  isFullscreen: boolean;
  settings: AppSettings;
  canUndo: boolean;
  canRedo: boolean;
  onSelectFile: (id: string) => void;
  onCloseFile: (id: string) => void;
  onNewFile: () => void;
  onChangeContent: (content: string) => void;
  onChangeLanguage: (language: string) => void;
  onChangeErrorLog: (value: string) => void;
  onRevertFile: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onBeforeBulkEdit?: () => void;
  onUploadFiles: (list: FileList) => void;
  onUploadZip: (file: File) => void;
  onLoadSample: (sampleId: string) => void;
  onClearCode: () => void;
  onToggleFullscreen: () => void;
}

export function CodeEditor({
  files,
  activeFile,
  highlightedLine,
  issueLines,
  errorLog,
  statusLabel,
  isBusy,
  isFullscreen,
  settings,
  canUndo,
  canRedo,
  onSelectFile,
  onCloseFile,
  onNewFile,
  onChangeContent,
  onChangeLanguage,
  onChangeErrorLog,
  onRevertFile,
  onUndo,
  onRedo,
  onBeforeBulkEdit,
  onUploadFiles,
  onUploadZip,
  onLoadSample,
  onClearCode,
  onToggleFullscreen,
}: CodeEditorProps) {
  const [copied, setCopied] = useState(false);
  const [cursorPos, setCursorPos] = useState({ line: 1, col: 1 });
  const [showSearch, setShowSearch] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [replaceQuery, setReplaceQuery] = useState('');
  const [searchMessage, setSearchMessage] = useState<string | null>(null);
  const [showErrorLog, setShowErrorLog] = useState(false);
  const [foldedStarts, setFoldedStarts] = useState<Set<number>>(new Set());

  const preRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const openFileInputRef = useRef<HTMLInputElement>(null);
  const multiFileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const lineHeightPx = Math.round(settings.editorFontSize * 1.62);

  useEffect(() => {
    setFoldedStarts(new Set());
  }, [activeFile?.id]);

  const rawLines = useMemo(() => (activeFile?.content ?? '').split('\n'), [activeFile?.content]);
  const foldRanges = useMemo(
    () => (activeFile ? detectFoldRanges(activeFile.content, activeFile.language) : []),
    [activeFile?.content, activeFile?.language]
  );

  const foldStartMap = useMemo(() => {
    const map = new Map<number, number>();
    for (const r of foldRanges) {
      map.set(r.startLine, r.endLine);
    }
    return map;
  }, [foldRanges]);

  // Compute hidden lines strictly for read-only fold preview when any fold is active.
  const hiddenLineSet = useMemo(() => {
    const hidden = new Set<number>();
    for (const start of foldedStarts) {
      const end = foldStartMap.get(start);
      if (end && end > start) {
        for (let ln = start + 1; ln <= end; ln += 1) hidden.add(ln);
      }
    }
    return hidden;
  }, [foldedStarts, foldStartMap]);

  const isFoldedActive = hiddenLineSet.size > 0;

  const highlightedNodes = useMemo(
    () => (activeFile ? highlightCodeToNodes(activeFile.content, activeFile.language) : []),
    [activeFile]
  );

  // Sync scroll position
  const handleScroll = () => {
    const el = textareaRef.current;
    if (!el) return;
    if (preRef.current) {
      preRef.current.scrollTop = el.scrollTop;
      preRef.current.scrollLeft = el.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = el.scrollTop;
    }
  };

  // Auto-scroll when jumping to an issue line
  useEffect(() => {
    if (!highlightedLine || !textareaRef.current) return;
    setFoldedStarts(new Set());
    const targetTop = Math.max(0, (highlightedLine - 3) * lineHeightPx);
    textareaRef.current.scrollTop = targetTop;
    if (preRef.current) preRef.current.scrollTop = targetTop;
    if (gutterRef.current) gutterRef.current.scrollTop = targetTop;
    setCursorPos({ line: highlightedLine, col: 1 });
  }, [highlightedLine, activeFile?.id, lineHeightPx]);

  const updateCursor = (el: HTMLTextAreaElement) => {
    const before = el.value.slice(0, el.selectionStart);
    const parts = before.split('\n');
    setCursorPos({ line: parts.length, col: parts[parts.length - 1].length + 1 });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!activeFile) return;

    // Ctrl/Cmd shortcuts
    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === 'f' || k === 'h') {
        e.preventDefault();
        setShowSearch(true);
        return;
      }
      // Let browser native undo/redo handle character typing inside the focused textarea.
      // App-level Undo/Redo buttons restore full workspace snapshots (clear/apply/format/replace).
    }

    const target = e.currentTarget;
    const start = target.selectionStart;
    const end = target.selectionEnd;

    if (e.key === 'Tab') {
      e.preventDefault();
      const unit = ' '.repeat(settings.tabSize);
      if (e.shiftKey) {
        const lineStart = activeFile.content.lastIndexOf('\n', start - 1) + 1;
        const linePrefix = activeFile.content.slice(lineStart, lineStart + settings.tabSize);
        const spaces = linePrefix.match(/^ +/)?.[0].length ?? 0;
        if (spaces > 0) {
          const next = `${activeFile.content.slice(0, lineStart)}${activeFile.content.slice(lineStart + spaces)}`;
          onChangeContent(next);
          requestAnimationFrame(() => {
            target.selectionStart = Math.max(lineStart, start - spaces);
            target.selectionEnd = Math.max(lineStart, end - spaces);
          });
        }
      } else {
        const next = `${activeFile.content.slice(0, start)}${unit}${activeFile.content.slice(end)}`;
        onChangeContent(next);
        requestAnimationFrame(() => {
          target.selectionStart = start + unit.length;
          target.selectionEnd = start + unit.length;
        });
      }
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      const before = activeFile.content.slice(0, start);
      const indent = computeNextLineIndent(before, activeFile.language, settings.tabSize);
      const insert = `\n${indent}`;
      const next = `${before}${insert}${activeFile.content.slice(end)}`;
      onChangeContent(next);
      requestAnimationFrame(() => {
        target.selectionStart = start + insert.length;
        target.selectionEnd = start + insert.length;
        updateCursor(target);
      });
    }
  };

  const handleFindNext = () => {
    if (!activeFile || !findQuery) return;
    const el = textareaRef.current;
    const startIdx = el ? el.selectionEnd : 0;
    const lower = activeFile.content.toLowerCase();
    const q = findQuery.toLowerCase();
    let idx = lower.indexOf(q, startIdx);
    if (idx === -1) idx = lower.indexOf(q, 0);
    if (idx === -1) {
      setSearchMessage('No matches found');
      return;
    }
    setFoldedStarts(new Set());
    const matches = lower.split(q).length - 1;
    setSearchMessage(`${matches} match${matches === 1 ? '' : 'es'}`);
    if (el) {
      el.focus();
      el.setSelectionRange(idx, idx + findQuery.length);
      updateCursor(el);
    }
  };

  const handleReplaceAll = () => {
    if (!activeFile || !findQuery) return;
    const escaped = findQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'g');
    const count = (activeFile.content.match(regex) ?? []).length;
    if (count === 0) {
      setSearchMessage('No matches to replace');
      return;
    }
    onBeforeBulkEdit?.();
    onChangeContent(activeFile.content.replace(regex, () => replaceQuery));
    setSearchMessage(`Replaced ${count}`);
  };

  const handleFormat = () => {
    if (!activeFile) return;
    onBeforeBulkEdit?.();
    onChangeContent(formatCodeSimple(activeFile.content, activeFile.language, settings.tabSize));
  };

  const handleCopy = async () => {
    if (!activeFile) return;
    await copyTextSafe(activeFile.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const toggleFold = (startLine: number) => {
    setFoldedStarts((prev) => {
      const next = new Set(prev);
      if (next.has(startLine)) next.delete(startLine);
      else next.add(startLine);
      return next;
    });
  };

  const canRevert = Boolean(
    activeFile && activeFile.originalContent !== undefined && activeFile.originalContent !== activeFile.content
  );

  return (
    <section className="cyber-card-border flex h-full min-h-[360px] min-w-0 flex-col overflow-hidden rounded-[6px]">
      {/* Hidden File Inputs */}
      <input
        ref={openFileInputRef}
        type="file"
        className="hidden"
        onChange={(e) => {
          const list = e.target.files;
          if (list && list.length > 0) {
            const first = list[0];
            if (first.name.toLowerCase().endsWith('.zip')) onUploadZip(first);
            else onUploadFiles(list);
          }
          e.target.value = '';
        }}
      />
      <input
        ref={multiFileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const list = e.target.files;
          if (list && list.length > 0) {
            const zipFile = Array.from(list).find((f) => f.name.toLowerCase().endsWith('.zip'));
            if (zipFile && list.length === 1) onUploadZip(zipFile);
            else onUploadFiles(list);
          }
          e.target.value = '';
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          const list = e.target.files;
          if (list && list.length > 0) onUploadFiles(list);
          e.target.value = '';
        }}
      />

      {/* Top Panel Title Row matching reference */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#5e1118] bg-[#140709]/95 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <Code2 className="h-5 w-5 text-[#ff2e3d]" aria-hidden="true" />
          <h2 className="font-display text-lg font-bold tracking-wide text-white whitespace-nowrap">
            Your Code
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => multiFileInputRef.current?.click()}
            className="cyber-btn-sm inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5 text-[#f3f4f6]" aria-hidden="true" />
            Upload Files
          </button>
          <button
            type="button"
            onClick={() => openFileInputRef.current?.click()}
            className="cyber-btn-sm inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap"
          >
            <FolderOpen className="h-3.5 w-3.5 text-[#f3f4f6]" aria-hidden="true" />
            Open File
          </button>
          <button
            type="button"
            onClick={() => folderInputRef.current?.click()}
            title="Upload complete project folder"
            className="cyber-btn-sm cyber-btn-sm-muted hidden items-center gap-1.5 px-2.5 py-1.5 text-xs text-[#d1d5db] hover:text-white sm:inline-flex whitespace-nowrap"
          >
            <FolderUp className="h-3.5 w-3.5" aria-hidden="true" />
            Folder
          </button>
          <button
            type="button"
            onClick={onClearCode}
            disabled={!activeFile || activeFile.content.length === 0 || isBusy}
            title="Clear code in active tab (supports Undo)"
            aria-label="Clear code"
            className="cyber-btn-sm cyber-btn-sm-muted inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-[#fca5a5] hover:text-white disabled:opacity-40 whitespace-nowrap"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Clear
          </button>
        </div>
      </div>

      {/* File Tabs Bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-[#2b1215] bg-[#08080c] px-2 py-1">
        <div className="flex min-w-0 items-center gap-1">
          {files.map((f) => {
            const active = activeFile?.id === f.id;
            return (
              <div
                key={f.id}
                className={`group flex shrink-0 items-center gap-1.5 border px-2.5 py-1 text-[11px] font-mono transition-colors ${
                  active
                    ? 'border-[#b91c1c] bg-[#1e0a0d] text-white'
                    : 'border-transparent bg-transparent text-[#9ca3af] hover:bg-[#14090c] hover:text-white'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectFile(f.id)}
                  className="max-w-[160px] truncate"
                  title={f.path}
                >
                  {f.name}
                </button>
                {files.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onCloseFile(f.id)}
                    aria-label={`Close ${f.name}`}
                    className="text-[#6b7280] hover:text-[#ff4554]"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
          <button
            type="button"
            onClick={onNewFile}
            title="New blank file"
            aria-label="New file"
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center text-[#9ca3af] hover:bg-[#1a0a0d] hover:text-white"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <select
          aria-label="Load sample project"
          defaultValue=""
          onChange={(e) => {
            if (e.target.value) {
              onLoadSample(e.target.value);
              e.target.value = '';
            }
          }}
          className="shrink-0 border border-[#3a161a] bg-[#0a0a0e] px-2 py-1 text-[11px] text-[#d1d5db] focus:border-[#ff2e3d] focus:outline-none"
        >
          <option value="">Load Sample...</option>
          {SAMPLE_PROJECTS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </div>

      {/* Compact Editor Tools Row */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#251013] bg-[#07070a] px-3 py-1 text-[11px]">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
            className="inline-flex items-center gap-1 px-1.5 py-1 text-[#9ca3af] hover:text-white disabled:opacity-35"
          >
            <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            title="Redo (Ctrl+Shift+Z)"
            aria-label="Redo"
            className="inline-flex items-center gap-1 px-1.5 py-1 text-[#9ca3af] hover:text-white disabled:opacity-35"
          >
            <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setShowSearch((p) => !p)}
            title="Find & Replace (Ctrl+F)"
            className={`inline-flex items-center gap-1 px-2 py-1 transition-colors ${
              showSearch ? 'bg-[#2a0c10] text-[#ff4554]' : 'text-[#9ca3af] hover:text-white'
            }`}
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            Find
          </button>
          <button
            type="button"
            onClick={handleFormat}
            disabled={!activeFile}
            title="Format indentation"
            className="inline-flex items-center gap-1 px-2 py-1 text-[#9ca3af] hover:text-white disabled:opacity-35"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            Format
          </button>
          <button
            type="button"
            onClick={() => setShowErrorLog((p) => !p)}
            title="Paste error log or stack trace"
            className={`inline-flex items-center gap-1 px-2 py-1 transition-colors ${
              showErrorLog || errorLog.trim() ? 'bg-[#2a0c10] text-[#fca5a5]' : 'text-[#9ca3af] hover:text-white'
            }`}
          >
            <TerminalSquare className="h-3.5 w-3.5" aria-hidden="true" />
            Error Log
          </button>
          {canRevert && (
            <button
              type="button"
              onClick={onRevertFile}
              className="inline-flex items-center gap-1 border border-[#6e4615] bg-[#1f1608] px-2 py-0.5 text-[#f5b971] hover:text-white"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              Revert Original
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {activeFile && (
            <select
              value={activeFile.language}
              onChange={(e) => onChangeLanguage(e.target.value)}
              aria-label="Language"
              className="border border-[#3a161a] bg-[#0a0a0e] px-2 py-0.5 text-[11px] text-[#d1d5db] focus:border-[#ff2e3d] focus:outline-none"
            >
              {SUPPORTED_LANGUAGES.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={handleCopy}
            disabled={!activeFile}
            title="Copy code"
            className="inline-flex items-center gap-1 px-1.5 py-1 text-[#9ca3af] hover:text-white disabled:opacity-35"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-[#22c55e]" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
          <button
            type="button"
            onClick={() => activeFile && downloadTextFile(activeFile.content, activeFile.name)}
            disabled={!activeFile}
            title="Download file"
            className="inline-flex items-center gap-1 px-1.5 py-1 text-[#9ca3af] hover:text-white disabled:opacity-35"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onToggleFullscreen}
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen editor'}
            aria-label={isFullscreen ? 'Exit fullscreen editor' : 'Fullscreen editor'}
            className="inline-flex items-center gap-1 px-1.5 py-1 text-[#9ca3af] hover:text-white"
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" /> : <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
        </div>
      </div>

      {/* Find & Replace Drawer */}
      {showSearch && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[#3a161a] bg-[#120709] px-3 py-1.5 text-xs">
          <input
            type="text"
            value={findQuery}
            onChange={(e) => setFindQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleFindNext()}
            placeholder="Find..."
            aria-label="Find in code"
            className="w-36 border border-[#4a1218] bg-[#050507] px-2 py-1 text-xs text-white focus:border-[#ff2e3d] focus:outline-none sm:w-44"
          />
          <input
            type="text"
            value={replaceQuery}
            onChange={(e) => setReplaceQuery(e.target.value)}
            placeholder="Replace with..."
            aria-label="Replace in code"
            className="w-36 border border-[#4a1218] bg-[#050507] px-2 py-1 text-xs text-white focus:border-[#ff2e3d] focus:outline-none sm:w-44"
          />
          <button
            type="button"
            onClick={handleFindNext}
            className="border border-[#6e151d] bg-[#1e0a0d] px-2 py-1 text-[11px] text-white hover:border-[#ff2e3d]"
          >
            Find Next
          </button>
          <button
            type="button"
            onClick={handleReplaceAll}
            className="inline-flex items-center gap-1 border border-[#6e151d] bg-[#1e0a0d] px-2 py-1 text-[11px] text-white hover:border-[#ff2e3d]"
          >
            <Replace className="h-3 w-3" aria-hidden="true" />
            Replace All
          </button>
          {searchMessage && <span className="text-[11px] text-[#f5b971]">{searchMessage}</span>}
          <button
            type="button"
            onClick={() => setShowSearch(false)}
            aria-label="Close find bar"
            className="ml-auto text-[#9ca3af] hover:text-white"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Optional Error Log / Stack Trace Drawer */}
      {showErrorLog && (
        <div className="shrink-0 border-b border-[#3a161a] bg-[#0e0709] px-3 py-2">
          <div className="mb-1 flex items-center justify-between text-[11px] text-[#fca5a5]">
            <span>Error Log / Stack Trace (correlates with analysis &amp; debugging)</span>
            <button
              type="button"
              onClick={() => setShowErrorLog(false)}
              className="text-[#9ca3af] hover:text-white"
            >
              Hide
            </button>
          </div>
          <textarea
            value={errorLog}
            onChange={(e) => onChangeErrorLog(e.target.value)}
            rows={3}
            placeholder="Paste compiler errors, tracebacks, or runtime logs here..."
            className="w-full resize-y border border-[#4a1218] bg-[#050507] px-2.5 py-1.5 font-mono text-[11px] text-[#f3f4f6] placeholder:text-[#6b7280] focus:border-[#ff2e3d] focus:outline-none"
          />
        </div>
      )}

      {/* Code Editing Surface */}
      {!activeFile ? (
        <div className="flex flex-1 flex-col items-center justify-center bg-[#040406] p-8 text-center">
          <FilePlus2 className="h-9 w-9 text-[#5e1118]" aria-hidden="true" />
          <p className="mt-3 font-display text-base font-semibold text-white">No file loaded</p>
          <p className="mt-1 max-w-sm text-xs text-[#9ca3af]">
            Click Upload Files, Open File, Folder, or + to paste code and start deep analysis.
          </p>
        </div>
      ) : (
        <div
          className="relative flex flex-1 overflow-hidden bg-[#030305] font-mono"
          style={{ fontSize: `${settings.editorFontSize}px`, lineHeight: `${lineHeightPx}px` }}
        >
          {/* Line Numbers + Fold Controls */}
          <div
            ref={gutterRef}
            aria-hidden="true"
            className="w-14 shrink-0 select-none overflow-hidden border-r border-[#241013] bg-[#060609] py-3.5 text-right text-[#6b7280] tabular-nums"
          >
            {rawLines.map((_, idx) => {
              const ln = idx + 1;
              if (hiddenLineSet.has(ln)) return null;
              const isFocused = highlightedLine === ln;
              const isFlagged = issueLines.has(ln);
              const canFold = foldStartMap.has(ln);
              const isFolded = foldedStarts.has(ln);
              return (
                <div
                  key={ln}
                  className={`flex items-center justify-end gap-0.5 pr-2 ${
                    isFocused
                      ? 'bg-[#4f0d14] font-semibold text-white'
                      : isFlagged
                      ? 'bg-[#2b0b10] text-[#ff5b69]'
                      : ''
                  }`}
                >
                  {canFold ? (
                    <button
                      type="button"
                      onClick={() => toggleFold(ln)}
                      aria-label={isFolded ? `Expand block at line ${ln}` : `Fold block at line ${ln}`}
                      className="pointer-events-auto text-[#6b7280] hover:text-[#ff2e3d]"
                      title={isFolded ? 'Expand block' : 'Fold block'}
                    >
                      {isFolded ? (
                        <ChevronRight className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-3 w-3" aria-hidden="true" />
                      )}
                    </button>
                  ) : (
                    <span className="w-3" />
                  )}
                  <span>{ln}</span>
                </div>
              );
            })}
          </div>

          {/* Code Highlight Layer + Editable Textarea */}
          <div className="relative flex-1 overflow-hidden">
            {isFoldedActive ? (
              <div className="flex h-full flex-col overflow-hidden">
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#5e1118] bg-[#140709] px-3 py-1 font-sans text-[11px] text-[#fca5a5]">
                  <span>Read-only folded view ({hiddenLineSet.size} line(s) hidden)</span>
                  <button
                    type="button"
                    onClick={() => setFoldedStarts(new Set())}
                    className="border border-[#5e1118] bg-[#0a0608] px-2 py-0.5 text-[10px] font-medium text-white hover:border-[#ff2e3d]"
                  >
                    Unfold all to edit
                  </button>
                </div>
                <div className="flex-1 overflow-auto py-3.5 pl-4 pr-4">
                {rawLines.map((lineText, idx) => {
                  const ln = idx + 1;
                  if (hiddenLineSet.has(ln)) return null;
                  const isFolded = foldedStarts.has(ln);
                  const endLine = foldStartMap.get(ln);
                  return (
                    <div
                      key={ln}
                      className={`whitespace-pre ${
                        highlightedLine === ln
                          ? 'bg-[#360b10]'
                          : issueLines.has(ln)
                          ? 'bg-[#1b080b]'
                          : ''
                      }`}
                    >
                      <code>{highlightCodeToNodes(lineText, activeFile.language)}</code>
                      {isFolded && endLine && (
                        <button
                          type="button"
                          onClick={() => toggleFold(ln)}
                          className="ml-2 border border-[#5e1118] bg-[#1a090c] px-1.5 text-[10px] text-[#fca5a5]"
                        >
                          ... {endLine - ln} lines folded
                        </button>
                      )}
                    </div>
                  );
                })}
                </div>
              </div>
            ) : (
              <>
                <pre
                  ref={preRef}
                  aria-hidden="true"
                  className={`hljs pointer-events-none absolute inset-0 m-0 overflow-hidden p-3.5 pl-4 font-mono ${
                    settings.wordWrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                  }`}
                  style={{ fontSize: `${settings.editorFontSize}px`, lineHeight: `${lineHeightPx}px` }}
                >
                  <code>
                    {highlightedNodes}
                    {activeFile.content.endsWith('\n') ? '\n' : ''}
                  </code>
                </pre>

                <textarea
                  ref={textareaRef}
                  value={activeFile.content}
                  onChange={(e) => {
                    onChangeContent(e.target.value);
                    updateCursor(e.currentTarget);
                  }}
                  onClick={(e) => updateCursor(e.currentTarget)}
                  onKeyUp={(e) => updateCursor(e.currentTarget)}
                  onScroll={handleScroll}
                  onKeyDown={handleKeyDown}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                  autoCorrect="off"
                  aria-label={`Code editor for ${activeFile.path}`}
                  placeholder="Paste or type your code here..."
                  className={`code-input absolute inset-0 h-full w-full resize-none overflow-auto bg-transparent p-3.5 pl-4 font-mono text-transparent caret-[#ff2e3d] placeholder:text-[#4b5563] selection:bg-[#dc2626]/35 focus:outline-none ${
                    settings.wordWrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                  }`}
                  style={{ fontSize: `${settings.editorFontSize}px`, lineHeight: `${lineHeightPx}px` }}
                />
              </>
            )}
          </div>
        </div>
      )}

      {/* Bottom Editor Status Bar matching reference */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[#4a1218] bg-[#100608] px-3.5 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-2 text-[#e5e7eb]">
          {isBusy ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#ff2e3d]" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[#ef4444]" aria-hidden="true" />
          )}
          <span className="truncate">{statusLabel}</span>
        </div>

        <div className="flex shrink-0 items-center gap-3 font-mono text-[11px] text-[#d1d5db] tabular-nums">
          <span>Ln: {cursorPos.line}</span>
          <span>Col: {cursorPos.col}</span>
        </div>
      </div>
    </section>
  );
}
