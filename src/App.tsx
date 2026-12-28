import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import {
  normalizeOpenUtauMode,
  type ArrangementProject,
  type BreathRule,
  type LanguageMode,
  type MelodyContour,
  type OpenUtauMode,
  type RhythmicDensity,
  type SynthEngine,
  type TimeSignature,
  type VocalNote,
  type VocalStyle,
} from './types/studio';
import { STUDIO_PRESETS } from './data/presets';
import {
  buildDefaultLanesForEngine,
  SYNTH_PROFILES,
} from './data/synthProfiles';
import { resolveVoicebank } from './data/voicebanks';
import { VocalPreviewEngine } from './utils/audioEngine';
import { midiToNoteName } from './utils/musicTheory';
import { parseStandardMidiFile } from './utils/midiParser';
import {
  findEquivalentLaneKey,
  recalibrateProjectForTarget,
} from './utils/recalibrate';
import {
  adaptNotesForTargetSpec,
  getPhoneticTargetSpec,
  isValidYamahaXSampa,
} from './utils/phonetics';
import { placeVocalArrangement } from './utils/vocalPlacer';
import { getExportFileName } from './utils/exporters';
import {
  isDesktopApp,
  openMidiFileWithPlatform,
  openVspProjectWithPlatform,
  parseVspProjectText,
  saveVspProject,
} from './utils/platform';
import { TopBar, type ActiveRightTab } from './components/TopBar';
import { LyricConfigRail } from './components/LyricConfigRail';
import { TransportBar } from './components/TransportBar';
import {
  PianoRollCanvas,
  MAX_ROLL_MIDI,
  MIN_ROLL_MIDI,
  type PianoRollHandle,
} from './components/PianoRollCanvas';
import { RightPanel } from './components/RightPanel';
import type {
  ApplySongLyricsPayload,
  ApplySongPitchPayload,
} from './components/SongImportPanel';
import { ExportModal } from './components/ExportModal';
import { Vst3Modal } from './components/Vst3Modal';
import { PatchNotesModal } from './components/PatchNotesModal';

const STORAGE_KEY = 'vocastudio_active_project_v1';
const LEGACY_STORAGE_KEY = 'vs_studio_active_project_v1';
const MAX_HISTORY = 50;

function loadInitialProject(): ArrangementProject {
  try {
    const saved =
      localStorage.getItem(STORAGE_KEY) ||
      localStorage.getItem(LEGACY_STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved) as ArrangementProject;
      if (parsed && Array.isArray(parsed.notes) && parsed.notes.length > 0) {
        const vb = resolveVoicebank(parsed.engine, parsed.voicebankId);
        const openUtauMode = normalizeOpenUtauMode(parsed.openUtauMode);
        let notes = parsed.notes;

        if (
          parsed.engine === 'piapro-studio' ||
          parsed.engine === 'vocaloid-4' ||
          parsed.engine === 'vocaloid-5' ||
          parsed.engine === 'vocaloid-6' ||
          parsed.engine === 'vocaloid-7'
        ) {
          const spec = getPhoneticTargetSpec(parsed.engine, vb, openUtauMode);
          const hasStale = notes.some(
            (n) =>
              !n.isBreath &&
              (!isValidYamahaXSampa(n.phoneme, n.language) ||
                /(?:^|\s)(?:e|\{|Q|A:|O:|I|i:|U|u:) r(?:\s|$)/.test(n.phoneme))
          );
          if (hasStale) {
            notes = adaptNotesForTargetSpec(notes, spec);
          }
        }

        return {
          ...parsed,
          notes,
          voicebankId: vb.id,
          openUtauMode,
          melodyContour: parsed.melodyContour || 'arch',
          rhythmicDensity: parsed.rhythmicDensity || 'balanced',
          breathRule: parsed.breathRule || 'line-break',
          midiGuide: parsed.midiGuide ?? null,
        };
      }
    }
  } catch {
    // Fallback to default preset
  }
  return {
    ...STUDIO_PRESETS[0],
    voicebankId: resolveVoicebank(STUDIO_PRESETS[0].engine).id,
    openUtauMode: 'continuous',
    melodyContour: 'arch',
    rhythmicDensity: 'balanced',
    breathRule: 'line-break',
    midiGuide: null,
  };
}

interface HistoryState {
  past: ArrangementProject[];
  present: ArrangementProject;
  future: ArrangementProject[];
}

