import { History, Home, Settings } from 'lucide-react';

export type NavSection = 'home' | 'history' | 'settings';

interface SidebarProps {
  activeSection: NavSection;
  historyCount: number;
  onSelect: (section: NavSection) => void;
}

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: typeof Home;
}> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'history', label: 'History', icon: History },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function Sidebar({ activeSection, historyCount, onSelect }: SidebarProps) {
  return (
    <aside className="relative flex w-full shrink-0 flex-row items-center justify-around border-b border-[#4a0d12] bg-[#08080c] lg:w-[116px] lg:flex-col lg:justify-between lg:border-b-0 lg:border-r lg:border-[#5e1118]">
      {/* Navigation (strictly Home, History, Settings only) */}
      <nav aria-label="Main navigation" className="relative z-10 flex w-full flex-row lg:flex-col lg:gap-1 lg:pt-3">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              aria-current={active ? 'page' : undefined}
              className={`group relative flex flex-1 flex-col items-center justify-center gap-1.5 px-2 py-3 text-xs font-medium transition-colors lg:flex-none lg:py-5 ${
                active
                  ? 'bg-gradient-to-b from-[#4c0d13]/90 via-[#2a080c]/95 to-[#120507] text-white'
                  : 'text-[#9ca3af] hover:bg-[#14090b] hover:text-white'
              }`}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 h-[2px] bg-[#ff2e3d] lg:inset-x-auto lg:bottom-0 lg:left-0 lg:top-0 lg:h-auto lg:w-[3px]"
                />
              )}
              <Icon
                className={`h-5 w-5 transition-colors lg:h-6 lg:w-6 ${
                  active ? 'text-[#ff2e3d]' : 'text-[#9ca3af] group-hover:text-white'
                }`}
                aria-hidden="true"
              />
              <span className="font-display text-[12px] tracking-wide whitespace-nowrap">
                {item.label}
                {item.id === 'history' && historyCount > 0 ? (
                  <span className="ml-1 text-[10px] text-[#ff2e3d] tabular-nums">({historyCount})</span>
                ) : null}
              </span>
            </button>
          );
        })}
      </nav>

      {/* Bottom Cyber Chains & Crown Artwork (Desktop only) */}
      <div className="relative hidden w-full flex-1 overflow-hidden lg:flex lg:items-end">
        <img
          src="/assets/sidebar-chains.png"
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          className="chains-mask max-h-[260px] w-full object-cover object-bottom opacity-90"
        />
      </div>
    </aside>
  );
}
