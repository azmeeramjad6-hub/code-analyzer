import { useRef, useState } from 'react';
import {
  FileCode2,
  FilePlus2,
  FolderArchive,
  ImagePlus,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { SAMPLE_PROJECTS } from '../shared/samples';
import { formatBytes } from '../shared/validation';
import { getLanguageInfo } from '../shared/languageDetect';
import type { ErrorScreenshot, ProjectFile } from '../shared/types';

interface FileExplorerProps {
  files: ProjectFile[];
  activeFileId: string | null;
  errorLog: string;
  screenshot: ErrorScreenshot | null;
  issueCountByFile: Map<string, number>;
  isUploadingZip: boolean;
  onSelectFile: (id: string) => void;
  onNewFile: (fileName: string) => void;
  onDeleteFile: (id: string) => void;
  onUploadFiles: (fileList: FileList) => void;
  onUploadZip: (file: File) => void;
  onUploadScreenshot: (file: File) => void;
  onClearScreenshot: () => void;
  onChangeErrorLog: (val: string) => void;
  onLoadSample: (sampleId: string) => void;
  onClearProject: () => void;
}

export function FileExplorer({
  files,
  activeFileId,
  errorLog,
  screenshot,
  issueCountByFile,
  isUploadingZip,
  onSelectFile,
  onNewFile,
  onDeleteFile,
  onUploadFiles,
  onUploadZip,
  onUploadScreenshot,
  onClearScreenshot,
  onChangeErrorLog,
  onLoadSample,
  onClearProject,
}: FileExplorerProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);
  const imgInputRef = useRef<HTMLInputElement>(null);

  const [isAddingFile, setIsAddingFile] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [showErrorLog, setShowErrorLog] = useState(true);
  const [confirmClear, setConfirmClear] = useState(false);

  const handleCreateFile = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFileName.trim();
    if (!trimmed) return;
    onNewFile(trimmed);
    setNewFileName('');
    setIsAddingFile(false);
  };

  return (
    <aside className="flex h-full min-h-0 flex-col overflow-hidden border-r border-[#1E293B] bg-[#0D131F]">
      {/* Project Actions */}
      <div className="shrink-0 border-b border-[#1E293B] p-3 space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold text-[#CBD5E1]">Project Files</h2>
          <button
            type="button"
            onClick={() => setIsAddingFile((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-[#94A3B8] hover:bg-[#172033] hover:text-[#F1F5F9] whitespace-nowrap shrink-0 transition-colors"
            aria-label="Create new file"
          >
            <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
            New
          </button>
        </div>

        {isAddingFile && (
          <form onSubmit={handleCreateFile} className="flex gap-1.5">
            <input
              type="text"
              value={newFileName}
              onChange={(e) => setNewFileName(e.target.value)}
              placeholder="e.g. app.py"
              aria-label="New file name"
              autoFocus
              className="min-w-0 flex-1 rounded border border-[#2B3B55] bg-[#0B0F17] px-2.5 py-1.5 text-xs text-[#F1F5F9] placeholder:text-[#64748B] focus:border-[#3B82F6] focus:outline-none"
            />
            <button
              type="submit"
              className="rounded bg-[#2563EB] px-2.5 py-1.5 text-xs font-medium text-white hover:bg-[#1D4ED8] whitespace-nowrap shrink-0"
            >
              Add
            </button>
          </form>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center justify-center gap-1.5 rounded border border-[#26344B] bg-[#121A2A] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#3B82F6]/60 hover:text-white whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            Files
          </button>
          <button
            type="button"
            onClick={() => zipInputRef.current?.click()}
            disabled={isUploadingZip}
            className="inline-flex items-center justify-center gap-1.5 rounded border border-[#26344B] bg-[#121A2A] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#3B82F6]/60 hover:text-white disabled:opacity-50 whitespace-nowrap"
          >
            <FolderArchive className="h-3.5 w-3.5" aria-hidden="true" />
            {isUploadingZip ? 'Unpacking' : 'ZIP'}
          </button>
        </div>

        <button
          type="button"
          onClick={() => imgInputRef.current?.click()}
          className="flex w-full items-center justify-center gap-1.5 rounded border border-[#26344B] bg-[#121A2A] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-[#3B82F6]/60 hover:text-white whitespace-nowrap"
        >
          <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
          Attach Error Screenshot
        </button>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) onUploadFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={zipInputRef}
          type="file"
          accept=".zip,application/zip"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onUploadZip(file);
            e.target.value = '';
          }}
        />
        <input
          ref={imgInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onUploadScreenshot(file);
            e.target.value = '';
          }}
        />
      </div>

      {/* File Tree */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {files.length === 0 ? (
          <div className="px-3 py-6 text-center">
            <p className="text-xs text-[#94A3B8]">No files loaded yet.</p>
            <p className="mt-1 text-[11px] text-[#64748B]">
              Create a file, upload source files, or load a sample project below.
            </p>
          </div>
        ) : (
          <ul className="space-y-0.5" aria-label="Loaded project files">
            {files.map((file) => {
              const active = file.id === activeFileId;
              const issueCount = issueCountByFile.get(file.path) ?? 0;
              const langLabel = getLanguageInfo(file.language).label;
              return (
                <li
                  key={file.id}
                  className={`group flex items-center justify-between gap-2 rounded-md px-2.5 py-2 transition-colors ${
                    active ? 'bg-[#1A2538] text-[#F8FAFC]' : 'text-[#94A3B8] hover:bg-[#141D2E] hover:text-[#E2E8F0]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectFile(file.id)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left focus:outline-none"
                  >
                    <FileCode2
                      className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-[#60A5FA]' : 'text-[#64748B]'}`}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium">{file.path}</div>
                      <div className="flex items-center gap-1.5 overflow-hidden text-[10px] text-[#64748B] tabular-nums whitespace-nowrap">
                        <span className="truncate">{langLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span className="shrink-0">{formatBytes(file.sizeBytes)}</span>
                        {issueCount > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="shrink-0 text-[#F87171]">{issueCount} {issueCount === 1 ? 'issue' : 'issues'}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteFile(file.id)}
                    aria-label={`Remove ${file.path}`}
                    className="rounded p-1 text-[#64748B] opacity-0 transition-opacity hover:bg-[#243249] hover:text-[#F87171] group-hover:opacity-100 focus:opacity-100"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {/* Attached Screenshot preview */}
        {screenshot && (
          <div className="mx-1 mt-3 rounded-md border border-[#1E293B] bg-[#101622] p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs font-medium text-[#CBD5E1]">{screenshot.name}</span>
              <button
                type="button"
                onClick={onClearScreenshot}
                aria-label="Remove attached screenshot"
                className="rounded p-0.5 text-[#64748B] hover:text-[#F87171]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
            <img
              src={`data:${screenshot.mimeType};base64,${screenshot.base64Data}`}
              alt="Attached error screenshot"
              className="mt-2 max-h-24 w-full rounded object-cover border border-[#1E293B]"
            />
          </div>
        )}
      </div>

      {/* Error Log Input */}
      <div className="shrink-0 border-t border-[#1E293B] p-3">
        <button
          type="button"
          onClick={() => setShowErrorLog((prev) => !prev)}
          className="flex w-full items-center justify-between text-left text-xs font-semibold text-[#CBD5E1] hover:text-white"
          aria-expanded={showErrorLog}
        >
          <span className="inline-flex items-center gap-1.5">
            <Terminal className="h-3.5 w-3.5 text-[#94A3B8]" aria-hidden="true" />
            Error Log / Stack Trace
          </span>
          <span className="text-[11px] font-normal text-[#64748B]">{showErrorLog ? 'Hide' : 'Show'}</span>
        </button>
        {showErrorLog && (
          <textarea
            value={errorLog}
            onChange={(e) => onChangeErrorLog(e.target.value)}
            placeholder="Paste runtime errors, stack traces, or compiler logs..."
            aria-label="Error log or stack trace"
            rows={3}
            className="mt-2 w-full resize-none rounded border border-[#223047] bg-[#0B0F17] p-2 font-mono text-[11px] leading-snug text-[#E2E8F0] placeholder:text-[#475569] focus:border-[#3B82F6] focus:outline-none"
          />
        )}
      </div>

      {/* Sample Projects */}
      <div className="shrink-0 border-t border-[#1E293B] p-3 space-y-2">
        <label htmlFor="sample-project-select" className="block text-[11px] font-medium text-[#94A3B8]">
          Load Sample Project
        </label>
        <select
          id="sample-project-select"
          defaultValue=""
          onChange={(e) => {
            if (e.target.value) {
              onLoadSample(e.target.value);
              e.target.value = '';
            }
          }}
          className="w-full rounded border border-[#26344B] bg-[#121A2A] px-2.5 py-1.5 text-xs text-[#E2E8F0] focus:border-[#3B82F6] focus:outline-none"
        >
          <option value="" disabled>
            Choose a sample with real bugs...
          </option>
          {SAMPLE_PROJECTS.map((sample) => (
            <option key={sample.id} value={sample.id}>
              {sample.label}
            </option>
          ))}
        </select>

        {/* Clear Project with inline confirm */}
        {!confirmClear ? (
          <button
            type="button"
            onClick={() => setConfirmClear(true)}
            disabled={files.length === 0 && !errorLog && !screenshot}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded border border-transparent px-2.5 py-1.5 text-xs font-medium text-[#94A3B8] transition-colors hover:border-[#3B1E24] hover:bg-[#1F1216] hover:text-[#FCA5A5] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Clear Project
          </button>
        ) : (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                onClearProject();
                setConfirmClear(false);
              }}
              className="flex-1 rounded bg-[#DC2626] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#B91C1C]"
            >
              Confirm Clear
            </button>
            <button
              type="button"
              onClick={() => setConfirmClear(false)}
              className="rounded border border-[#334155] px-2.5 py-1.5 text-xs text-[#CBD5E1] hover:bg-[#1E293B]"
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