export default function App() {
  const [history, setHistory] = useState<HistoryState>(() => ({
    past: [],
    present: loadInitialProject(),
    future: [],
  }));

  const project = history.present;

  const [activePresetId, setActivePresetId] = useState<string>(() => {
    const match = STUDIO_PRESETS.find((p) => p.id === project.id);
    return match ? match.id : 'custom';
  });

  const [activeTab, setActiveTab] = useState<ActiveRightTab>('tuning');
  const [activeLaneKey, setActiveLaneKey] = useState<string>(
    () => project.lanes[0]?.paramKey || 'pitchDeviation'
  );
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(
    () => project.notes[0]?.id || null
  );

  const [needsRetune, setNeedsRetune] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const activeVoicebank = useMemo(
    () => resolveVoicebank(project.engine, project.voicebankId),
    [project.engine, project.voicebankId]
  );

  const [showExportModal, setShowExportModal] = useState(false);
  const [showVst3Modal, setShowVst3Modal] = useState(false);
  const [showPresetsModal, setShowPresetsModal] = useState(false);
  const [showPatchNotesModal, setShowPatchNotesModal] = useState(false);
  const [hasDesktopUpdate, setHasDesktopUpdate] = useState(false);
  const [currentVspPath, setCurrentVspPath] = useState<string | null>(null);
  const currentVspName = useMemo(
    () => (currentVspPath ? currentVspPath.split(/[/\\]/).pop() || null : null),
    [currentVspPath]
  );

  // Gesture snapshot ref for clean 1-step Undo on drags & curve drawing
  const gestureStartSnapshotRef = useRef<ArrangementProject | null>(null);
  // Tracks whether the user has manually edited notes on the Piano Roll since last placement/preset load
  const hasManualNoteEditsRef = useRef<boolean>(false);

  // Transport, Eco Mode & Low-Spec Canvas Refs
  const pianoRollRef = useRef<PianoRollHandle | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastBeatUiSyncRef = useRef<number>(0);
  const audioRef = useRef<VocalPreviewEngine | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentBeat, setCurrentBeat] = useState(0);
  const [loop, setLoop] = useState(false);
  const [metronome, setMetronome] = useState(true);
  const [ecoMode, setEcoMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('vocastudio_eco_mode_v1');
      if (saved === 'true') return true;
      if (saved === 'false') return false;
      return typeof navigator !== 'undefined' && (navigator.hardwareConcurrency ?? 8) <= 4;
    } catch {
      return false;
    }
  });
  const [snapStep, setSnapStep] = useState(0.25);
  const [pxPerBeat, setPxPerBeat] = useState(110);

  if (!audioRef.current) {
    audioRef.current = new VocalPreviewEngine();
  }

  useEffect(() => {
    audioRef.current?.setEcoMode(ecoMode);
    try {
      localStorage.setItem('vocastudio_eco_mode_v1', String(ecoMode));
    } catch {
      // Ignore storage quota errors
    }
  }, [ecoMode]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
    } catch {
      // Ignore quota errors
    }
  }, [project]);

  useEffect(() => {
    return () => {
      audioRef.current?.stop();
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  const commitProject = useCallback(
    (
      updater: (prev: ArrangementProject) => ArrangementProject,
      recordHistory = true
    ) => {
      setHistory((curr) => {
        const nextPresent = updater(curr.present);
        if (!recordHistory) {
          return { ...curr, present: nextPresent };
        }
        const nextPast = [...curr.past, curr.present].slice(-MAX_HISTORY);
        return {
          past: nextPast,
          present: nextPresent,
          future: [],
        };
      });
    },
    []
  );

  const handleBeginGesture = useCallback(() => {
    gestureStartSnapshotRef.current = project;
  }, [project]);

  const handleEndGesture = useCallback(() => {
    const snapshot = gestureStartSnapshotRef.current;
    gestureStartSnapshotRef.current = null;
    if (!snapshot) return;
    setHistory((curr) => {
      if (snapshot === curr.present) return curr;
      const nextPast = [...curr.past, snapshot].slice(-MAX_HISTORY);
      return {
        past: nextPast,
        present: curr.present,
        future: [],
      };
    });
  }, []);

  const handleUndo = useCallback(() => {
    setHistory((curr) => {
      if (curr.past.length === 0) return curr;
      const previous = curr.past[curr.past.length - 1];
      const nextPast = curr.past.slice(0, -1);
      return {
        past: nextPast,
        present: previous,
        future: [curr.present, ...curr.future].slice(0, MAX_HISTORY),
      };
    });
    showToast('Undo');
  }, [showToast]);

  const handleRedo = useCallback(() => {
    setHistory((curr) => {
      if (curr.future.length === 0) return curr;
      const next = curr.future[0];
      const nextFuture = curr.future.slice(1);
      return {
        past: [...curr.past, curr.present].slice(-MAX_HISTORY),
        present: next,
        future: nextFuture,
      };
    });
    showToast('Redo');
  }, [showToast]);

  const totalBeats = useMemo(() => {
    const maxEnd = project.notes.reduce(
      (acc, n) => Math.max(acc, n.startBeat + n.durationBeats),
      8
    );
    return Math.ceil(maxEnd + 1);
  }, [project.notes]);

  const selectedNote = useMemo(
    () => project.notes.find((n) => n.id === selectedNoteId) || null,
    [project.notes, selectedNoteId]
  );

  const handleFrameBeat = useCallback((beat: number) => {
    pianoRollRef.current?.setPlayheadBeat(beat);
    const now = performance.now();
    if (now - lastBeatUiSyncRef.current >= 100) {
      lastBeatUiSyncRef.current = now;
      setCurrentBeat(beat);
    }
  }, []);

  const handleStopAudio = useCallback(() => {
    audioRef.current?.stop();
    setIsPlaying(false);
    setCurrentBeat(0);
    pianoRollRef.current?.setPlayheadBeat(0);
  }, []);

  const handleTogglePlay = useCallback(() => {
    if (isPlaying) {
      audioRef.current?.stop();
      setIsPlaying(false);
      return;
    }
    const startAt = currentBeat >= totalBeats - 0.1 ? 0 : currentBeat;
    lastBeatUiSyncRef.current = performance.now();
    setIsPlaying(true);
    audioRef.current?.play({
      notes: project.notes,
      lanes: project.lanes,
      bpm: project.bpm,
      timeSignature: project.timeSignature,
      startBeat: startAt,
      totalBeats,
      loop,
      metronome,
      onFrameBeat: handleFrameBeat,
      onEnded: () => {
        setIsPlaying(false);
        setCurrentBeat(0);
      },
    });
  }, [
    isPlaying,
    project.notes,
    project.lanes,
    project.bpm,
    project.timeSignature,
    currentBeat,
    totalBeats,
    loop,
    metronome,
    handleFrameBeat,
  ]);

  const handleScrubBeat = (beat: number) => {
    setCurrentBeat(beat);
    pianoRollRef.current?.setPlayheadBeat(beat);
    if (isPlaying) {
      lastBeatUiSyncRef.current = performance.now();
      audioRef.current?.play({
        notes: project.notes,
        lanes: project.lanes,
        bpm: project.bpm,
        timeSignature: project.timeSignature,
        startBeat: beat,
        totalBeats,
        loop,
        metronome,
        onFrameBeat: handleFrameBeat,
        onEnded: () => {
          setIsPlaying(false);
          setCurrentBeat(0);
        },
      });
    }
  };

  const handleLoadPreset = (presetId: string) => {
    if (presetId === 'custom') return;
    const found = STUDIO_PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    handleStopAudio();
    hasManualNoteEditsRef.current = false;
    setCurrentVspPath(null);
    commitProject(() => ({
      ...found,
      voicebankId: found.voicebankId || resolveVoicebank(found.engine).id,
      openUtauMode: normalizeOpenUtauMode(found.openUtauMode),
    }));
    setActivePresetId(found.id);
    setActiveLaneKey(found.lanes[0]?.paramKey || '');
    setSelectedNoteId(found.notes[0]?.id || null);
    setNeedsRetune(false);
    setErrorMsg(null);
    setShowPresetsModal(false);
    showToast(`Loaded "${found.title}" (${SYNTH_PROFILES[found.engine].shortName})`);
  };

  const applyLoadedVspProject = useCallback(
    (loaded: ArrangementProject, filePath?: string | null, fileName?: string) => {
      handleStopAudio();
      const vb = resolveVoicebank(loaded.engine, loaded.voicebankId);
      const openUtauMode = normalizeOpenUtauMode(loaded.openUtauMode);
      const normalized: ArrangementProject = {
        ...loaded,
        voicebankId: vb.id,
        openUtauMode,
        melodyContour: loaded.melodyContour || 'arch',
        rhythmicDensity: loaded.rhythmicDensity || 'balanced',
        breathRule: loaded.breathRule || 'line-break',
        midiGuide: loaded.midiGuide ?? null,
        lrcLines: loaded.lrcLines ?? null,
      };
      hasManualNoteEditsRef.current = false;
      setCurrentVspPath(filePath || null);
      setHistory({ past: [], present: normalized, future: [] });
      setActivePresetId('custom');
      setActiveLaneKey(normalized.lanes[0]?.paramKey || '');
      setSelectedNoteId(normalized.notes[0]?.id || null);
      setNeedsRetune(false);
      setErrorMsg(null);
      const sung = normalized.notes.filter((n) => !n.isBreath);
      if (sung.length > 0) {
        const avg = Math.round(
          sung.reduce((s, n) => s + n.midiPitch, 0) / sung.length
        );
        pianoRollRef.current?.scrollToMidi(avg);
      }
      showToast(
        `Opened "${fileName || normalized.title}" (${normalized.notes.length} blocks)`
      );
    },
    [handleStopAudio, showToast]
  );

  const handleNewArrangement = useCallback(() => {
    const base = STUDIO_PRESETS[0];
    handleStopAudio();
    hasManualNoteEditsRef.current = false;
    setCurrentVspPath(null);
    commitProject(() => ({
      ...base,
      id: `new-${Date.now()}`,
      title: 'Untitled Vocal Arrangement',
      voicebankId: resolveVoicebank(base.engine).id,
      openUtauMode: 'continuous',
      melodyContour: 'arch',
      rhythmicDensity: 'balanced',
      breathRule: 'line-break',
      midiGuide: null,
      lrcLines: null,
      updatedAt: new Date().toISOString(),
    }));
    setActivePresetId('custom');
    setActiveLaneKey(base.lanes[0]?.paramKey || '');
    setSelectedNoteId(base.notes[0]?.id || null);
    setNeedsRetune(false);
    setErrorMsg(null);
    showToast('Started a fresh arrangement');
  }, [commitProject, handleStopAudio, showToast]);

  const handleOpenVspProject = useCallback(async () => {
    setErrorMsg(null);
    try {
      const res = await openVspProjectWithPlatform();
      if (res.canceled || !res.project) return;
      applyLoadedVspProject(res.project, res.filePath, res.fileName);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Unable to open VocaStudio (.vsp) project file.'
      );
    }
  }, [applyLoadedVspProject]);

  const handleSaveVspProject = useCallback(
    async (saveAs = false) => {
      setErrorMsg(null);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
      } catch {
        // Ignore storage quota errors
      }
      try {
        const defaultName = getExportFileName(project, '.vsp');
        const res = await saveVspProject({
          project,
          defaultFileName: defaultName,
          currentPath: currentVspPath,
          saveAs,
        });
        if (res.canceled || !res.saved) return;
        if (res.filePath) {
          setCurrentVspPath(res.filePath);
          const nameOnly = res.filePath.split(/[/\\]/).pop() || defaultName;
          showToast(`Saved project (${nameOnly})`);
        } else {
          showToast(`Exported project file (${defaultName})`);
        }
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Unable to save VocaStudio (.vsp) project.'
        );
      }
    },
    [currentVspPath, project, showToast]
  );

  const applyTargetAdaptation = useCallback(
    (
      nextEngine: SynthEngine,
      nextVoicebankId: string,
      nextOpenUtauMode: OpenUtauMode
    ) => {
      const targetVb = resolveVoicebank(nextEngine, nextVoicebankId);
      const canReSplitCustom =
        !hasManualNoteEditsRef.current &&
        activePresetId === 'custom' &&
        project.lyrics.trim().length > 0;

      if (canReSplitCustom) {
        const placed = placeVocalArrangement({
          lyrics: project.lyrics,
          languageMode: project.languageMode,
          bpm: project.bpm,
          timeSignature: project.timeSignature,
          musicalKey: project.musicalKey,
          vocalStyle: project.vocalStyle,
          engine: nextEngine,
          voicebankId: targetVb.id,
          openUtauMode: nextOpenUtauMode,
          melodyContour: project.melodyContour || 'arch',
          rhythmicDensity: project.rhythmicDensity || 'balanced',
          breathRule: project.breathRule || 'line-break',
          midiGuideNotes: project.midiGuide?.notes || null,
          lrcLines: project.lrcLines || null,
        });

        commitProject((prev) => ({
          ...prev,
          engine: nextEngine,
          voicebankId: targetVb.id,
          openUtauMode: nextOpenUtauMode,
          notes: placed.notes,
          lanes: placed.lanes,
          recommendation: placed.recommendation,
          updatedAt: new Date().toISOString(),
        }));
        setActiveLaneKey((prevKey) =>
          findEquivalentLaneKey(prevKey, placed.lanes)
        );
        setSelectedNoteId((prevId) =>
          placed.notes.some((n) => n.id === prevId)
            ? prevId
            : placed.notes[0]?.id || null
        );
        setNeedsRetune(false);
        return {
          vb: targetVb,
          noteCount: placed.notes.length,
          foldedCount: 0,
        };
      }

      const presetSource =
        !hasManualNoteEditsRef.current && activePresetId !== 'custom'
          ? STUDIO_PRESETS.find((p) => p.id === activePresetId)
          : undefined;

      const snapshotForRecal: ArrangementProject = {
        ...project,
        notes: presetSource ? presetSource.notes : project.notes,
        lanes: presetSource ? presetSource.lanes : project.lanes,
        engine: nextEngine,
        voicebankId: targetVb.id,
        openUtauMode: nextOpenUtauMode,
      };
      const recal = recalibrateProjectForTarget(snapshotForRecal, targetVb);
      const fallbackLanes = buildDefaultLanesForEngine(nextEngine, totalBeats);

      commitProject((prev) => ({
        ...prev,
        engine: nextEngine,
        voicebankId: targetVb.id,
        openUtauMode: nextOpenUtauMode,
        notes: recal.notes,
        lanes: recal.lanes,
        recommendation: recal.recommendation,
        updatedAt: new Date().toISOString(),
      }));
      setActiveLaneKey((prevKey) =>
        findEquivalentLaneKey(prevKey, recal.lanes || fallbackLanes)
      );
      setSelectedNoteId((prevId) =>
        recal.notes.some((n) => n.id === prevId)
          ? prevId
          : recal.notes[0]?.id || null
      );
      setNeedsRetune(false);
      return {
        vb: targetVb,
        noteCount: recal.notes.length,
        foldedCount: recal.foldedCount,
      };
    },
    [activePresetId, commitProject, project, totalBeats]
  );

  const handleSelectEngine = (newEngine: SynthEngine) => {
    if (newEngine === project.engine) return;
    const mode = normalizeOpenUtauMode(project.openUtauMode);
    const defaultVb = resolveVoicebank(newEngine);
    const result = applyTargetAdaptation(newEngine, defaultVb.id, mode);
    showToast(
      `Switched & adapted ${result.noteCount} blocks for ${SYNTH_PROFILES[newEngine].shortName} (${result.vb.exportVoiceName})`
    );
  };

  const handleSelectVoicebank = (vbId: string) => {
    const vb = resolveVoicebank(project.engine, vbId);
    if (vb.id === activeVoicebank.id) return;
    const result = applyTargetAdaptation(
      project.engine,
      vb.id,
      normalizeOpenUtauMode(project.openUtauMode)
    );
    showToast(
      result.foldedCount > 0
        ? `Adapted ${vb.name} (${midiToNoteName(vb.minMidi)}–${midiToNoteName(vb.maxMidi)}, fitted ${result.foldedCount} notes)`
        : `Adapted ${result.noteCount} blocks for ${vb.name} (${midiToNoteName(vb.minMidi)}–${midiToNoteName(vb.maxMidi)})`
    );
  };

  const handleChangeOpenUtauMode = (mode: OpenUtauMode) => {
    if (project.engine === 'openutau') {
      const result = applyTargetAdaptation(
        'openutau',
        activeVoicebank.id,
        mode
      );
      const modeLabel =
        mode === 'vcv'
          ? 'Classic VCV'
          : mode === 'arpasing'
          ? 'ARPAsing EN'
          : 'Continuous Curves';
      showToast(
        `Adapted ${result.noteCount} blocks for OpenUTAU ${modeLabel}`
      );
      return;
    }

    commitProject((prev) => ({
      ...prev,
      openUtauMode: mode,
      updatedAt: new Date().toISOString(),
    }));
  };

  const handlePlaceVocalBlocks = () => {
    handleStopAudio();
    setErrorMsg(null);

    try {
      const contour = project.melodyContour || 'arch';
      const density = project.rhythmicDensity || 'balanced';
      const breathRule = project.breathRule || 'line-break';

      const placed = placeVocalArrangement({
        lyrics: project.lyrics,
        languageMode: project.languageMode,
        bpm: project.bpm,
        timeSignature: project.timeSignature,
        musicalKey: project.musicalKey,
        vocalStyle: project.vocalStyle,
        engine: project.engine,
        voicebankId: activeVoicebank.id,
        openUtauMode: normalizeOpenUtauMode(project.openUtauMode),
        melodyContour: contour,
        rhythmicDensity: density,
        breathRule,
        midiGuideNotes: project.midiGuide?.notes || null,
      });

      const nextProject: ArrangementProject = {
        ...project,
        id: `custom-${Date.now()}`,
        title: placed.title || 'Custom Vocal Arrangement',
        voicebankId: activeVoicebank.id,
        melodyContour: contour,
        rhythmicDensity: density,
        breathRule,
        notes: placed.notes,
        lanes: placed.lanes,
        recommendation: placed.recommendation,
        updatedAt: new Date().toISOString(),
      };

      hasManualNoteEditsRef.current = false;
      commitProject(() => nextProject);
      setActivePresetId('custom');
      setActiveLaneKey((prevKey) =>
        findEquivalentLaneKey(prevKey, nextProject.lanes)
      );
      setSelectedNoteId(nextProject.notes[0]?.id || null);
      setNeedsRetune(false);
      showToast(
        `Placed ${nextProject.notes.length} blocks (${
          placed.usedMidiGuide ? 'MIDI Guide' : contour
        }) for ${activeVoicebank.name}`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to place vocal blocks.'
      );
    }
  };

  const handleImportMidiBuffer = useCallback(
    (buf: ArrayBuffer, fileName: string) => {
      handleStopAudio();
      setErrorMsg(null);
      try {
        const parsedGuide = parseStandardMidiFile(buf, fileName);
        const nextBpm = parsedGuide.bpm ?? project.bpm;
        const nextTimeSig = parsedGuide.timeSignature ?? project.timeSignature;

        const placed = placeVocalArrangement({
          lyrics: project.lyrics,
          languageMode: project.languageMode,
          bpm: nextBpm,
          timeSignature: nextTimeSig,
          musicalKey: project.musicalKey,
          vocalStyle: project.vocalStyle,
          engine: project.engine,
          voicebankId: activeVoicebank.id,
          openUtauMode: normalizeOpenUtauMode(project.openUtauMode),
          melodyContour: project.melodyContour || 'arch',
          rhythmicDensity: project.rhythmicDensity || 'balanced',
          breathRule: project.breathRule || 'line-break',
          midiGuideNotes: parsedGuide.notes,
        });

        const nextProject: ArrangementProject = {
          ...project,
          id: `custom-${Date.now()}`,
          title: placed.title || project.title,
          bpm: nextBpm,
          timeSignature: nextTimeSig,
          voicebankId: activeVoicebank.id,
          midiGuide: parsedGuide,
          lrcLines: null,
          notes: placed.notes,
          lanes: placed.lanes,
          recommendation: placed.recommendation,
          updatedAt: new Date().toISOString(),
        };

        hasManualNoteEditsRef.current = false;
        commitProject(() => nextProject);
        setActivePresetId('custom');
        setActiveLaneKey((prevKey) =>
          findEquivalentLaneKey(prevKey, nextProject.lanes)
        );
        setSelectedNoteId(nextProject.notes[0]?.id || null);
        setNeedsRetune(false);
        showToast(
          `Imported "${fileName}" (${parsedGuide.notes.length} notes, ${nextBpm} BPM · ${nextTimeSig})`
        );
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Unable to read this Standard MIDI (.mid) file.'
        );
      }
    },
    [activeVoicebank.id, commitProject, handleStopAudio, project, showToast]
  );

  const handleImportMidiFile = async (file: File) => {
    try {
      const buf = await file.arrayBuffer();
      handleImportMidiBuffer(buf, file.name);
    } catch {
      setErrorMsg('Unable to read the selected Standard MIDI (.mid) file.');
    }
  };

  const handleRequestMidiImport = useCallback(async () => {
    try {
      const res = await openMidiFileWithPlatform();
      if (res.canceled || !res.buffer || !res.fileName) return;
      handleImportMidiBuffer(res.buffer, res.fileName);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Unable to open Standard MIDI (.mid) file.'
      );
    }
  }, [handleImportMidiBuffer]);

  const handleClearMidiGuide = () => {
    commitProject((prev) => ({
      ...prev,
      midiGuide: null,
      updatedAt: new Date().toISOString(),
    }));
    showToast('Cleared MIDI guide melody (using scale-locked contour presets)');
  };

  const handleInstantRecalibrate = () => {
    setErrorMsg(null);
    const recal = recalibrateProjectForTarget(project, activeVoicebank);
    commitProject((prev) => ({
      ...prev,
      notes: recal.notes,
      lanes: recal.lanes,
      recommendation: recal.recommendation,
      updatedAt: new Date().toISOString(),
    }));
    setActiveLaneKey((prevKey) => findEquivalentLaneKey(prevKey, recal.lanes));
    setNeedsRetune(false);
    showToast(
      recal.foldedCount > 0
        ? `Recalibrated ${activeVoicebank.name} (fitted ${recal.foldedCount} notes to official range)`
        : `Recalibrated curves for ${activeVoicebank.name}`
    );
  };

  const centerRollOnNotes = (notes: VocalNote[]) => {
    const sung = notes.filter((n) => !n.isBreath);
    if (sung.length === 0) return;
    const avgMidi = Math.round(
      sung.reduce((sum, n) => sum + n.midiPitch, 0) / sung.length
    );
    pianoRollRef.current?.scrollToMidi(avgMidi);
  };

  const handleApplyExtractedLyrics = (payload: ApplySongLyricsPayload) => {
    handleStopAudio();
    setErrorMsg(null);
    try {
      const nextBpm = payload.bpm || project.bpm;
      const nextTimeSig = payload.timeSignature || project.timeSignature;
      const nextKey = payload.musicalKey || project.musicalKey;
      const placed = placeVocalArrangement({
        lyrics: payload.lyrics,
        languageMode: project.languageMode,
        bpm: nextBpm,
        timeSignature: nextTimeSig,
        musicalKey: nextKey,
        vocalStyle: project.vocalStyle,
        engine: project.engine,
        voicebankId: activeVoicebank.id,
        openUtauMode: normalizeOpenUtauMode(project.openUtauMode),
        melodyContour: project.melodyContour || 'arch',
        rhythmicDensity: project.rhythmicDensity || 'balanced',
        breathRule: project.breathRule || 'line-break',
        midiGuideNotes:
          payload.lrcLines.length > 0 ? null : project.midiGuide?.notes || null,
        lrcLines: payload.lrcLines.length > 0 ? payload.lrcLines : null,
      });

      const nextProject: ArrangementProject = {
        ...project,
        id: `song-lyrics-${Date.now()}`,
        title: payload.title || placed.title,
        lyrics: payload.lyrics,
        bpm: nextBpm,
        timeSignature: nextTimeSig,
        musicalKey: nextKey,
        voicebankId: activeVoicebank.id,
        midiGuide: payload.lrcLines.length > 0 ? null : project.midiGuide ?? null,
        lrcLines: payload.lrcLines.length > 0 ? payload.lrcLines : null,
        notes: placed.notes,
        lanes: placed.lanes,
        recommendation: placed.recommendation,
        updatedAt: new Date().toISOString(),
      };

      hasManualNoteEditsRef.current = false;
      commitProject(() => nextProject);
      setActivePresetId('custom');
      setActiveLaneKey((prevKey) =>
        findEquivalentLaneKey(prevKey, nextProject.lanes)
      );
      setSelectedNoteId(nextProject.notes[0]?.id || null);
      setNeedsRetune(false);
      centerRollOnNotes(nextProject.notes);
      showToast(
        `Extracted lyrics for "${nextProject.title}" (${nextProject.notes.length} blocks, ${nextBpm} BPM · ${nextTimeSig}${
          payload.lrcLines.length > 0 ? ', LRC timed' : ''
        })`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Unable to apply extracted lyrics.'
      );
    }
  };

  const handleApplyExtractedPitch = (payload: ApplySongPitchPayload) => {
    handleStopAudio();
    setErrorMsg(null);
    try {
      const nextBpm = payload.detectedBpm || project.bpm;
      const nextTimeSig = payload.detectedTimeSignature || project.timeSignature;
      const nextKey = payload.musicalKey || project.musicalKey;
      const nextLyrics = payload.lyrics?.trim() ? payload.lyrics : project.lyrics;
      const placed = placeVocalArrangement({
        lyrics: nextLyrics,
        languageMode: project.languageMode,
        bpm: nextBpm,
        timeSignature: nextTimeSig,
        musicalKey: nextKey,
        vocalStyle: project.vocalStyle,
        engine: project.engine,
        voicebankId: activeVoicebank.id,
        openUtauMode: normalizeOpenUtauMode(project.openUtauMode),
        melodyContour: project.melodyContour || 'arch',
        rhythmicDensity: project.rhythmicDensity || 'balanced',
        breathRule: project.breathRule || 'line-break',
        lrcLines: payload.lrcLines && payload.lrcLines.length > 0 ? payload.lrcLines : null,
        extractedPitchNotes: payload.pitchResult.notes,
        preserveExtractedPitches: payload.preserveRange,
        previewDurationSec: payload.previewDurationSec ?? payload.pitchResult.analyzedSec,
      });

      const nextProject: ArrangementProject = {
        ...project,
        id: `song-pitch-${Date.now()}`,
        title: payload.title || project.title,
        lyrics: nextLyrics,
        bpm: nextBpm,
        timeSignature: nextTimeSig,
        musicalKey: nextKey,
        voicebankId: activeVoicebank.id,
        midiGuide: null,
        lrcLines: payload.lrcLines && payload.lrcLines.length > 0 ? payload.lrcLines : null,
        notes: placed.notes,
        lanes: placed.lanes,
        recommendation: placed.recommendation,
        updatedAt: new Date().toISOString(),
      };

      hasManualNoteEditsRef.current = false;
      commitProject(() => nextProject);
      setActivePresetId('custom');
      setActiveLaneKey((prevKey) =>
        findEquivalentLaneKey(prevKey, nextProject.lanes)
      );
      setSelectedNoteId(nextProject.notes[0]?.id || null);
      setNeedsRetune(false);
      centerRollOnNotes(nextProject.notes);
      const winNote =
        placed.matchedWindow && (placed.matchedWindow.totalLines ?? placed.matchedWindow.lineCount) > 0
          ? ` · ${placed.matchedWindow.totalLines ?? placed.matchedWindow.lineCount} lines kept from line 1`
          : '';
      showToast(
        `Copied vocal pitch (${nextProject.notes.filter((n) => !n.isBreath).length} notes at ${nextBpm} BPM · ${nextTimeSig}${winNote})`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Unable to map extracted vocal pitch.'
      );
    }
  };

  const handleApplyLyricsAndPitch = (
    payload: ApplySongPitchPayload & ApplySongLyricsPayload
  ) => {
    handleStopAudio();
    setErrorMsg(null);
    try {
      const nextBpm = payload.detectedBpm || payload.bpm || project.bpm;
      const nextTimeSig =
        payload.detectedTimeSignature || payload.timeSignature || project.timeSignature;
      const nextKey = payload.musicalKey || project.musicalKey;
      const placed = placeVocalArrangement({
        lyrics: payload.lyrics,
        languageMode: project.languageMode,
        bpm: nextBpm,
        timeSignature: nextTimeSig,
        musicalKey: nextKey,
        vocalStyle: project.vocalStyle,
        engine: project.engine,
        voicebankId: activeVoicebank.id,
        openUtauMode: normalizeOpenUtauMode(project.openUtauMode),
        melodyContour: project.melodyContour || 'arch',
        rhythmicDensity: project.rhythmicDensity || 'balanced',
        breathRule: project.breathRule || 'line-break',
        lrcLines: payload.lrcLines.length > 0 ? payload.lrcLines : null,
        extractedPitchNotes: payload.pitchResult.notes,
        preserveExtractedPitches: payload.preserveRange,
        previewDurationSec: payload.previewDurationSec ?? payload.pitchResult.analyzedSec,
      });

      const nextProject: ArrangementProject = {
        ...project,
        id: `song-full-${Date.now()}`,
        title: payload.title || placed.title,
        lyrics: payload.lyrics,
        bpm: nextBpm,
        timeSignature: nextTimeSig,
        musicalKey: nextKey,
        voicebankId: activeVoicebank.id,
        midiGuide: null,
        lrcLines: payload.lrcLines.length > 0 ? payload.lrcLines : null,
        notes: placed.notes,
        lanes: placed.lanes,
        recommendation: placed.recommendation,
        updatedAt: new Date().toISOString(),
      };

      hasManualNoteEditsRef.current = false;
      commitProject(() => nextProject);
      setActivePresetId('custom');
      setActiveLaneKey((prevKey) =>
        findEquivalentLaneKey(prevKey, nextProject.lanes)
      );
      setSelectedNoteId(nextProject.notes[0]?.id || null);
      setNeedsRetune(false);
      centerRollOnNotes(nextProject.notes);
      const winNote =
        placed.matchedWindow && (placed.matchedWindow.totalLines ?? placed.matchedWindow.lineCount) > 0
          ? ` · ${placed.matchedWindow.totalLines ?? placed.matchedWindow.lineCount} lines kept from line 1`
          : '';
      showToast(
        `Matched "${nextProject.title}" lyrics & vocal pitch (${nextBpm} BPM · ${nextTimeSig}${winNote})`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Unable to match song lyrics and vocal pitch.'
      );
    }
  };

  const handleUpdateNote = useCallback(
    (id: string, patch: Partial<VocalNote>, recordHistory = true) => {
      hasManualNoteEditsRef.current = true;
      commitProject(
        (prev) => ({
          ...prev,
          notes: prev.notes.map((n) => (n.id === id ? { ...n, ...patch } : n)),
          updatedAt: new Date().toISOString(),
        }),
        recordHistory
      );
    },
    [commitProject]
  );

  const handleDeleteNote = useCallback(
    (id: string) => {
      hasManualNoteEditsRef.current = true;
      commitProject((prev) => ({
        ...prev,
        notes: prev.notes.filter((n) => n.id !== id),
        updatedAt: new Date().toISOString(),
      }));
      if (selectedNoteId === id) {
        setSelectedNoteId(null);
      }
    },
    [commitProject, selectedNoteId]
  );

  const handleDuplicateNote = useCallback(
    (id: string) => {
      const target = project.notes.find((n) => n.id === id);
      if (!target) return;
      hasManualNoteEditsRef.current = true;
      const cloned: VocalNote = {
        ...target,
        id: `dup-${Date.now()}`,
        startBeat: Number((target.startBeat + target.durationBeats).toFixed(3)),
      };
      commitProject((prev) => ({
        ...prev,
        notes: [...prev.notes, cloned].sort(
          (a, b) => a.startBeat - b.startBeat
        ),
        updatedAt: new Date().toISOString(),
      }));
      setSelectedNoteId(cloned.id);
      showToast(`Duplicated "${target.lyric}"`);
    },
    [project.notes, commitProject, showToast]
  );

  const handleInsertBreathAfter = useCallback(
    (id: string) => {
      const target = project.notes.find((n) => n.id === id);
      if (!target) return;
      hasManualNoteEditsRef.current = true;
      const breathBeat = Number(
        (target.startBeat + target.durationBeats).toFixed(3)
      );
      const breathNote: VocalNote = {
        id: `br-${Date.now()}`,
        lyric: 'br',
        phoneme: 'br',
        language: target.language,
        startBeat: breathBeat,
        durationBeats: 0.35,
        midiPitch: target.midiPitch,
        velocity: 52,
        isBreath: true,
        onsetOffsetMs: 0,
        transitionStyle: 'crisp',
        vibrato: { depthCents: 0, rateHz: 5.0, onsetRatio: 1 },
        pitchPoints: [
          { offsetRatio: 0, cents: 0 },
          { offsetRatio: 1, cents: 0 },
        ],
        evecTag: 'Whisper',
        expressionHint: 'Manual breath marker',
      };

      commitProject((prev) => ({
        ...prev,
        notes: [...prev.notes, breathNote].sort(
          (a, b) => a.startBeat - b.startBeat
        ),
        updatedAt: new Date().toISOString(),
      }));
      setSelectedNoteId(breathNote.id);
    },
    [project.notes, commitProject]
  );

  const handleUpdateLanePoints = useCallback(
    (
      paramKey: string,
      points: Array<{ beat: number; value: number }>,
      recordHistory = true
    ) => {
      commitProject(
        (prev) => ({
          ...prev,
          lanes: prev.lanes.map((lane) =>
            lane.paramKey === paramKey ? { ...lane, points } : lane
          ),
          updatedAt: new Date().toISOString(),
        }),
        recordHistory
      );
    },
    [commitProject]
  );

  // Global Windows Keyboard Shortcuts Listener
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName || '';
      const isTextField =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target?.isContentEditable;

      const ctrlOrCmd = e.ctrlKey || e.metaKey;
      const keyLower = e.key.toLowerCase();

      // Ctrl+O: Open .vsp project
      if (ctrlOrCmd && keyLower === 'o') {
        e.preventDefault();
        void handleOpenVspProject();
        return;
      }

      // Ctrl+Shift+S: Save Project As (.vsp)
      if (ctrlOrCmd && e.shiftKey && keyLower === 's') {
        e.preventDefault();
        void handleSaveVspProject(true);
        return;
      }

      // Ctrl+S: Save project snapshot (and write .vsp file in desktop mode)
      if (ctrlOrCmd && !e.shiftKey && keyLower === 's') {
        e.preventDefault();
        if (isDesktopApp()) {
          void handleSaveVspProject(false);
        } else {
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
            showToast('Saved project snapshot locally (Ctrl+S)');
          } catch {
            showToast('Unable to save snapshot to local storage');
          }
        }
        return;
      }

      // Ctrl+E: Open Export modal
      if (ctrlOrCmd && keyLower === 'e') {
        e.preventDefault();
        setShowExportModal(true);
        return;
      }

      // Skip editing/playback shortcuts while typing in text inputs/textareas
      if (isTextField) return;

      // Ctrl+N: New arrangement
      if (ctrlOrCmd && keyLower === 'n') {
        e.preventDefault();
        handleNewArrangement();
        return;
      }

      // Ctrl+I: Import Standard MIDI
      if (ctrlOrCmd && keyLower === 'i') {
        e.preventDefault();
        void handleRequestMidiImport();
        return;
      }

      // Ctrl+Z -> Undo
      if (ctrlOrCmd && !e.shiftKey && keyLower === 'z') {
        e.preventDefault();
        handleUndo();
        return;
      }

      // Ctrl+Y or Ctrl+Shift+Z -> Redo
      if (
        (ctrlOrCmd && keyLower === 'y') ||
        (ctrlOrCmd && e.shiftKey && keyLower === 'z')
      ) {
        e.preventDefault();
        handleRedo();
        return;
      }

      // Ctrl+D -> Duplicate selected note
      if (ctrlOrCmd && keyLower === 'd') {
        e.preventDefault();
        if (selectedNoteId) {
          handleDuplicateNote(selectedNoteId);
        }
        return;
      }

      // Space -> Play / Pause audition
      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
        return;
      }

      // Delete / Backspace -> Delete selected note
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedNoteId) {
          e.preventDefault();
          handleDeleteNote(selectedNoteId);
        }
        return;
      }

      // Arrow keys -> Pitch / Beat nudge for selected note
      if (selectedNote) {
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          const step = e.shiftKey ? 12 : 1;
          const nextPitch = Math.min(MAX_ROLL_MIDI, selectedNote.midiPitch + step);
          handleUpdateNote(selectedNote.id, { midiPitch: nextPitch });
          audioRef.current?.auditionSinglePitch(nextPitch);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          const step = e.shiftKey ? 12 : 1;
          const nextPitch = Math.max(MIN_ROLL_MIDI, selectedNote.midiPitch - step);
          handleUpdateNote(selectedNote.id, { midiPitch: nextPitch });
          audioRef.current?.auditionSinglePitch(nextPitch);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          const nextBeat = Math.max(
            0,
            Number((selectedNote.startBeat - snapStep).toFixed(3))
          );
          handleUpdateNote(selectedNote.id, { startBeat: nextBeat });
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          const nextBeat = Number((selectedNote.startBeat + snapStep).toFixed(3));
          handleUpdateNote(selectedNote.id, { startBeat: nextBeat });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    project,
    selectedNoteId,
    selectedNote,
    snapStep,
    handleUndo,
    handleRedo,
    handleTogglePlay,
    handleDeleteNote,
    handleDuplicateNote,
    handleUpdateNote,
    handleOpenVspProject,
    handleSaveVspProject,
    handleNewArrangement,
    handleRequestMidiImport,
    showToast,
  ]);

  // Electron Desktop Menu & OS File-Association Listeners
  useEffect(() => {
    const desktop = window.vocastudioDesktop;
    if (!desktop?.isDesktop) return;

    void desktop.consumePendingOpenProject().then((payload) => {
      if (!payload) return;
      try {
        const parsed = parseVspProjectText(payload.content);
        applyLoadedVspProject(parsed, payload.filePath, payload.fileName);
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Unable to open the associated .vsp project file.'
        );
      }
    });

    const unsubOpen = desktop.onOpenProjectFromOS((payload) => {
      try {
        const parsed = parseVspProjectText(payload.content);
        applyLoadedVspProject(parsed, payload.filePath, payload.fileName);
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Unable to open the selected .vsp project file.'
        );
      }
    });

    const unsubMenu = desktop.onMenuCommand((cmd) => {
      switch (cmd) {
        case 'new-project':
          handleNewArrangement();
          break;
        case 'open-project':
          void handleOpenVspProject();
          break;
        case 'save-project':
          void handleSaveVspProject(false);
          break;
        case 'save-project-as':
          void handleSaveVspProject(true);
          break;
        case 'import-midi':
          void handleRequestMidiImport();
          break;
        case 'open-export':
          setShowExportModal(true);
          break;
        case 'open-vst3':
          setShowVst3Modal(true);
          break;
        case 'open-presets':
          setShowPresetsModal(true);
          break;
        case 'undo':
          handleUndo();
          break;
        case 'redo':
          handleRedo();
          break;
        case 'toggle-eco':
          setEcoMode((prev) => {
            const next = !prev;
            showToast(
              next
                ? 'Eco Mode enabled (lower Canvas DPR & lightweight DSP audio)'
                : 'Standard Studio Mode enabled'
            );
            return next;
          });
          break;
        case 'zoom-in':
          setPxPerBeat((z) => Math.min(180, z + 16));
          break;
        case 'zoom-out':
          setPxPerBeat((z) => Math.max(24, z - 16));
          break;
        case 'tab-tuning':
          setActiveTab('tuning');
          break;
        case 'tab-inspector':
          setActiveTab('inspector');
          break;
        case 'tab-song-import':
          setActiveTab('song-import');
          break;
        case 'tab-desktop-app':
          setActiveTab('desktop-app');
          break;
        case 'tab-patch-notes':
          setShowPatchNotesModal(true);
          break;
      }
    });

    const unsubUpdater = desktop.onUpdaterStateChanged?.((snap) => {
      const avail =
        snap.status === 'available' || snap.status === 'ready-to-install';
      setHasDesktopUpdate(avail);
    });

    desktop
      .getUpdaterState?.()
      .then((snap) => {
        const avail =
          snap.status === 'available' || snap.status === 'ready-to-install';
        setHasDesktopUpdate(avail);
        if (snap.justUpdatedFromVersion) {
          showToast(
            `Updated VocaStudio from v${snap.justUpdatedFromVersion} to v${snap.installedVersion}.`
          );
        }
      })
      .catch(() => {
        // Ignore updater probe errors on older builds
      });

    return () => {
      unsubOpen();
      unsubMenu();
      unsubUpdater?.();
    };
  }, [
    applyLoadedVspProject,
    handleNewArrangement,
    handleOpenVspProject,
    handleRedo,
    handleRequestMidiImport,
    handleSaveVspProject,
    handleUndo,
    showToast,
  ]);

  return (
    <div className="min-h-screen lg:h-screen flex flex-col bg-[#0B0E14] text-[#F1F5F9] overflow-x-hidden">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        isPatchNotesOpen={showPatchNotesModal}
        onOpenPatchNotes={() => setShowPatchNotesModal((v) => !v)}
        onOpenPresets={() => setShowPresetsModal(true)}
        onOpenVst3={() => setShowVst3Modal(true)}
        onOpenExport={() => setShowExportModal(true)}
        hasDesktopUpdate={hasDesktopUpdate}
        engine={project.engine}
      />

      {errorMsg && (
        <div
          role="alert"
          className="px-5 py-2.5 bg-[#450A0A]/80 border-b border-[#DC2626] text-xs text-[#FECACA] flex items-center justify-between gap-4"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-[#F87171] shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            aria-label="Dismiss error"
            className="text-[#FECACA] hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <main className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
        <LyricConfigRail
          title={project.title}
          lyrics={project.lyrics}
          languageMode={project.languageMode}
          bpm={project.bpm}
          timeSignature={project.timeSignature}
          musicalKey={project.musicalKey}
          vocalStyle={project.vocalStyle}
          engine={project.engine}
          voicebankId={activeVoicebank.id}
          openUtauMode={normalizeOpenUtauMode(project.openUtauMode)}
          melodyContour={project.melodyContour || 'arch'}
          rhythmicDensity={project.rhythmicDensity || 'balanced'}
          breathRule={project.breathRule || 'line-break'}
          midiGuide={project.midiGuide || null}
          activePresetId={activePresetId}
          currentVspName={currentVspName}
          onChangeLyrics={(lyrics) => {
            commitProject((p) => ({ ...p, lyrics }), false);
            setActivePresetId('custom');
          }}
          onChangeLanguageMode={(languageMode: LanguageMode) =>
            commitProject((p) => ({ ...p, languageMode }))
          }
          onChangeBpm={(bpm) => commitProject((p) => ({ ...p, bpm }))}
          onChangeTimeSignature={(timeSignature: TimeSignature) =>
            commitProject((p) => ({ ...p, timeSignature }))
          }
          onChangeMusicalKey={(musicalKey) =>
            commitProject((p) => ({ ...p, musicalKey }))
          }
          onChangeVocalStyle={(vocalStyle: VocalStyle) =>
            commitProject((p) => ({ ...p, vocalStyle }))
          }
          onSelectEngine={handleSelectEngine}
          onSelectVoicebank={handleSelectVoicebank}
          onChangeOpenUtauMode={handleChangeOpenUtauMode}
          onChangeMelodyContour={(melodyContour: MelodyContour) =>
            commitProject((p) => ({ ...p, melodyContour }))
          }
          onChangeRhythmicDensity={(rhythmicDensity: RhythmicDensity) =>
            commitProject((p) => ({ ...p, rhythmicDensity }))
          }
          onChangeBreathRule={(breathRule: BreathRule) =>
            commitProject((p) => ({ ...p, breathRule }))
          }
          onImportMidiFile={handleImportMidiFile}
          onRequestMidiImport={() => void handleRequestMidiImport()}
          onClearMidiGuide={handleClearMidiGuide}
          onLoadPreset={handleLoadPreset}
          onOpenProjectFile={() => void handleOpenVspProject()}
          onSaveProjectFile={(saveAs) => void handleSaveVspProject(saveAs)}
          onPlaceBlocks={handlePlaceVocalBlocks}
        />

        <div className="flex-1 min-w-0 flex flex-col min-h-[540px] lg:min-h-0 overflow-hidden">
          <TransportBar
            isPlaying={isPlaying}
            currentBeat={currentBeat}
            bpm={project.bpm}
            timeSignature={project.timeSignature}
            musicalKey={project.musicalKey}
            loop={loop}
            metronome={metronome}
            ecoMode={ecoMode}
            snapStep={snapStep}
            pxPerBeat={pxPerBeat}
            canUndo={history.past.length > 0}
            canRedo={history.future.length > 0}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onTogglePlay={handleTogglePlay}
            onStop={handleStopAudio}
            onToggleLoop={() => setLoop((v) => !v)}
            onToggleMetronome={() => setMetronome((v) => !v)}
            onToggleEcoMode={() => {
              setEcoMode((prev) => {
                const next = !prev;
                showToast(
                  next
                    ? 'Eco Mode enabled (lower Canvas DPR & lightweight DSP audio)'
                    : 'Standard Studio Mode enabled'
                );
                return next;
              });
            }}
            onChangeSnap={setSnapStep}
            onZoomIn={() => setPxPerBeat((z) => Math.min(180, z + 16))}
            onZoomOut={() => setPxPerBeat((z) => Math.max(24, z - 16))}
          />

          <PianoRollCanvas
            ref={pianoRollRef}
            notes={project.notes}
            lanes={project.lanes}
            activeLaneKey={activeLaneKey}
            selectedNoteId={selectedNoteId}
            initialBeat={currentBeat}
            snapStep={snapStep}
            pxPerBeat={pxPerBeat}
            timeSignature={project.timeSignature}
            engine={project.engine}
            activeVoicebank={activeVoicebank}
            ecoMode={ecoMode}
            onSelectNote={(id) => {
              setSelectedNoteId(id);
              setActiveTab((prev) =>
                prev === 'song-import' || prev === 'desktop-app'
                  ? prev
                  : 'inspector'
              );
            }}
            onBeginGesture={handleBeginGesture}
            onEndGesture={handleEndGesture}
            onUpdateNote={handleUpdateNote}
            onSelectLane={setActiveLaneKey}
            onUpdateLanePoints={handleUpdateLanePoints}
            onScrubBeat={handleScrubBeat}
            onAuditionKey={(midi) => audioRef.current?.auditionSinglePitch(midi)}
          />
        </div>

        <RightPanel
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          engine={project.engine}
          activeVoicebank={activeVoicebank}
          openUtauMode={normalizeOpenUtauMode(project.openUtauMode)}
          recommendation={project.recommendation}
          selectedNote={selectedNote}
          needsRetune={needsRetune}
          lyrics={project.lyrics}
          bpm={project.bpm}
          musicalKey={project.musicalKey}
          ecoMode={ecoMode}
          onInstantRecalibrate={handleInstantRecalibrate}
          onUpdateNote={(id, patch) => handleUpdateNote(id, patch, true)}
          onDeleteNote={handleDeleteNote}
          onDuplicateNote={handleDuplicateNote}
          onInsertBreathAfter={handleInsertBreathAfter}
          onAuditionPitch={(midi) => audioRef.current?.auditionSinglePitch(midi)}
          onApplyExtractedLyrics={handleApplyExtractedLyrics}
          onApplyExtractedPitch={handleApplyExtractedPitch}
          onApplyLyricsAndPitch={handleApplyLyricsAndPitch}
          onOpenVst3={() => setShowVst3Modal(true)}
          onNotify={showToast}
        />
      </main>

      {showExportModal && (
        <ExportModal
          project={project}
          onClose={() => setShowExportModal(false)}
          onExportSuccess={showToast}
        />
      )}

      {showVst3Modal && (
        <Vst3Modal
          project={project}
          onClose={() => setShowVst3Modal(false)}
          onNotify={showToast}
        />
      )}

      {showPatchNotesModal && (
        <PatchNotesModal onClose={() => setShowPatchNotesModal(false)} />
      )}

      {showPresetsModal && (
        <div
          className="fixed inset-0 z-50 bg-[#0B0E14]/80 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="presets-modal-title"
        >
          <div className="w-full max-w-lg rounded-lg bg-[#111620] border border-[#242D3D] overflow-hidden">
            <div className="px-5 py-4 border-b border-[#242D3D] flex items-center justify-between">
              <h2
                id="presets-modal-title"
                className="font-display text-base font-semibold text-[#F1F5F9]"
              >
                Starter Vocal Arrangements
              </h2>
              <button
                type="button"
                onClick={() => setShowPresetsModal(false)}
                aria-label="Close presets modal"
                className="p-1.5 rounded text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-2.5">
              {STUDIO_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleLoadPreset(preset.id)}
                  className="w-full text-left p-3.5 rounded-md bg-[#161C28] border border-[#242D3D] hover:border-[#38BDF8] transition-colors cursor-pointer space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-[#F1F5F9]">
                      {preset.title}
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-[#38BDF8]">
                      {SYNTH_PROFILES[preset.engine].name}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-[#64748B]">
                    {preset.bpm} BPM · {preset.musicalKey} · {preset.notes.length}{' '}
                    notes
                  </div>
                  <p className="text-xs text-[#94A3B8] truncate">
                    {preset.lyrics.replace(/\n/g, ' / ')}
                  </p>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {toastMsg && (
        <div
          role="status"
          className="fixed bottom-4 right-4 z-50 px-4 py-2.5 rounded-md bg-[#161C28] border border-[#22C55E]/70 text-xs font-medium text-[#F1F5F9] flex items-center gap-2 shadow-lg"
        >
          <CheckCircle2 className="w-4 h-4 text-[#22C55E] shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}
    </div>
  );
}
