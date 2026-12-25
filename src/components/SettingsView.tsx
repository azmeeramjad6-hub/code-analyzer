import { useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, Shield, Trash2, XCircle } from 'lucide-react';
import type { AppSettings } from '../shared/types';
import { formatBytes } from '../shared/validation';
import { authFetch } from '../utils/authClient';
import { FamilyAccountsPanel } from './FamilyAccountsPanel';
import type { SignedInAccount } from './OwnerLoginGate';

export interface RuntimeHealthInfo {
  ok?: boolean;
  provider?: string;
  providerLabel?: string;
  keySourceEnv?: string;
  model?: string;
  hasDeepSeekModelOnProvider?: boolean;
  aiConfigured: boolean;
  keyStatus?: string;
  keyHint?: string | null;
  supportsImages?: boolean;
  limits?: {
    maxFileCount: number;
    maxSingleFileBytes: number;
    maxTotalBytes: number;
    maxZipBytes: number;
  };
  staticParsers: string[];
  runtimeExecutionAvailable: boolean;
  runtimeNote: string;
}

interface SettingsViewProps {
  settings: AppSettings;
  runtimeHealth: RuntimeHealthInfo | null;
  historyCount: number;
  currentAccount?: SignedInAccount | null;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onRefreshHealth: () => void;
  onClearHistory: () => void;
}

