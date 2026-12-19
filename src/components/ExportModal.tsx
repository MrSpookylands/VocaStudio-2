import { Download, FileCode2, FileMusic, X } from 'lucide-react';
import { useState } from 'react';
import type { ArrangementProject } from '../types/studio';
import { SYNTH_PROFILES } from '../data/synthProfiles';
import {
  buildFLStudioPyScript,
  buildOpenUtauUstxYaml,
  buildStandardMidiBlob,
  buildSynthesizerVJson,
  buildVocaloidVprBlob,
  buildVsqxXml,
  getExportFileName,
} from '../utils/exporters';
import { saveOutputFile } from '../utils/platform';

interface ExportModalProps {
  project: ArrangementProject;
  onClose: () => void;
  onExportSuccess: (message: string) => void;
}

export function ExportModal({
  project,
  onClose,
  onExportSuccess,
}: ExportModalProps) {
  const [busy, setBusy] = useState(false);
  const activeProfile = SYNTH_PROFILES[project.engine];

  const handleDownloadMidi = async (ext: '.mid' | '.midi' = '.mid') => {
    const includeLyricsAndPitch = ext === '.mid';
    const blob = buildStandardMidiBlob(project, { includeLyricsAndPitch });
    const filename = getExportFileName(project, ext);
    const res = await saveOutputFile({
      filename,
      data: blob,
      mimeType: 'audio/midi',
    });
    if (!res.saved) return;
    onExportSuccess(
      includeLyricsAndPitch
        ? `Exported Standard MIDI (${filename})`
        : `Exported Clean Piano Roll MIDI (${filename})`
    );
  };

  const handleDownloadPyScript = async () => {
    const script = buildFLStudioPyScript(project);
    const filename = getExportFileName(project, '.pyscript');
    const res = await saveOutputFile({
      filename,
      data: script,
      mimeType: 'text/x-python',
    });
    if (!res.saved) return;
    onExportSuccess(`Exported FL Studio Piano Roll Script (${filename})`);
  };

  const handleDownloadSynthFile = async (
    format: 'svp' | 'ustx' | 'vpr-5' | 'vpr-6' | 'vpr-7' | 'vsqx'
  ) => {
    setBusy(true);
    try {
      if (format === 'svp') {
        const json = buildSynthesizerVJson(project);
        const filename = getExportFileName(project, '.svp');
        const res = await saveOutputFile({
          filename,
          data: json,
          mimeType: 'application/json',
        });
        if (res.saved) {
          onExportSuccess(`Exported Synthesizer V project (${filename})`);
        }
      } else if (format === 'ustx') {
        const yaml = buildOpenUtauUstxYaml(project);
        const filename = getExportFileName(project, '.ustx');
        const res = await saveOutputFile({
          filename,
          data: yaml,
          mimeType: 'text/yaml',
        });
        if (res.saved) {
          onExportSuccess(`Exported OpenUTAU project (${filename})`);
        }
      } else if (format.startsWith('vpr-')) {
        const major = format === 'vpr-5' ? 5 : format === 'vpr-7' ? 7 : 6;
        const blob = await buildVocaloidVprBlob(project, major);
        const filename = getExportFileName(project, `-v${major}.vpr`);
        const res = await saveOutputFile({
          filename,
          data: blob,
          mimeType: 'application/octet-stream',
        });
        if (res.saved) {
          onExportSuccess(`Exported Vocaloid ${major} project (${filename})`);
        }
      } else {
        const xml = buildVsqxXml(project);
        const filename = getExportFileName(project, '.vsqx');
        const res = await saveOutputFile({
          filename,
          data: xml,
          mimeType: 'application/xml',
        });
        if (res.saved) {
          onExportSuccess(`Exported VSQx sequence (${filename})`);
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const primarySynthFormat: 'svp' | 'ustx' | 'vpr-5' | 'vpr-6' | 'vpr-7' | 'vsqx' =
    project.engine === 'synthesizer-v'
      ? 'svp'
      : project.engine === 'openutau'
      ? 'ustx'
      : project.engine === 'vocaloid-5'
      ? 'vpr-5'
      : project.engine === 'vocaloid-6'
      ? 'vpr-6'
      : project.engine === 'vocaloid-7'
      ? 'vpr-7'
      : 'vsqx';

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0B0E14]/80 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
    >
      <div className="w-full max-w-2xl rounded-lg bg-[#111620] border border-[#242D3D] overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-5 py-4 border-b border-[#242D3D] flex items-center justify-between shrink-0">
          <div>
            <h2
              id="export-modal-title"
              className="font-display text-base font-semibold text-[#F1F5F9]"
            >
              Cross-Synthesizer & FL Studio Export
            </h2>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              {project.title} · {project.notes.length} notes · {project.bpm} BPM
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export modal"
            className="p-1.5 rounded text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {/* Highlighted Active Engine Format */}
          <div className="p-4 rounded-md bg-[#161C28] border border-[#38BDF8]/60 flex items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-sm font-semibold text-[#F1F5F9]">
                Active Preset: {activeProfile.nativeExportLabel}
              </div>
              <p className="text-xs text-[#94A3B8]">
                Includes phrased note placements, locked phonemes, vibrato, and {activeProfile.shortName} automation curves.
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => handleDownloadSynthFile(primarySynthFormat)}
              className="px-4 py-2 rounded-md bg-[#38BDF8] text-[#0B0E14] text-xs font-semibold hover:bg-[#7DD3FC] transition-colors shrink-0 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download {activeProfile.nativeExportExt}</span>
            </button>
          </div>

          {/* All Synth & MIDI Formats Cross-Export */}
          <div className="p-4 rounded-md bg-[#161C28] border border-[#242D3D] space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#F1F5F9]">
                All Vocal Synthesizer & MIDI Formats
              </span>
              <span className="text-[11px] text-[#64748B]">
                Export any format regardless of active preset
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => handleDownloadSynthFile('svp')}
                className="px-3 py-2 rounded bg-[#0B0E14] border border-[#242D3D] text-left hover:border-[#38BDF8] transition-colors cursor-pointer"
              >
                <div className="text-xs font-semibold text-[#F1F5F9]">
                  Synthesizer V
                </div>
                <div className="text-[11px] font-mono text-[#38BDF8]">.svp</div>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => handleDownloadSynthFile('ustx')}
                className="px-3 py-2 rounded bg-[#0B0E14] border border-[#242D3D] text-left hover:border-[#38BDF8] transition-colors cursor-pointer"
              >
                <div className="text-xs font-semibold text-[#F1F5F9]">
                  OpenUTAU
                </div>
                <div className="text-[11px] font-mono text-[#38BDF8]">.ustx</div>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => handleDownloadSynthFile('vpr-7')}
                className="px-3 py-2 rounded bg-[#0B0E14] border border-[#242D3D] text-left hover:border-[#38BDF8] transition-colors cursor-pointer"
              >
                <div className="text-xs font-semibold text-[#F1F5F9]">
                  Vocaloid 7
                </div>
                <div className="text-[11px] font-mono text-[#38BDF8]">.vpr</div>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => handleDownloadSynthFile('vpr-6')}
                className="px-3 py-2 rounded bg-[#0B0E14] border border-[#242D3D] text-left hover:border-[#38BDF8] transition-colors cursor-pointer"
              >
                <div className="text-xs font-semibold text-[#F1F5F9]">
                  Vocaloid 6
                </div>
                <div className="text-[11px] font-mono text-[#38BDF8]">.vpr</div>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => handleDownloadSynthFile('vpr-5')}
                className="px-3 py-2 rounded bg-[#0B0E14] border border-[#242D3D] text-left hover:border-[#38BDF8] transition-colors cursor-pointer"
              >
                <div className="text-xs font-semibold text-[#F1F5F9]">
                  Vocaloid 5
                </div>
                <div className="text-[11px] font-mono text-[#38BDF8]">.vpr</div>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => handleDownloadSynthFile('vsqx')}
                className="px-3 py-2 rounded bg-[#0B0E14] border border-[#242D3D] text-left hover:border-[#38BDF8] transition-colors cursor-pointer"
              >
                <div className="text-xs font-semibold text-[#F1F5F9]">
                  V4 / Piapro Studio
                </div>
                <div className="text-[11px] font-mono text-[#38BDF8]">.vsqx</div>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => handleDownloadMidi('.mid')}
                className="px-3 py-2 rounded bg-[#0B0E14] border border-[#242D3D] text-left hover:border-[#38BDF8] transition-colors cursor-pointer"
              >
                <div className="text-xs font-semibold text-[#F1F5F9]">
                  Vocal MIDI
                </div>
                <div className="text-[11px] font-mono text-[#38BDF8]">.mid</div>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => handleDownloadMidi('.midi')}
                className="px-3 py-2 rounded bg-[#0B0E14] border border-[#242D3D] text-left hover:border-[#38BDF8] transition-colors cursor-pointer"
              >
                <div className="text-xs font-semibold text-[#F1F5F9]">
                  Clean MIDI
                </div>
                <div className="text-[11px] font-mono text-[#38BDF8]">.midi</div>
              </button>
            </div>
          </div>

          {/* FL Studio Piano Roll Script */}
          <div className="p-4 rounded-md bg-[#161C28] border border-[#242D3D] flex items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#F1F5F9]">
                <FileCode2 className="w-4 h-4 text-[#F59E0B]" />
                <span>FL Studio Piano Roll Script (.pyscript)</span>
              </div>
              <p className="text-xs text-[#94A3B8]">
                Drops exact PPQ-aligned vocal timing, velocities, and color-coded breath markers into FL Studio 21.1+.
              </p>
            </div>
            <button
              type="button"
              onClick={handleDownloadPyScript}
              className="px-3.5 py-2 rounded-md bg-[#1E293B] border border-[#334155] text-xs font-semibold text-[#F1F5F9] hover:border-[#38BDF8] transition-colors shrink-0 cursor-pointer whitespace-nowrap"
            >
              Download .pyscript
            </button>
          </div>

          {/* Standard MIDI */}
          <div className="p-4 rounded-md bg-[#161C28] border border-[#242D3D] flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1 min-w-0 flex-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#F1F5F9]">
                <FileMusic className="w-4 h-4 text-[#38BDF8]" />
                <span>Standard MIDI (.mid / .midi)</span>
              </div>
              <p className="text-xs text-[#94A3B8]">
                Universal SMF with time signature, embedded lyrics (FF 05) + pitch wheel (.mid), or clean piano roll notes (.midi).
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleDownloadMidi('.mid')}
                className="px-3.5 py-2 rounded-md bg-[#1E293B] border border-[#334155] text-xs font-semibold text-[#F1F5F9] hover:border-[#38BDF8] transition-colors cursor-pointer whitespace-nowrap"
              >
                Download .mid
              </button>
              <button
                type="button"
                onClick={() => handleDownloadMidi('.midi')}
                className="px-3.5 py-2 rounded-md bg-[#0B0E14] border border-[#242D3D] text-xs font-semibold text-[#CBD5E1] hover:border-[#38BDF8] transition-colors cursor-pointer whitespace-nowrap"
              >
                Download .midi
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
