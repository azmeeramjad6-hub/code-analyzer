import { Lock, Minus, Square, X } from 'lucide-react';

interface HeaderProps {
  provider: string | undefined;
  model: string | undefined;
  aiConfigured: boolean;
  hasDeepSeekModel: boolean;
  isFullscreen: boolean;
  accountName?: string | null;
  accountRole?: 'owner' | 'family' | null;
  onResetLayout: () => void;
  onToggleFullscreen: () => void;
  onOpenSettings: () => void;
  onLock?: () => void;
}

export function Header({
  provider,
  model,
  aiConfigured,
  hasDeepSeekModel,
  isFullscreen,
  accountName,
  accountRole,
  onResetLayout,
  onToggleFullscreen,
  onOpenSettings: _onOpenSettings,
  onLock,
}: HeaderProps) {
  void provider;
  void model;
  void aiConfigured;
  void hasDeepSeekModel;
  void _onOpenSettings;

  return (
    <header className="relative shrink-0 overflow-hidden bg-[#050507]">
      {/* Subtle diagonal dark-cyber streaks matching reference */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-45"
        style={{
          backgroundImage:
            'linear-gradient(125deg, transparent 22%, rgba(225,29,46,0.08) 23%, transparent 25%), linear-gradient(125deg, transparent 48%, rgba(255,255,255,0.04) 49%, transparent 52%), radial-gradient(circle at 12% 45%, rgba(225,29,46,0.22), transparent 36%)',
        }}
      />

      <div className="relative flex flex-col items-start gap-2.5 px-4 py-3 sm:h-[104px] sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:py-0 sm:pr-5 sm:pl-0">
        {/* Left Hooded Character + Brand Lockup */}
        <div className="flex min-w-0 items-center">
          <div className="relative hidden h-[104px] w-[184px] shrink-0 overflow-hidden sm:block">
            <img
              src="/assets/hacker-hood.png"
              alt="Code Analyzer hooded figure emblem"
              referrerPolicy="no-referrer"
              className="hood-mask h-full w-full object-cover object-top"
            />
          </div>

          <div className="min-w-0 sm:pl-2">
            <h1 className="font-display text-2xl font-bold italic tracking-tight sm:text-[38px] sm:leading-none whitespace-nowrap">
              <span className="text-white">Code</span>{' '}
              <span className="text-[#ff2e3d]">Analyzer</span>
            </h1>
            <p className="mt-1 font-display text-[11px] font-medium tracking-[0.22em] text-[#9ca3af] sm:text-xs whitespace-nowrap">
              ANALYZE <span className="text-[#ff2e3d]">•</span> DEBUG <span className="text-[#ff2e3d]">•</span> FIX
            </p>
          </div>
        </div>

        {/* Right Model / Provider Indicator + Window Controls */}
        <div className="flex w-full shrink-0 items-center justify-between sm:w-auto sm:flex-col sm:items-end sm:justify-between sm:self-stretch sm:py-2.5">
          {/* Functional window controls + Lock button */}
          <div className="flex items-center gap-1.5">
            {accountName && (
              <span
                className="hidden items-center gap-1 border border-[#3a1216] bg-[#100608] px-2 py-0.5 text-[10px] font-medium text-[#d1d5db] sm:inline-flex"
                title={`Signed in as ${accountName} (${accountRole ?? 'user'})`}
              >
                <span className="max-w-[110px] truncate text-white">{accountName}</span>
                <span className="text-[#6b7280]">·</span>
                <span className={accountRole === 'owner' ? 'text-[#ff2e3d]' : 'text-[#9ca3af]'}>
                  {accountRole === 'owner' ? 'Owner' : 'Family'}
                </span>
              </span>
            )}
            {onLock && (
              <button
                type="button"
                onClick={onLock}
                title="Lock console & sign out"
                aria-label="Lock console"
                className="flex h-6 items-center gap-1 border border-[#4a0d12] bg-[#160609] px-2 text-[10px] font-semibold tracking-wider text-[#fca5a5] transition-colors hover:border-[#ff2e3d] hover:bg-[#3a0a10] hover:text-white"
              >
                <Lock className="h-3 w-3" aria-hidden="true" />
                <span>Lock</span>
              </button>
            )}
            <div className="hidden items-center gap-1 sm:flex">
              <button
                type="button"
                onClick={onResetLayout}
                title="Reset panel layout"
                aria-label="Reset panel layout"
                className="flex h-6 w-7 items-center justify-center text-[#9ca3af] transition-colors hover:bg-[#1f1013] hover:text-white"
              >
                <Minus className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={onToggleFullscreen}
                title={isFullscreen ? 'Exit fullscreen' : 'Toggle fullscreen'}
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Toggle fullscreen'}
                className="flex h-6 w-7 items-center justify-center text-[#9ca3af] transition-colors hover:bg-[#1f1013] hover:text-white"
              >
                <Square className="h-3 w-3" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={onResetLayout}
                title="Close active overlay"
                aria-label="Close active overlay"
                className="flex h-6 w-7 items-center justify-center text-[#9ca3af] transition-colors hover:bg-[#b91c1c] hover:text-white"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

        </div>
      </div>

      {/* Angular Crimson Circuit Rail */}
      <svg
        aria-hidden="true"
        viewBox="0 0 1440 16"
        preserveAspectRatio="none"
        className="block h-3.5 w-full"
      >
        <polyline
          points="0,12 220,12 238,4 440,4 456,12 660,12 678,4 1080,4 1096,12 1440,12"
          fill="none"
          stroke="#e11d2e"
          strokeWidth="2"
        />
        <polygon points="480,10 500,10 494,15 474,15" fill="#e11d2e" />
        <polygon points="508,10 528,10 522,15 502,15" fill="#e11d2e" />
        <polygon points="536,10 556,10 550,15 530,15" fill="#b91c1c" />
        <polygon points="1140,10 1188,10 1182,15 1134,15" fill="#e11d2e" />
        <polygon points="1200,10 1248,10 1242,15 1194,15" fill="#b91c1c" />
      </svg>
    </header>
  );
}