export function SettingsView({
  settings,
  runtimeHealth,
  historyCount,
  currentAccount,
  onUpdateSettings,
  onRefreshHealth,
  onClearHistory,
}: SettingsViewProps) {
  const [models, setModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);

  const fetchModels = async () => {
    setLoadingModels(true);
    setModelError(null);
    try {
      const resp = await authFetch('/api/models');
      const data = await resp.json();
      if (!resp.ok) {
        setModelError(data.error || 'Could not retrieve model list from provider.');
        return;
      }
      setModels(Array.isArray(data.models) ? data.models : []);
    } catch {
      setModelError('Network error while checking available models.');
    } finally {
      setLoadingModels(false);
    }
  };

  useEffect(() => {
    if (runtimeHealth?.aiConfigured) {
      fetchModels();
    }
  }, [runtimeHealth?.aiConfigured]);

  return (
    <main className="mx-auto w-full max-w-4xl space-y-6 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#3a1216] pb-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-white">Settings</h2>
          <p className="mt-1 text-xs text-[#9ca3af]">
            AI provider configuration, editor preferences, theme detailing, and saved history management.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            onRefreshHealth();
            fetchModels();
          }}
          className="cyber-btn-sm inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loadingModels ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh Status
        </button>
      </div>

      {/* AI Provider & Connection Status */}
      <section className="cyber-card-border-subtle space-y-4 p-5">
        <div className="flex items-center justify-between gap-2 border-b border-[#2b1215] pb-3">
          <h3 className="font-display text-base font-semibold text-white">AI Provider &amp; Model Status</h3>
          <span
            className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
              runtimeHealth?.aiConfigured ? 'text-[#22c55e]' : 'text-[#f87171]'
            }`}
          >
            {runtimeHealth?.aiConfigured ? (
              <>
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                Connected
              </>
            ) : (
              <>
                <XCircle className="h-4 w-4" aria-hidden="true" />
                Not Connected
              </>
            )}
          </span>
        </div>

        <div className="grid gap-3 text-xs sm:grid-cols-2">
          <div className="border border-[#2b1215] bg-[#060609] p-3">
            <div className="text-[#9ca3af]">API Provider</div>
            <div className="mt-1 font-mono text-sm font-medium text-white">
              {runtimeHealth?.providerLabel ?? 'Groq / DeepSeek'}
            </div>
          </div>
          <div className="border border-[#2b1215] bg-[#060609] p-3">
            <div className="text-[#9ca3af]">Active Key Variable</div>
            <div className="mt-1 font-mono text-sm font-medium text-white">
              {runtimeHealth?.keySourceEnv ?? 'GROQ_API_KEY'} (server-side, masked)
            </div>
          </div>
          <div className="border border-[#2b1215] bg-[#060609] p-3">
            <div className="text-[#9ca3af]">Default Server Model</div>
            <div className="mt-1 font-mono text-sm font-medium text-[#fca5a5]">
              {runtimeHealth?.model ?? 'Auto-selected'}
            </div>
          </div>
          <div className="border border-[#2b1215] bg-[#060609] p-3">
            <div className="text-[#9ca3af]">Execution Environment</div>
            <div className="mt-1 font-mono text-sm font-medium text-[#f5b971]">
              {runtimeHealth?.runtimeExecutionAvailable
                ? 'Static parsers + isolated zero-permission sandbox (pure logic only)'
                : 'Static parsers only (no unsafe execution)'}
            </div>
          </div>
        </div>

        {runtimeHealth?.keyHint && (
          <p className="border border-[#5e1118] bg-[#1a090c] px-3 py-2 text-xs text-[#fca5a5]">
            {runtimeHealth.keyHint}
          </p>
        )}

        <div className="space-y-1.5">
          <label htmlFor="preferred-model" className="block text-xs font-medium text-[#d1d5db]">
            Preferred Model Override
          </label>
          <select
            id="preferred-model"
            value={settings.preferredModel}
            onChange={(e) => onUpdateSettings({ preferredModel: e.target.value })}
            className="w-full border border-[#4a1218] bg-[#050507] px-3 py-2 font-mono text-xs text-white focus:border-[#ff2e3d] focus:outline-none sm:max-w-md"
          >
            <option value="">Auto-select best available model ({runtimeHealth?.model ?? 'default'})</option>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          {modelError && <p className="text-[11px] text-[#fca5a5]">{modelError}</p>}
          <p className="text-[11px] text-[#6b7280]">
            Complete API credentials are never stored in browser code or displayed in the interface. Configure keys inside AI Studio&apos;s Settings &gt; Secrets panel (<span className="font-mono text-[#9ca3af]">GROQ_API_KEY</span> or <span className="font-mono text-[#9ca3af]">DEEPSEEK_API_KEY</span>).
          </p>
        </div>

        {runtimeHealth?.limits && (
          <div className="flex flex-wrap items-center gap-3 border-t border-[#2b1215] pt-3 text-[11px] text-[#9ca3af] tabular-nums">
            <span>Max files: {runtimeHealth.limits.maxFileCount}</span>
            <span aria-hidden="true">·</span>
            <span>Single file: {formatBytes(runtimeHealth.limits.maxSingleFileBytes)}</span>
            <span aria-hidden="true">·</span>
            <span>Total upload: {formatBytes(runtimeHealth.limits.maxTotalBytes)}</span>
            <span aria-hidden="true">·</span>
            <span>ZIP archive: {formatBytes(runtimeHealth.limits.maxZipBytes)}</span>
          </div>
        )}
      </section>

      {/* Editor Preferences */}
      <section className="cyber-card-border-subtle space-y-4 p-5">
        <h3 className="border-b border-[#2b1215] pb-3 font-display text-base font-semibold text-white">
          Editor Preferences
        </h3>

        <div className="grid gap-4 sm:grid-cols-3">
          <label className="space-y-1.5 text-xs">
            <span className="block text-[#d1d5db]">Font Size ({settings.editorFontSize}px)</span>
            <input
              type="range"
              min={12}
              max={20}
              value={settings.editorFontSize}
              onChange={(e) => onUpdateSettings({ editorFontSize: Number(e.target.value) })}
              className="w-full accent-[#e11d2e]"
            />
          </label>

          <label className="space-y-1.5 text-xs">
            <span className="block text-[#d1d5db]">Tab Width</span>
            <select
              value={settings.tabSize}
              onChange={(e) => onUpdateSettings({ tabSize: Number(e.target.value) as 2 | 4 })}
              className="w-full border border-[#4a1218] bg-[#050507] px-2.5 py-1.5 text-xs text-white focus:border-[#ff2e3d] focus:outline-none"
            >
              <option value={2}>2 spaces</option>
              <option value={4}>4 spaces</option>
            </select>
          </label>

          <label className="space-y-1.5 text-xs">
            <span className="block text-[#d1d5db]">Crimson Border Intensity</span>
            <select
              value={settings.accentIntensity}
              onChange={(e) =>
                onUpdateSettings({ accentIntensity: e.target.value as AppSettings['accentIntensity'] })
              }
              className="w-full border border-[#4a1218] bg-[#050507] px-2.5 py-1.5 text-xs text-white focus:border-[#ff2e3d] focus:outline-none"
            >
              <option value="subtle">Subtle Dark</option>
              <option value="standard">Standard Crimson</option>
              <option value="sharp">Sharp Cyber</option>
            </select>
          </label>
        </div>

        <div className="space-y-3 pt-2 text-xs">
          <label className="flex cursor-pointer items-center justify-between gap-4 border-t border-[#1e1012] pt-3">
            <div>
              <div className="font-medium text-white">Word Wrap</div>
              <div className="text-[11px] text-[#9ca3af]">Wrap long source lines inside the editor viewport.</div>
            </div>
            <input
              type="checkbox"
              checked={settings.wordWrap}
              onChange={(e) => onUpdateSettings({ wordWrap: e.target.checked })}
              className="h-4 w-4 accent-[#e11d2e]"
            />
          </label>

          <label className="flex cursor-pointer items-center justify-between gap-4 border-t border-[#1e1012] pt-3">
            <div>
              <div className="font-medium text-white">Redact Secrets Before Sending</div>
              <div className="text-[11px] text-[#9ca3af]">
                Automatically mask hardcoded API keys, tokens, and DB passwords before AI requests.
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.redactSecrets}
              onChange={(e) => onUpdateSettings({ redactSecrets: e.target.checked })}
              className="h-4 w-4 accent-[#e11d2e]"
            />
          </label>

          <label className="flex cursor-pointer items-center justify-between gap-4 border-t border-[#1e1012] pt-3">
            <div>
              <div className="font-medium text-white">Automatic Static Scan on File Load</div>
              <div className="text-[11px] text-[#9ca3af]">
                Run fast local syntax and rule checks automatically when uploading files or loading samples.
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.autoStaticOnEdit}
              onChange={(e) => onUpdateSettings({ autoStaticOnEdit: e.target.checked })}
              className="h-4 w-4 accent-[#e11d2e]"
            />
          </label>
        </div>
      </section>

      {/* History & Data Management */}
      <section className="cyber-card-border-subtle flex flex-wrap items-center justify-between gap-4 p-5">
        <div className="flex items-start gap-3">
          <Shield className="mt-0.5 h-5 w-5 text-[#ff2e3d]" aria-hidden="true" />
          <div>
            <h3 className="font-display text-sm font-semibold text-white">History &amp; Local Storage</h3>
            <p className="mt-0.5 text-xs text-[#9ca3af]">
              {historyCount} saved scan report{historyCount === 1 ? '' : 's'} stored locally in your browser.
            </p>
          </div>
        </div>

        {historyCount > 0 && (
          <div>
            {!confirmClear ? (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="inline-flex items-center gap-1.5 border border-[#6e151d] bg-[#1a080b] px-3 py-1.5 text-xs font-medium text-[#fca5a5] hover:border-[#ff2e3d] hover:text-white"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Clear All History
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onClearHistory();
                    setConfirmClear(false);
                  }}
                  className="bg-[#dc2626] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#b91c1c]"
                >
                  Confirm Clear
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="border border-[#4a1218] px-3 py-1.5 text-xs text-[#d1d5db]"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Owner-Only Family Account Management */}
      {currentAccount?.role === 'owner' ? (
        <FamilyAccountsPanel />
      ) : currentAccount ? (
        <section className="cyber-card-border-subtle flex items-center justify-between gap-4 p-5 text-xs">
          <div className="flex items-center gap-3">
            <Shield className="h-5 w-5 text-[#9ca3af]" aria-hidden="true" />
            <div>
              <div className="font-semibold text-white">Signed in as {currentAccount.name}</div>
              <div className="text-[11px] text-[#9ca3af]">
                Family member access. Account management and owner security settings are restricted to the owner.
              </div>
            </div>
          </div>
          <span className="border border-[#374151] bg-[#111827] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#d1d5db]">
            Family
          </span>
        </section>
      ) : null}
    </main>
  );
}
