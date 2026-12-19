import { useEffect } from 'react';
import { ScrollText, X } from 'lucide-react';
import { APP_VERSION, PATCH_NOTES } from '../data/patchNotes';

interface PatchNotesModalProps {
  onClose: () => void;
}

export function PatchNotesModal({ onClose }: PatchNotesModalProps) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0B0E14]/80 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="patch-notes-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-2xl rounded-lg bg-[#111620] border border-[#242D3D] overflow-hidden max-h-[85vh] flex flex-col">
        <div className="px-5 py-4 border-b border-[#242D3D] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <ScrollText className="w-4 h-4 text-[#38BDF8] shrink-0" />
            <div className="min-w-0">
              <div className="flex items-baseline gap-2">
                <h2
                  id="patch-notes-modal-title"
                  className="font-display text-base font-semibold text-[#F1F5F9]"
                >
                  VocaStudio Patch Notes
                </h2>
                <span className="text-xs font-mono tabular-nums text-[#38BDF8]">
                  v{APP_VERSION}
                </span>
              </div>
              <p className="text-xs text-[#94A3B8] mt-0.5">
                Recent updates to phrasing rules, song import, desktop packaging, and FL Studio integration.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close patch notes"
            className="p-1.5 rounded text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {PATCH_NOTES.map((entry, idx) => (
            <article
              key={entry.version}
              className={`p-4 rounded-md border space-y-2 ${
                idx === 0
                  ? 'bg-[#162032] border-[#38BDF8]/40'
                  : 'bg-[#161C28] border-[#242D3D]'
              }`}
            >
              <div className="flex items-baseline justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-mono font-semibold text-[#38BDF8]">
                    v{entry.version}
                  </span>
                  {idx === 0 && (
                    <span className="text-[10px] font-mono uppercase tracking-wider text-[#22C55E]">
                      Latest
                    </span>
                  )}
                </div>
                <span className="text-[11px] font-mono tabular-nums text-[#64748B]">
                  {entry.date}
                </span>
              </div>
              <h3 className="text-sm font-semibold text-[#F1F5F9]">
                {entry.title}
              </h3>
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                {entry.summary}
              </p>
              <ul className="space-y-1.5 pt-2 border-t border-[#242D3D]/70">
                {entry.changes.map((ch, cIdx) => (
                  <li
                    key={cIdx}
                    className="text-xs text-[#CBD5E1] leading-relaxed flex items-start gap-2"
                  >
                    <span className="text-[#38BDF8] mt-0.5 shrink-0" aria-hidden="true">
                      ·
                    </span>
                    <span>{ch}</span>
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}
