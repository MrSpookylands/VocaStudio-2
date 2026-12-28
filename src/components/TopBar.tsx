import { ScrollText } from 'lucide-react';
import type { SynthEngine } from '../types/studio';
import { SYNTH_PROFILES } from '../data/synthProfiles';
import { APP_VERSION } from '../data/patchNotes';

export type ActiveRightTab =
  | 'tuning'
  | 'inspector'
  | 'song-import'
  | 'desktop-app';

interface TopBarProps {
  activeTab: ActiveRightTab;
  onSelectTab: (tab: ActiveRightTab) => void;
  isPatchNotesOpen: boolean;
  onOpenPatchNotes: () => void;
  onOpenPresets: () => void;
  onOpenVst3: () => void;
  onOpenExport: () => void;
  hasDesktopUpdate?: boolean;
  engine: SynthEngine;
}

export function TopBar({
  activeTab,
  onSelectTab,
  isPatchNotesOpen,
  onOpenPatchNotes,
  onOpenPresets,
  onOpenVst3,
  onOpenExport,
  hasDesktopUpdate = false,
  engine,
}: TopBarProps) {
  const engineLabel = SYNTH_PROFILES[engine].shortName;

  return (
    <header className="h-14 shrink-0 border-b border-[#242D3D] bg-[#0E121A] px-5 flex items-center justify-between gap-8">
      {/* Zone 1: Brand wordmark + inline version + small Patch Notes icon */}
      <div className="flex items-center gap-2 shrink-0">
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            onSelectTab('tuning');
          }}
          className="font-display text-lg font-bold tracking-tight text-[#F1F5F9] whitespace-nowrap shrink-0 flex items-baseline gap-2"
        >
          <span>VocaStudio</span>
          <span className="text-xs font-mono font-medium tabular-nums text-[#64748B]">
            v{APP_VERSION}
          </span>
        </a>
        <button
          type="button"
          onClick={onOpenPatchNotes}
          title="View Patch Notes"
          aria-label="Open Patch Notes"
          aria-expanded={isPatchNotesOpen}
          className={`p-1 rounded transition-colors cursor-pointer shrink-0 ${
            isPatchNotesOpen
              ? 'text-[#38BDF8] bg-[#162032]'
              : 'text-[#64748B] hover:text-[#F1F5F9] hover:bg-[#161C28]'
          }`}
        >
          <ScrollText className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Zone 2: Concise single-line navigation links */}
      <nav
        aria-label="Primary studio navigation"
        className="hidden md:flex items-center gap-4 xl:gap-6 text-sm font-medium"
      >
        <button
          type="button"
          onClick={() => onSelectTab('tuning')}
          className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer py-1 border-b-2 ${
            activeTab === 'tuning'
              ? 'text-[#F1F5F9] border-[#38BDF8]'
              : 'text-[#94A3B8] border-transparent hover:text-[#F1F5F9]'
          }`}
        >
          Tuning
        </button>
        <button
          type="button"
          onClick={() => onSelectTab('inspector')}
          className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer py-1 border-b-2 ${
            activeTab === 'inspector'
              ? 'text-[#F1F5F9] border-[#38BDF8]'
              : 'text-[#94A3B8] border-transparent hover:text-[#F1F5F9]'
          }`}
        >
          Inspector
        </button>
        <button
          type="button"
          onClick={() => onSelectTab('song-import')}
          className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer py-1 border-b-2 flex items-center gap-1.5 ${
            activeTab === 'song-import'
              ? 'text-[#F1F5F9] border-[#38BDF8]'
              : 'text-[#94A3B8] border-transparent hover:text-[#F1F5F9]'
          }`}
        >
          <span>Song Import</span>
          <span className="text-[9px] font-mono font-semibold text-[#FDE68A] uppercase tracking-wider">
            BETA
          </span>
        </button>
        <button
          type="button"
          onClick={() => onSelectTab('desktop-app')}
          className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer py-1 border-b-2 flex items-center gap-1.5 ${
            activeTab === 'desktop-app'
              ? 'text-[#F1F5F9] border-[#38BDF8]'
              : 'text-[#94A3B8] border-transparent hover:text-[#F1F5F9]'
          }`}
        >
          <span>Desktop App</span>
          {hasDesktopUpdate && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-[#38BDF8]"
              aria-label="Update available"
              title="Desktop update available"
            />
          )}
        </button>
        <button
          type="button"
          onClick={onOpenPresets}
          className="text-[#94A3B8] hover:text-[#F1F5F9] border-b-2 border-transparent py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Presets
        </button>
        <button
          type="button"
          onClick={onOpenVst3}
          className="text-[#94A3B8] hover:text-[#F1F5F9] border-b-2 border-transparent py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          VST3
        </button>
      </nav>

      {/* Zone 3: Single primary action CTA */}
      <div className="flex items-center shrink-0">
        <button
          type="button"
          onClick={onOpenExport}
          className="px-4 py-2 text-xs font-semibold rounded-md bg-[#38BDF8] text-[#0B0E14] hover:bg-[#7DD3FC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Export ({engineLabel})
        </button>
      </div>
    </header>
  );
}
