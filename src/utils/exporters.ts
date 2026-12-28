import JSZip from 'jszip';
import type { ArrangementProject, VocalNote } from '../types/studio';
import {
  bakePitchCurveCentsFromNotes,
  evaluateNoteCentsAtRatio,
  getTimeSignatureParts,
} from './musicTheory';
import { resolveVoicebank } from '../data/voicebanks';
import {
  adaptNotesForTargetSpec,
  getPhoneticTargetSpec,
  isValidSynthVPhoneme,
  isValidYamahaXSampa,
  KANA_TO_ROMAJI,
  kanaRomajiToSynthVPhonemes,
  splitJapaneseWordIntoKanaMoras,
} from './phonetics';
import {
  VST3_MAX_STATE_JSON_BYTES,
  VST3_PROCESSOR_CLASS_ID,
  VST3_STATE_FORMAT_VERSION,
  VST3_STATE_MAGIC,
  type Vst3StatePayload,
} from '../../shared/vst3Constants';

function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'vocastudio-vocal'
  );
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function sanitizeCdata(str: string, fallback = 'la'): string {
  const cleaned = str
    .replace(/[\x00-\x1F\x7F]/g, '')
    .replace(/]]>/g, '')
    .trim();
  return cleaned || fallback;
}

/**
 * Resolves the vocal pitch deviation curve in cents for export.
 * 1. Uses any existing pitch automation lane (pitchDeviation / pitd / pitchBend / pit)
 *    if it contains meaningful non-zero edits, preserving user modifications verbatim.
 * 2. Otherwise automatically bakes per-note pitchPoints from project.notes so copied
 *    or preset vocal pitch contours are never dropped during export.
 */
function resolveExportPitchCurveCents(
  project: ArrangementProject,
  maxCents = 600
): Array<{ beat: number; cents: number }> {
  const pitchKeys = ['pitchdeviation', 'pitd', 'pitchbend', 'pit'];
  const preferredLane =
    project.lanes.find((l) => l.paramKey.toLowerCase() === 'pitchdeviation') ||
    project.lanes.find((l) => pitchKeys.includes(l.paramKey.toLowerCase()));

  if (preferredLane && preferredLane.points && preferredLane.points.length >= 2) {
    const key = preferredLane.paramKey.toLowerCase();
    const is14Bit = key === 'pitchbend' || key === 'pit';
    const converted = preferredLane.points
      .filter((pt) => Number.isFinite(pt.beat) && Number.isFinite(pt.value))
      .sort((a, b) => a.beat - b.beat)
      .map((pt) => ({
        beat: Math.max(0, pt.beat),
        cents: clamp(is14Bit ? (pt.value / 8191) * 400 : pt.value, -maxCents, maxCents),
      }));

    if (converted.some((pt) => Math.abs(pt.cents) >= 1)) {
      return converted;
    }
  }

  return bakePitchCurveCentsFromNotes(project.notes, maxCents);
}

export function triggerFileDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/* ============================================================================
 * 1. FL Studio Piano Roll Python Script (.pyscript)
 * ========================================================================== */
function sanitizePyComment(value: string | undefined): string {
  return String(value || '')
    .replace(/[\r\n#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildFLStudioPyScript(
  project: ArrangementProject,
  options: { clearExisting?: boolean } = {}
): string {
  const clearExisting = options.clearExisting ?? true;
  const safeTitle = sanitizePyComment(project.title || 'Untitled Arrangement');
  const safeEngine = sanitizePyComment(project.engine);
  const safeKey = sanitizePyComment(project.musicalKey);

  const lines: string[] = [
    'import flpianoroll as flp',
    '',
    `# VocaStudio Arrangement: ${safeTitle}`,
    `# Target Engine: ${safeEngine} | Tempo: ${project.bpm} BPM | Key: ${safeKey}`,
    '# Drop into: Documents/Image-Line/FL Studio/Settings/Piano roll scripts/',
    '',
    'def apply():',
    '    ppq = flp.score.PPQ',
    ...(clearExisting
      ? ['    flp.score.clear()']
      : ['    # Keeping existing Piano Roll notes (append mode)']),
    '',
  ];

  project.notes.forEach((n, idx) => {
    const velNorm = Math.max(
      0.1,
      Math.min(1.0, Number((n.velocity / 127).toFixed(3)))
    );
    const colorGroup = n.isBreath
      ? 2
      : n.transitionStyle === 'overshoot'
      ? 1
      : 0;
    const safeLyric = sanitizePyComment(n.lyric);
    const safePhoneme = sanitizePyComment(n.phoneme);
    const safeHint = sanitizePyComment(n.expressionHint || n.transitionStyle);
    lines.push(
      `    # Note ${idx + 1}: "${safeLyric}" [${safePhoneme}] (${safeHint})`,
      `    n_${idx} = flp.Note()`,
      `    n_${idx}.number = ${clamp(Math.round(n.midiPitch), 0, 127)}`,
      `    n_${idx}.time = int(round(${Math.max(0, n.startBeat).toFixed(4)} * ppq))`,
      `    n_${idx}.length = max(12, int(round(${Math.max(0.05, n.durationBeats).toFixed(4)} * ppq)))`,
      `    n_${idx}.velocity = ${velNorm}`,
      `    n_${idx}.color = ${colorGroup}`,
      `    flp.score.addNote(n_${idx})`,
      ''
    );
  });

  return lines.join('\n');
}

/* ============================================================================
 * 2. Standard MIDI (.mid with Lyrics & Pitch Bend, or clean .midi)
 * ========================================================================== */
function writeVarLen(value: number): number[] {
  let buffer = value & 0x7f;
  const bytes: number[] = [];
  while ((value >>= 7) > 0) {
    buffer <<= 8;
    buffer |= (value & 0x7f) | 0x80;
  }
  while (true) {
    bytes.push(buffer & 0xff);
    if (buffer & 0x80) buffer >>= 8;
    else break;
  }
  return bytes;
}

export function buildStandardMidiBlob(
  project: ArrangementProject,
  options: { includeLyricsAndPitch?: boolean } = {}
): Blob {
  const includeLyricsAndPitch = options.includeLyricsAndPitch ?? true;
  const PPQ = 480;
  const encoder = new TextEncoder();
  const { numer, denom } = getTimeSignatureParts(project.timeSignature);
  const denomPow = denom === 8 ? 3 : 2;

  interface MidiEvent {
    tick: number;
    priority: number; // 0=MetaHeader, 1=NoteOff, 2=PitchReset, 3=Lyric, 4=NoteOn, 5=PitchMod
    data: number[];
  }

  const events: MidiEvent[] = [];

  const mpqn = Math.round(60000000 / Math.max(40, project.bpm));
  events.push({
    tick: 0,
    priority: 0,
    data: [
      0xff,
      0x51,
      0x03,
      (mpqn >> 16) & 0xff,
      (mpqn >> 8) & 0xff,
      mpqn & 0xff,
    ],
  });

  // Time signature meta-event (FF 58 04 nn dd cc bb)
  events.push({
    tick: 0,
    priority: 0,
    data: [0xff, 0x58, 0x04, numer & 0xff, denomPow & 0xff, 0x18, 0x08],
  });

  const titleBytes = Array.from(
    encoder.encode(project.title || 'VocaStudio Vocal')
  );
  events.push({
    tick: 0,
    priority: 0,
    data: [0xff, 0x03, ...writeVarLen(titleBytes.length), ...titleBytes],
  });

  const pbsSemitones = 2;

  for (const note of project.notes) {
    if (!includeLyricsAndPitch && note.isBreath) {
      continue;
    }

    const startTick = Math.max(0, Math.round(note.startBeat * PPQ));
    const endTick = Math.max(
      startTick + 24,
      Math.round((note.startBeat + note.durationBeats) * PPQ)
    );
    const pitch = clamp(Math.round(note.midiPitch), 0, 127);

    if (includeLyricsAndPitch) {
      const lyricBytes = Array.from(encoder.encode(note.lyric));
      events.push({
        tick: startTick,
        priority: 3,
        data: [0xff, 0x05, ...writeVarLen(lyricBytes.length), ...lyricBytes],
      });
    }

    events.push({
      tick: startTick,
      priority: 4,
      data: [
        0x90,
        pitch & 0x7f,
        clamp(Math.round(note.velocity), 1, 127),
      ],
    });

    if (includeLyricsAndPitch && !note.isBreath) {
      const steps = 6;
      for (let s = 0; s <= steps; s++) {
        const ratio = s / steps;
        const tick = Math.round(startTick + (endTick - startTick) * ratio);
        const cents = evaluateNoteCentsAtRatio(note, ratio);
        const norm = Math.max(-1, Math.min(1, cents / (pbsSemitones * 100)));
        const val14 = Math.round(8192 + norm * 8191);
        const lsb = val14 & 0x7f;
        const msb = (val14 >> 7) & 0x7f;
        events.push({ tick, priority: 5, data: [0xe0, lsb, msb] });
      }
      events.push({
        tick: endTick,
        priority: 2,
        data: [0xe0, 0x00, 0x40],
      });
    }

    events.push({
      tick: endTick,
      priority: 1,
      data: [0x80, pitch & 0x7f, 0x00],
    });
  }

  // Deterministic ordering prevents NoteOn colliding ahead of NoteOff at identical ticks
  events.sort((a, b) => a.tick - b.tick || a.priority - b.priority);

  const trackBytes: number[] = [];
  let prevTick = 0;
  for (const ev of events) {
    const delta = Math.max(0, ev.tick - prevTick);
    prevTick = ev.tick;
    trackBytes.push(...writeVarLen(delta), ...ev.data);
  }
  trackBytes.push(0x00, 0xff, 0x2f, 0x00);

  const header = [
    0x4d,
    0x54,
    0x68,
    0x64,
    0x00,
    0x00,
    0x00,
    0x06,
    0x00,
    0x00,
    0x00,
    0x01,
    (PPQ >> 8) & 0xff,
    PPQ & 0xff,
  ];

  const trackLen = trackBytes.length;
  const trackHeader = [
    0x4d,
    0x54,
    0x72,
    0x6b,
    (trackLen >> 24) & 0xff,
    (trackLen >> 16) & 0xff,
    (trackLen >> 8) & 0xff,
    trackLen & 0xff,
  ];

  const full = new Uint8Array([...header, ...trackHeader, ...trackBytes]);
  return new Blob([full], { type: 'audio/midi' });
}

/* ============================================================================
 * 3. Synthesizer V Project (.svp) JSON
 * ========================================================================== */
export function buildSynthesizerVJson(project: ArrangementProject): string {
  const BL_PER_BEAT = 705600000;
  const { numer, denom } = getTimeSignatureParts(project.timeSignature);
  const safeBpm = clamp(project.bpm || 120, 40, 260);

  const sourceVb = resolveVoicebank(project.engine, project.voicebankId);
  const hasJpNotes = project.notes.some(
    (n) =>
      !n.isBreath &&
      (n.language === 'jp' || /[\u3040-\u30ff\u4e00-\u9faf]/.test(n.lyric))
  );
  const hasEnNotes = project.notes.some(
    (n) =>
      !n.isBreath &&
      n.language === 'en' &&
      !/[\u3040-\u30ff\u4e00-\u9faf]/.test(n.lyric)
  );

  // Pick a genuine Synthesizer V voice database when exporting from another engine
  const effectiveVb =
    project.engine === 'synthesizer-v'
      ? sourceVb
      : resolveVoicebank(
          'synthesizer-v',
          hasJpNotes && !hasEnNotes
            ? 'sv-mai'
            : hasJpNotes && hasEnNotes
            ? 'sv-solaria'
            : sourceVb.language === 'jp'
            ? 'sv-mai'
            : 'sv-solaria'
        );

  const isJpDb =
    effectiveVb.language === 'jp' ||
    (effectiveVb.language === 'multilingual' &&
      (project.languageMode === 'jp' || (hasJpNotes && !hasEnNotes)));

  const svEnSpec = getPhoneticTargetSpec(
    'synthesizer-v',
    resolveVoicebank('synthesizer-v', 'sv-solaria'),
    'continuous'
  );
  const svJpSpec = getPhoneticTargetSpec(
    'synthesizer-v',
    resolveVoicebank('synthesizer-v', 'sv-mai'),
    'continuous'
  );

  const normalizedNotes: VocalNote[] = project.notes.flatMap((n) => {
    if (n.isBreath) return [n];

    const looksJp =
      n.language === 'jp' || /[\u3040-\u30ff\u4e00-\u9faf]/.test(n.lyric);

    if (looksJp) {
      const hasKanjiOrVcvPrefix =
        /[\u4e00-\u9faf]/.test(n.lyric) ||
        /^[a-z-]\s+/i.test(n.lyric.trim()) ||
        !/^[\u3040-\u309f]+$/.test(n.lyric.trim());

      if (
        project.engine === 'synthesizer-v' &&
        !hasKanjiOrVcvPrefix &&
        isValidSynthVPhoneme(n.phoneme, 'jp')
      ) {
        return [n];
      }
      return adaptNotesForTargetSpec([n], svJpSpec);
    }

    if (
      project.engine === 'synthesizer-v' &&
      isValidSynthVPhoneme(n.phoneme, 'en')
    ) {
      return [n];
    }
    return adaptNotesForTargetSpec([n], svEnSpec);
  });

  const sortedNotes = [...normalizedNotes].sort(
    (a, b) => a.startBeat - b.startBeat
  );

  const resolveSynthVPhoneme = (note: VocalNote, isJpNote: boolean): string => {
    if (note.isBreath) return '';
    if (isJpNote) {
      if (isValidSynthVPhoneme(note.phoneme, 'jp')) {
        return note.phoneme.trim();
      }
      const moras = splitJapaneseWordIntoKanaMoras(note.lyric);
      const romajiPhones = moras
        .map((k) => kanaRomajiToSynthVPhonemes(KANA_TO_ROMAJI[k] || k))
        .filter((p) => p && isValidSynthVPhoneme(p, 'jp'));
      return romajiPhones.length > 0 ? romajiPhones.join(' ') : 'a';
    }

    if (isValidSynthVPhoneme(note.phoneme, 'en')) {
      return note.phoneme.trim();
    }
    const adapted = adaptNotesForTargetSpec([note], svEnSpec);
    for (const cand of adapted) {
      if (isValidSynthVPhoneme(cand.phoneme, 'en')) {
        return cand.phoneme.trim();
      }
    }
    return 'l aa';
  };

  const resolvedPitchCurve = resolveExportPitchCurveCents(project, 600);
  const hasExplicitPitchDelta = resolvedPitchCurve.some((pt) => Math.abs(pt.cents) >= 1);

  const minSvpDur = Math.round(0.04 * BL_PER_BEAT);
  let prevSvpEnd = 0;
  const svpNotes = sortedNotes.map((n, idx) => {
    const isJpNote = !n.isBreath && n.language === 'jp';
    const rawOnset = Math.round(Math.max(0, n.startBeat) * BL_PER_BEAT);
    const onset = idx > 0 && rawOnset < prevSvpEnd ? prevSvpEnd : rawOnset;
    const rawDuration = Math.round(Math.max(0.06, n.durationBeats) * BL_PER_BEAT);
    const nextNote = sortedNotes[idx + 1];
    const nextRawOnset = nextNote
      ? Math.round(Math.max(0, nextNote.startBeat) * BL_PER_BEAT)
      : null;
    // Prevent overlapping singing notes on the same track, which can cause Synth V pops
    const maxSafeDur =
      nextRawOnset !== null && nextRawOnset > onset
        ? nextRawOnset - onset
        : rawDuration;
    const duration = Math.max(minSvpDur, Math.min(rawDuration, maxSafeDur));
    prevSvpEnd = onset + duration;
    const vibSemitones = clamp(
      Number(((n.vibrato.depthCents || 0) / 100).toFixed(4)),
      0,
      1.0
    );

    const noteBase: Record<string, unknown> = {
      musicalType: 'singing',
      onset,
      duration,
      lyrics: n.isBreath ? 'br' : n.lyric,
      phonemes: resolveSynthVPhoneme(n, isJpNote),
      pitch: clamp(Math.round(n.midiPitch), 0, 127),
      detune: 0,
      attributes: {
        tF0Left: hasExplicitPitchDelta ? 0.045 : 0.07,
        tF0Right: hasExplicitPitchDelta ? 0.045 : 0.07,
        dF0Left: hasExplicitPitchDelta ? 0.08 : 0.15,
        dF0Right: hasExplicitPitchDelta ? 0.08 : 0.15,
        dF0Vbr: vibSemitones,
        dF0VbrMod: 1,
        fF0Vbr: clamp(n.vibrato.rateHz || 5.5, 1, 10),
        tF0VbrStart: Math.max(
          0,
          Number(
            (n.vibrato.onsetRatio * (n.durationBeats * (60 / safeBpm))).toFixed(
              4
            )
          )
        ),
      },
    };

    if (!n.isBreath) {
      if (isJpNote && !isJpDb) {
        noteBase.languageOverride = 'japanese';
      } else if (!isJpNote && isJpDb) {
        noteBase.languageOverride = 'english';
      }
    }

    return noteBase;
  });

  // Synth V .svp expects tension/breathiness in [-1, 1] (hard max ±2), NOT -100..100 %,
  // loudness in dB, pitchDelta & toneShift in cents. Use linear mode to prevent cubic overshoot spikes.
  const mapPoints = (
    paramKey: string,
    fallback: number,
    scale: number,
    minOut: number,
    maxOut: number
  ) => {
    const lane = project.lanes.find((l) => l.paramKey === paramKey);
    if (!lane || lane.points.length === 0) return [0, fallback];
    const sorted = [...lane.points]
      .filter((pt) => Number.isFinite(pt.beat) && Number.isFinite(pt.value))
      .sort((a, b) => a.beat - b.beat);
    if (sorted.length === 0) return [0, fallback];
    const deduped: Array<{ beatTick: number; value: number }> = [];
    for (const pt of sorted) {
      const beatTick = Math.round(Math.max(0, pt.beat) * BL_PER_BEAT);
      const val = Number(clamp(pt.value * scale, minOut, maxOut).toFixed(4));
      if (deduped.length > 0 && deduped[deduped.length - 1].beatTick === beatTick) {
        deduped[deduped.length - 1].value = val;
      } else {
        deduped.push({ beatTick, value: val });
      }
    }
    const flat: number[] = [];
    for (const pt of deduped) {
      flat.push(pt.beatTick, pt.value);
    }
    return flat.length >= 2 ? flat : [0, fallback];
  };

  const pitchDeltaPoints = (() => {
    const deduped: Array<{ beatTick: number; value: number }> = [];
    for (const pt of resolvedPitchCurve) {
      const beatTick = Math.round(Math.max(0, pt.beat) * BL_PER_BEAT);
      const val = Number(clamp(pt.cents, -600, 600).toFixed(4));
      if (deduped.length > 0 && deduped[deduped.length - 1].beatTick === beatTick) {
        deduped[deduped.length - 1].value = val;
      } else {
        deduped.push({ beatTick, value: val });
      }
    }
    const flat: number[] = [];
    for (const pt of deduped) {
      flat.push(pt.beatTick, pt.value);
    }
    return flat.length >= 2 ? flat : [0, 0];
  })();

  const svp = {
    version: 132,
    time: {
      meter: [
        {
          index: 0,
          numerator: numer,
          denominator: denom,
        },
      ],
      tempo: [{ position: 0, bpm: safeBpm }],
    },
    library: [],
    tracks: [
      {
        name: project.title || 'VocaStudio Lead Vocal',
        dispColor: 'ff38bdf8',
        dispOrder: 0,
        renderEnabled: true,
        mixer: {
          gainDecibel: 0,
          pan: 0,
          mute: false,
          solo: false,
          display: true,
        },
        mainGroup: {
          name: 'main',
          uuid: 'vocastudio-main-group',
          parameters: {
            pitchDelta: {
              mode: 'linear',
              points: pitchDeltaPoints,
            },
            vibratoEnv: { mode: 'linear', points: [0, 1] },
            loudness: {
              mode: 'linear',
              points: mapPoints('loudness', 0, 1, -12, 6),
            },
            tension: {
              mode: 'linear',
              points: mapPoints('tension', 0, 0.01, -0.85, 0.85),
            },
            breathiness: {
              mode: 'linear',
              points: mapPoints('breathiness', 0, 0.01, -0.85, 0.85),
            },
            // SynthV voicing ranges 0.0 (silent/unvoiced) to 1.0 (fully voiced)
            voicing: { mode: 'linear', points: [0, 1] },
            gender: { mode: 'linear', points: [0, 0] },
            toneShift: {
              mode: 'linear',
              points: mapPoints('toneShift', 0, 1, -600, 600),
            },
          },
          notes: svpNotes,
        },
        mainRef: {
          groupID: 'vocastudio-main-group',
          blickAbsoluteBegin: 0,
          blickAbsoluteEnd: -1,
          blickOffset: 0,
          pitchOffset: 0,
          isInstrumental: false,
          database: {
            name: effectiveVb.exportVoiceName,
            language: isJpDb ? 'japanese' : 'english',
            phoneset: isJpDb ? 'romaji' : 'arpabet',
          },
        },
        groups: [],
      },
    ],
    renderConfig: {
      destination: '',
      filename: slugify(project.title),
      numChannels: 1,
      aspirationFormat: 'noAspiration',
      bitDepth: 16,
      sampleRate: 44100,
      exportMixDown: true,
    },
  };

  return JSON.stringify(svp, null, 2);
}

/* ============================================================================
 * 4. OpenUTAU Project (.ustx) YAML 1.2
 * ========================================================================== */
function escapeYamlStr(str: string): string {
  return `"${str.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function mapLaneToOpenUtauCurve(
  paramKey: string,
  value: number,
  isNativeOpenUtau: boolean
): { abbr: 'dyn' | 'pitd' | 'tenc' | 'brec' | 'genc'; value: number } | null {
  const key = paramKey.toLowerCase();
  if (key === 'dyn' || key === 'dynamics') {
    const scaled = isNativeOpenUtau ? value : (value - 64) * 1.8;
    return { abbr: 'dyn', value: clamp(Math.round(scaled), -240, 120) };
  }
  if (key === 'loudness') {
    return { abbr: 'dyn', value: clamp(Math.round(value * 8), -240, 120) };
  }
  if (key === 'pitd' || key === 'pitchdeviation') {
    return { abbr: 'pitd', value: clamp(Math.round(value), -1200, 1200) };
  }
  if (key === 'pit' || key === 'pitchbend') {
    return {
      abbr: 'pitd',
      value: clamp(Math.round((value / 8191) * 400), -1200, 1200),
    };
  }
  if (key === 'tenc') return { abbr: 'tenc', value: clamp(Math.round(value), -100, 100) };
  if (key === 'tension') {
    return { abbr: 'tenc', value: clamp(Math.round(value), -100, 100) };
  }
  if (key === 'cle' || key === 'clearness') {
    return { abbr: 'tenc', value: clamp(Math.round(value - 64), -100, 100) };
  }
  if (key === 'brec') return { abbr: 'brec', value: clamp(Math.round(value), -100, 100) };
  if (key === 'breathiness') {
    return { abbr: 'brec', value: clamp(Math.round(value), -100, 100) };
  }
  if (key === 'bre') {
    return { abbr: 'brec', value: clamp(Math.round(value - 64), -100, 100) };
  }
  if (key === 'genc') return { abbr: 'genc', value: clamp(Math.round(value), -100, 100) };
  if (key === 'toneshift') {
    return { abbr: 'genc', value: clamp(Math.round(value / 10), -100, 100) };
  }
  if (key === 'gen' || key === 'character' || key === 'formant') {
    const scaled = isNativeOpenUtau ? value : value - 64;
    return { abbr: 'genc', value: clamp(Math.round(scaled), -100, 100) };
  }
  return null;
}

export function buildOpenUtauUstxYaml(project: ArrangementProject): string {
  const PPQ = 480;
  const safeBpm = clamp(project.bpm || 120, 40, 260);
  const { numer, denom, beatsPerBar } = getTimeSignatureParts(
    project.timeSignature
  );
  const sourceVb = resolveVoicebank(project.engine, project.voicebankId);
  const mode = project.openUtauMode || 'continuous';

  const effectiveVb =
    project.engine === 'openutau'
      ? sourceVb
      : resolveVoicebank(
          'openutau',
          mode === 'vcv' ? 'ou-teto' : 'ou-continuous'
        );
  const ouSpec = getPhoneticTargetSpec('openutau', effectiveVb, mode);

  const normalizedNotes: VocalNote[] =
    project.engine === 'openutau'
      ? project.notes.flatMap((n) => {
          if (n.isBreath) return [n];
          if (/[\u4e00-\u9faf]/.test(n.lyric)) {
            return adaptNotesForTargetSpec([n], ouSpec);
          }
          return [n];
        })
      : adaptNotesForTargetSpec(project.notes, ouSpec);

  const sortedNotes = [...normalizedNotes].sort(
    (a, b) => a.startBeat - b.startBeat
  );

  const maxEndTick = sortedNotes.reduce((acc, n) => {
    const pos = Math.max(0, Math.round(n.startBeat * PPQ));
    const dur = Math.max(60, Math.round(n.durationBeats * PPQ));
    return Math.max(acc, pos + dur);
  }, PPQ * 4);
  const partDuration = Math.max(PPQ * 4, Math.ceil((maxEndTick + PPQ) / PPQ) * PPQ);

  const lines: string[] = [
    `name: ${escapeYamlStr(project.title || 'VocaStudio Vocal')}`,
    `comment: ${escapeYamlStr(`Exported from VocaStudio (${mode})`)}`,
    'output_dir: Vocal',
    'cache_dir: UCache',
    'ustx_version: "0.6"',
    'resolution: 480',
    'expressions:',
    '  dyn:',
    '    name: dynamics (curve)',
    '    abbr: dyn',
    '    type: Curve',
    '    min: -240',
    '    max: 120',
    '    default_value: 0',
    '    is_flag: false',
    '    flag: ""',
    '  pitd:',
    '    name: pitch deviation (curve)',
    '    abbr: pitd',
    '    type: Curve',
    '    min: -1200',
    '    max: 1200',
    '    default_value: 0',
    '    is_flag: false',
    '    flag: ""',
    '  vel:',
    '    name: velocity',
    '    abbr: vel',
    '    type: Numerical',
    '    min: 0',
    '    max: 200',
    '    default_value: 100',
    '    is_flag: false',
    '    flag: ""',
    '  tenc:',
    '    name: tension (curve)',
    '    abbr: tenc',
    '    type: Curve',
    '    min: -100',
    '    max: 100',
    '    default_value: 0',
    '    is_flag: false',
    '    flag: ""',
    '  brec:',
    '    name: breathiness (curve)',
    '    abbr: brec',
    '    type: Curve',
    '    min: -100',
    '    max: 100',
    '    default_value: 0',
    '    is_flag: false',
    '    flag: ""',
    '  genc:',
    '    name: gender (curve)',
    '    abbr: genc',
    '    type: Curve',
    '    min: -100',
    '    max: 100',
    '    default_value: 0',
    '    is_flag: false',
    '    flag: ""',
    'exp_selectors:',
    '- dyn',
    '- pitd',
    '- vel',
    '- tenc',
    '- brec',
    'exp_primary: 0',
    'exp_secondary: 1',
    'key: 0',
    'time_signatures:',
    '- bar_position: 0',
    `  beat_per_bar: ${denom === 8 ? numer : beatsPerBar}`,
    `  beat_unit: ${denom}`,
    'tempos:',
    '- position: 0',
    `  bpm: ${safeBpm}`,
    'tracks:',
    '- phonemizer: OpenUtau.Core.DefaultPhonemizer',
    '  renderer_settings:',
    '    renderer: CLASSIC',
    '  track_name: Lead Vocal',
    '  track_color: Blue',
    '  mute: false',
    '  solo: false',
    '  volume: 0',
    '  pan: 0',
    '  voice_color_names:',
    '  - ""',
    'voice_parts:',
    `- name: ${escapeYamlStr(project.title || 'Vocal Part')}`,
    '  comment: ""',
    '  track_no: 0',
    '  position: 0',
    `  duration: ${partDuration}`,
    sortedNotes.length === 0 ? '  notes: []' : '  notes:',
  ];

  let prevNoteEnd = 0;
  for (const n of sortedNotes) {
    const pos = Math.max(prevNoteEnd, Math.max(0, Math.round(n.startBeat * PPQ)));
    const dur = Math.max(60, Math.round(n.durationBeats * PPQ));
    prevNoteEnd = pos + dur;
    const lyricText = n.isBreath ? 'br' : n.lyric || 'a';
    const durMs = (dur / PPQ) * (60000 / safeBpm);

    lines.push(
      `  - position: ${pos}`,
      `    duration: ${dur}`,
      `    tone: ${clamp(Math.round(n.midiPitch), 0, 127)}`,
      `    lyric: ${escapeYamlStr(lyricText)}`,
      '    pitch:',
      '      data:'
    );

    const rawPts = (
      n.pitchPoints && n.pitchPoints.length > 0
        ? n.pitchPoints
        : [
            { offsetRatio: 0, cents: 0 },
            { offsetRatio: 1, cents: 0 },
          ]
    )
      .slice()
      .sort((a, b) => a.offsetRatio - b.offsetRatio);

    const pts =
      rawPts.length >= 2
        ? rawPts
        : [rawPts[0], { offsetRatio: 1, cents: rawPts[0]?.cents ?? 0 }];

    let prevX = -Infinity;
    for (const pt of pts) {
      let xMs = Number((clamp(pt.offsetRatio, 0, 1) * durMs).toFixed(1));
      if (xMs < prevX) xMs = prevX;
      prevX = xMs;
      const yTenCents = Number((pt.cents / 10).toFixed(1));
      lines.push(`      - {x: ${xMs}, y: ${yTenCents}, shape: io}`);
    }

    const velValue = clamp(Math.round((n.velocity / 127) * 140), 0, 200);
    lines.push(
      '      snap_first: true',
      '    vibrato:',
      `      length: ${
        !n.isBreath && n.vibrato.depthCents > 0
          ? clamp(Math.round((1 - n.vibrato.onsetRatio) * 100), 0, 100)
          : 0
      }`,
      `      period: ${Math.round(1000 / Math.max(3, n.vibrato.rateHz || 5.5))}`,
      `      depth: ${!n.isBreath ? Math.round(n.vibrato.depthCents) : 0}`,
      '      in: 10',
      '      out: 10',
      '      shift: 0',
      '      drift: 0',
      '    phoneme_expressions:',
      `      - {index: 0, abbr: vel, value: ${velValue}}`,
      '    phoneme_overrides: []'
    );
  }

  // Build deduplicated, strictly monotonically ordered OpenUTAU curves
  const isNativeOpenUtau = project.engine === 'openutau';
  const curveMap = new Map<string, Array<{ x: number; y: number }>>();
  for (const lane of project.lanes) {
    if (!lane.points || lane.points.length === 0) continue;
    for (const pt of lane.points) {
      const mapped = mapLaneToOpenUtauCurve(
        lane.paramKey,
        pt.value,
        isNativeOpenUtau
      );
      if (!mapped) continue;
      const x = Math.max(0, Math.round(pt.beat * PPQ));
      const arr = curveMap.get(mapped.abbr) || [];
      arr.push({ x, y: mapped.value });
      curveMap.set(mapped.abbr, arr);
    }
  }

  // Backfill OpenUTAU pitd curve from note.pitchPoints if lane was empty/flat
  const existingPitd = curveMap.get('pitd');
  if (!existingPitd || existingPitd.every((p) => Math.abs(p.y) < 1)) {
    const baked = resolveExportPitchCurveCents(project, 1200);
    if (baked.some((p) => Math.abs(p.cents) >= 1)) {
      curveMap.set(
        'pitd',
        baked.map((p) => ({
          x: Math.max(0, Math.round(p.beat * PPQ)),
          y: clamp(Math.round(p.cents), -1200, 1200),
        }))
      );
    }
  }

  const validCurves: Array<{ abbr: string; pts: Array<{ x: number; y: number }> }> = [];
  for (const abbr of ['dyn', 'pitd', 'tenc', 'brec', 'genc']) {
    const raw = curveMap.get(abbr);
    if (!raw || raw.length === 0) continue;
    raw.sort((a, b) => a.x - b.x);
    const deduped: Array<{ x: number; y: number }> = [];
    for (const pt of raw) {
      if (deduped.length > 0 && deduped[deduped.length - 1].x === pt.x) {
        deduped[deduped.length - 1].y = pt.y;
      } else {
        deduped.push({ x: pt.x, y: pt.y });
      }
    }
    if (deduped.length > 0) {
      validCurves.push({ abbr, pts: deduped });
    }
  }

  if (validCurves.length === 0) {
    lines.push('  curves: []');
  } else {
    lines.push('  curves:');
    for (const curve of validCurves) {
      lines.push('  - xs:');
      for (const pt of curve.pts) {
        lines.push(`    - ${pt.x}`);
      }
      lines.push('    ys:');
      for (const pt of curve.pts) {
        lines.push(`    - ${pt.y}`);
      }
      lines.push(`    abbr: ${curve.abbr}`);
    }
  }

  lines.push('wave_parts: []');

  return lines.join('\n');
}

/* ============================================================================
 * 5. Vocaloid 4 / Vocaloid 6 / Piapro Studio (.vsqx) Strict VSQ4 XML
 * ========================================================================== */
function mapLaneToVsq4Cc(
  paramKey: string,
  value: number
): { id: string; val: number } | null {
  const key = paramKey.toLowerCase();
  if (key === 'dyn' || key === 'dynamics') {
    return { id: 'D', val: clamp(Math.round(value), 0, 127) };
  }
  if (key === 'loudness') {
    return { id: 'D', val: clamp(Math.round(64 + value * 4), 0, 127) };
  }
  if (key === 'pit' || key === 'pitchbend') {
    return { id: 'P', val: clamp(Math.round(value), -8192, 8191) };
  }
  if (key === 'pitd' || key === 'pitchdeviation') {
    return {
      id: 'P',
      val: clamp(Math.round((value / 400) * 8191), -8192, 8191),
    };
  }
  if (key === 'vel') {
    return { id: 'V', val: clamp(Math.round(value), 0, 127) };
  }
  if (key === 'bre' || key === 'brec' || key === 'breathiness') {
    const mapped =
      key === 'bre' ? value : Math.round(64 + value * 0.63);
    return { id: 'B', val: clamp(Math.round(mapped), 0, 127) };
  }
  if (key === 'cle' || key === 'clearness' || key === 'tenc' || key === 'tension') {
    const mapped =
      key === 'cle' || key === 'clearness'
        ? value
        : Math.round(64 + value * 0.63);
    return { id: 'C', val: clamp(Math.round(mapped), 0, 127) };
  }
  if (key === 'gen' || key === 'genc' || key === 'character' || key === 'formant') {
    const mapped =
      key === 'gen' ? value : Math.round(64 + value * 0.63);
    return { id: 'G', val: clamp(Math.round(mapped), 0, 127) };
  }
  if (key === 'ope' || key === 'mouthopening' || key === 'air') {
    const mapped =
      key === 'ope' ? value : Math.round(64 + value * 0.63);
    return { id: 'O', val: clamp(Math.round(mapped), 0, 127) };
  }
  return null;
}

export function buildVsqxXml(project: ArrangementProject): string {
  const PPQ = 480;
  const { numer, denom, beatsPerBar } = getTimeSignatureParts(
    project.timeSignature
  );
  const preMeasure = 1;
  const barTicks = beatsPerBar * PPQ;
  const partStartTick = preMeasure * barTicks;

  const vb = resolveVoicebank(project.engine, project.voicebankId);
  const isVsqNativeEngine =
    project.engine === 'piapro-studio' || project.engine === 'vocaloid-4';
  const effectiveEngine = isVsqNativeEngine ? project.engine : 'piapro-studio';
  const effectiveVb = isVsqNativeEngine
    ? vb
    : resolveVoicebank(
        'piapro-studio',
        vb.language === 'jp' ? 'piapro-miku-v4x' : 'piapro-miku-en'
      );
  const spec = getPhoneticTargetSpec(
    effectiveEngine,
    effectiveVb,
    project.openUtauMode || 'continuous'
  );

  const normalizedNotes: VocalNote[] = !isVsqNativeEngine
    ? adaptNotesForTargetSpec(project.notes, spec)
    : project.notes.flatMap((n) => {
        if (n.isBreath) return [n];
        const expectedLang =
          effectiveVb.language === 'jp'
            ? 'jp'
            : effectiveVb.language === 'en'
            ? 'en'
            : n.language;
        if (
          n.language === expectedLang &&
          isValidYamahaXSampa(n.phoneme, expectedLang)
        ) {
          return [n];
        }
        return adaptNotesForTargetSpec([n], spec);
      });

  // Omit pseudo-breath notes from VSQ4 note stream (preserving exact phrasing gaps)
  const sungNotes = normalizedNotes
    .filter((n) => !n.isBreath)
    .sort((a, b) => a.startBeat - b.startBeat);

  const maxBeat = sungNotes.reduce(
    (acc, n) => Math.max(acc, n.startBeat + n.durationBeats),
    8
  );
  const playTime = Math.max(barTicks * 4, Math.ceil((maxBeat + 4) * PPQ));

  let prevEndTick = 0;
  const notesXml = sungNotes
    .map((n: VocalNote) => {
      const t = Math.max(prevEndTick, Math.max(0, Math.round(n.startBeat * PPQ)));
      const dur = Math.max(60, Math.round(n.durationBeats * PPQ));
      prevEndTick = t + dur;
      const pitch = clamp(Math.round(n.midiPitch), 0, 127);
      const vel = clamp(Math.round(n.velocity), 1, 127);
      const safeLyric = sanitizeCdata(n.lyric, 'a');
      const fallbackPhoneme = n.language === 'jp' ? 'a' : '@';
      const safePhoneme = sanitizeCdata(
        n.phoneme.replace(/[^a-zA-Z0-9\s\\@:?'{}-]/g, ' ').trim() ||
          fallbackPhoneme,
        fallbackPhoneme
      );

      const hasVib = !n.isBreath && n.vibrato.depthCents > 0;
      const vibLen = hasVib
        ? clamp(Math.round((1 - n.vibrato.onsetRatio) * 100), 10, 100)
        : 0;
      const vibType = hasVib ? 1 : 0;
      const vibDep = hasVib
        ? clamp(Math.round((n.vibrato.depthCents / 75) * 64), 1, 127)
        : 0;
      const vibRate = hasVib
        ? clamp(Math.round(((n.vibrato.rateHz - 3.5) / 4.0) * 80 + 20), 1, 127)
        : 50;

      const vibSeqXml = hasVib
        ? `
          <seq id="vibDep">
            <cc><p>0</p><v>${vibDep}</v></cc>
          </seq>
          <seq id="vibRate">
            <cc><p>0</p><v>${vibRate}</v></cc>
          </seq>`
        : '';

      return `      <note>
        <t>${t}</t>
        <dur>${dur}</dur>
        <n>${pitch}</n>
        <v>${vel}</v>
        <y><![CDATA[${safeLyric}]]></y>
        <p lock="1"><![CDATA[${safePhoneme}]]></p>
        <nStyle>
          <v id="accent">50</v>
          <v id="bendDep">8</v>
          <v id="bendLen">0</v>
          <v id="decay">50</v>
          <v id="fallPort">0</v>
          <v id="opening">127</v>
          <v id="risePort">0</v>
          <v id="vibLen">${vibLen}</v>
          <v id="vibType">${vibType}</v>${vibSeqXml}
        </nStyle>
      </note>`;
    })
    .join('\n');

  interface VsqCc {
    t: number;
    id: string;
    val: number;
  }

  const ccList: VsqCc[] = [{ t: 0, id: 'S', val: 4 }];
  for (const lane of project.lanes) {
    for (const pt of lane.points) {
      const mapped = mapLaneToVsq4Cc(lane.paramKey, pt.value);
      if (!mapped) continue;
      const t = clamp(Math.round(pt.beat * PPQ), 0, playTime - 1);
      ccList.push({ t, id: mapped.id, val: mapped.val });
    }
  }

  const hasNonZeroVsqPitch = ccList.some((c) => c.id === 'P' && Math.abs(c.val) >= 10);
  if (!hasNonZeroVsqPitch) {
    const baked = resolveExportPitchCurveCents(project, 400);
    if (baked.some((p) => Math.abs(p.cents) >= 1)) {
      for (const p of baked) {
        ccList.push({
          t: clamp(Math.round(p.beat * PPQ), 0, playTime - 1),
          id: 'P',
          val: clamp(Math.round((p.cents / 400) * 8191), -8192, 8191),
        });
      }
    }
  }

  ccList.sort((a, b) => a.t - b.t || a.id.localeCompare(b.id));

  // Deduplicate identical (t, id) entries to satisfy strict VSQ4 parsers
  const dedupedCc: VsqCc[] = [];
  for (const item of ccList) {
    const prev = dedupedCc[dedupedCc.length - 1];
    if (prev && prev.t === item.t && prev.id === item.id) {
      prev.val = item.val;
    } else {
      dedupedCc.push(item);
    }
  }

  const ccXml = dedupedCc
    .map((cc) => `      <cc><t>${cc.t}</t><v id="${cc.id}">${cc.val}</v></cc>`)
    .join('\n');

  const voiceLabel = sanitizeCdata(
    effectiveVb.exportVoiceName,
    effectiveVb.language === 'jp' ? 'VocaStudio_JP' : 'VocaStudio_EN'
  );
  const voiceCompId = sanitizeCdata(
    effectiveVb.compId || 'BCX34X336W935NCD',
    'BCX34X336W935NCD'
  );
  const safeTitle = sanitizeCdata(project.title || 'VocaStudio Vocal', 'Vocal');

  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<vsq4 xmlns="http://www.yamaha.co.jp/vocaloid/schema/vsq4/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.yamaha.co.jp/vocaloid/schema/vsq4/ vsq4.xsd">
  <vender><![CDATA[Yamaha corporation]]></vender>
  <version><![CDATA[4.0.0.3]]></version>
  <vVoiceTable>
    <vVoice>
      <bs>4</bs>
      <pc>0</pc>
      <id><![CDATA[${voiceCompId}]]></id>
      <name><![CDATA[${voiceLabel}]]></name>
      <vPrm>
        <bre>0</bre>
        <bri>0</bri>
        <cle>0</cle>
        <gen>0</gen>
        <ope>0</ope>
      </vPrm>
    </vVoice>
  </vVoiceTable>
  <mixer>
    <masterUnit>
      <oDev>0</oDev>
      <rLvl>0</rLvl>
      <vol>0</vol>
    </masterUnit>
    <vsUnit>
      <tNo>0</tNo>
      <iGin>0</iGin>
      <sLvl>-898</sLvl>
      <sEnable>0</sEnable>
      <m>0</m>
      <s>0</s>
      <pan>64</pan>
      <vol>0</vol>
    </vsUnit>
    <monoUnit>
      <iGin>0</iGin>
      <sLvl>-898</sLvl>
      <sEnable>0</sEnable>
      <m>0</m>
      <s>0</s>
      <pan>64</pan>
      <vol>0</vol>
    </monoUnit>
    <stUnit>
      <iGin>0</iGin>
      <m>0</m>
      <s>0</s>
      <vol>-129</vol>
    </stUnit>
  </mixer>
  <masterTrack>
    <seqName><![CDATA[${safeTitle}]]></seqName>
    <comment><![CDATA[Exported from VocaStudio]]></comment>
    <resolution>${PPQ}</resolution>
    <preMeasure>${preMeasure}</preMeasure>
    <timeSig><m>0</m><nu>${numer}</nu><de>${denom}</de></timeSig>
    <tempo><t>0</t><v>${Math.round(clamp(project.bpm, 40, 260) * 100)}</v></tempo>
  </masterTrack>
  <vsTrack>
    <tNo>0</tNo>
    <name><![CDATA[Lead Vocal]]></name>
    <comment><![CDATA[VocaStudio Vocal Track]]></comment>
    <vsPart>
      <t>${partStartTick}</t>
      <playTime>${playTime}</playTime>
      <name><![CDATA[${safeTitle}]]></name>
      <comment><![CDATA[]]></comment>
      <sPlug>
        <id><![CDATA[ACA9C502-A04B-42b5-B2EB-5CEA36D16FCE]]></id>
        <name><![CDATA[VOCALOID2 Compatible Style]]></name>
        <version><![CDATA[3.0.0.1]]></version>
      </sPlug>
      <pStyle>
        <v id="accent">50</v>
        <v id="bendDep">8</v>
        <v id="bendLen">0</v>
        <v id="decay">50</v>
        <v id="fallPort">0</v>
        <v id="opening">127</v>
        <v id="risePort">0</v>
      </pStyle>
      <singer>
        <t>0</t>
        <bs>4</bs>
        <pc>0</pc>
      </singer>
${ccXml}
${notesXml}
      <plane>0</plane>
    </vsPart>
  </vsTrack>
  <monoTrack />
  <stTrack />
  <aux>
    <id><![CDATA[AUX_VST_HOST_CHUNK_INFO]]></id>
    <content><![CDATA[VlNDSwAAAAADAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=]]></content>
  </aux>
</vsq4>`;
}

/* ============================================================================
 * 6. Vocaloid 5 / 6 / 7 Project (.vpr) Zip Archive
 * ========================================================================== */
function mapLaneToVprController(
  paramKey: string,
  value: number
): { name: string; value: number } {
  const key = paramKey.toLowerCase();
  if (key === 'dyn' || key === 'dynamics') {
    return { name: 'Dynamics', value: clamp(Math.round(value), 0, 127) };
  }
  if (key === 'loudness') {
    return {
      name: 'Dynamics',
      value: clamp(Math.round(64 + value * 4), 0, 127),
    };
  }
  if (key === 'pit' || key === 'pitchbend') {
    return { name: 'PitchBend', value: clamp(Math.round(value), -8192, 8191) };
  }
  if (key === 'pitd' || key === 'pitchdeviation') {
    return {
      name: 'PitchBend',
      value: clamp(Math.round((value / 400) * 8191), -8192, 8191),
    };
  }
  if (key === 'air' || key === 'ope') {
    return { name: 'Air', value: clamp(Math.round(value), 0, 127) };
  }
  if (key === 'mouthopening') {
    return { name: 'Air', value: clamp(Math.round(64 + value * 0.63), 0, 127) };
  }
  if (key === 'exciter') {
    return { name: 'Exciter', value: clamp(Math.round(value), -64, 63) };
  }
  if (key === 'character' || key === 'gen' || key === 'genc') {
    return { name: 'Character', value: clamp(Math.round(value), -64, 63) };
  }
  if (key === 'formant') {
    return { name: 'Formant', value: clamp(Math.round(value), -64, 63) };
  }
  if (key === 'bre') {
    return { name: 'Breathiness', value: clamp(Math.round(value), 0, 127) };
  }
  if (key === 'brec' || key === 'breathiness') {
    return { name: 'Breathiness', value: clamp(Math.round(64 + value * 0.63), 0, 127) };
  }
  if (key === 'cle' || key === 'clearness') {
    return { name: 'Clearness', value: clamp(Math.round(value), 0, 127) };
  }
  if (key === 'tenc' || key === 'tension') {
    return { name: 'Clearness', value: clamp(Math.round(64 + value * 0.63), 0, 127) };
  }
  return { name: 'Dynamics', value: clamp(Math.round(value), 0, 127) };
}

export async function buildVocaloidVprBlob(
  project: ArrangementProject,
  targetMajor: 5 | 6 | 7 = 6
): Promise<Blob> {
  const PPQ = 480;
  const { numer, denom } = getTimeSignatureParts(project.timeSignature);
  const sungNotes = project.notes
    .filter((n) => !n.isBreath)
    .sort((a, b) => a.startBeat - b.startBeat);

  const maxBeat = sungNotes.reduce(
    (acc, n) => Math.max(acc, n.startBeat + n.durationBeats),
    8
  );
  const partDuration = Math.ceil((maxBeat + 4) * PPQ);
  const vb = resolveVoicebank(project.engine, project.voicebankId);
  const langID =
    vb.language === 'jp'
      ? 0
      : vb.language === 'en'
      ? 1
      : project.languageMode === 'jp'
      ? 0
      : 1;

  const controllersMap = new Map<string, Array<{ pos: number; value: number }>>();
  controllersMap.set('PitchBendSensitivity', [{ pos: 0, value: 4 }]);

  for (const lane of project.lanes) {
    for (const pt of lane.points) {
      const mapped = mapLaneToVprController(lane.paramKey, pt.value);
      const pos = Math.max(0, Math.round(pt.beat * PPQ));
      const arr = controllersMap.get(mapped.name) || [];
      arr.push({ pos, value: mapped.value });
      controllersMap.set(mapped.name, arr);
    }
  }

  const existingVprBend = controllersMap.get('PitchBend');
  if (!existingVprBend || existingVprBend.every((e) => Math.abs(e.value) < 10)) {
    const baked = resolveExportPitchCurveCents(project, 400);
    if (baked.some((p) => Math.abs(p.cents) >= 1)) {
      controllersMap.set(
        'PitchBend',
        baked.map((p) => ({
          pos: Math.max(0, Math.round(p.beat * PPQ)),
          value: clamp(Math.round((p.cents / 400) * 8191), -8192, 8191),
        }))
      );
    }
  }

  const controllers = Array.from(controllersMap.entries()).map(
    ([name, events]) => {
      const deduped = new Map<number, number>();
      for (const ev of events.sort((a, b) => a.pos - b.pos)) {
        deduped.set(ev.pos, ev.value);
      }
      return {
        name,
        events: Array.from(deduped.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([pos, value]) => ({ pos, value })),
      };
    }
  );

  // Use major 5 or 6 in sequence schema so desktop Vocaloid 5/6 loaders accept Vocaloid 7 preset exports cleanly
  const schemaMajor = targetMajor === 5 ? 5 : 6;

  const sequence = {
    version: { major: schemaMajor, minor: 0, revision: 0 },
    vender: 'Yamaha Corporation',
    title: project.title || 'VocaStudio Vocal',
    masterTrack: {
      samplingRate: 44100,
      loop: {
        isEnabled: false,
        begin: 0,
        end: partDuration,
      },
      tempo: {
        global: {
          isEnabled: false,
          value: Math.round(clamp(project.bpm, 40, 260) * 100),
        },
        events: [
          {
            pos: 0,
            value: Math.round(clamp(project.bpm, 40, 260) * 100),
          },
        ],
      },
      timeSig: {
        events: [
          {
            bar: 0,
            numer,
            denom,
          },
        ],
      },
    },
    tracks: [
      {
        type: 0,
        name: `VocaStudio Vocaloid ${targetMajor} (${vb.exportVoiceName})`,
        color: 0,
        busNo: 0,
        isMuted: false,
        isSoloMode: false,
        parts: [
          {
            pos: 0,
            duration: partDuration,
            name: project.title || 'Vocal Part',
            styleName: 'No Effect',
            midiEffects: [],
            singingSkill: {
              duration: 150,
              weight: { pre: 64, post: 64 },
            },
            voice: {
              compID:
                vb.compId ||
                (targetMajor === 5
                  ? 'VOCALOID5_STANDARD_VOICE'
                  : 'VOCALOID6_STANDARD_VOICE'),
              langID,
            },
            notes: (() => {
              let prevEnd = 0;
              return sungNotes.map((n, idx) => {
                const rawPos = Math.max(0, Math.round(n.startBeat * PPQ));
                const pos = idx > 0 && rawPos < prevEnd ? prevEnd : rawPos;
                const rawDur = Math.max(60, Math.round(n.durationBeats * PPQ));
                const next = sungNotes[idx + 1];
                const nextPos = next
                  ? Math.max(0, Math.round(next.startBeat * PPQ))
                  : null;
                const maxSafe =
                  nextPos !== null && nextPos > pos ? nextPos - pos : rawDur;
                const duration = Math.max(30, Math.min(rawDur, maxSafe));
                prevEnd = pos + duration;
                return {
                  pos,
                  duration,
                  number: clamp(Math.round(n.midiPitch), 0, 127),
                  velocity: clamp(Math.round(n.velocity), 1, 127),
                  lyric: n.lyric || 'a',
                  phoneme: (n.phoneme || '').trim() || 'a',
                  langID: n.language === 'jp' ? 0 : 1,
                  isProtected: false,
                  singingSkill: {
                    duration: 150,
                    weight: { pre: 64, post: 64 },
                  },
                  vibrato: {
                    type: n.vibrato.depthCents > 0 ? 1 : 0,
                    duration:
                      n.vibrato.depthCents > 0
                        ? clamp(
                            Math.round((1 - n.vibrato.onsetRatio) * 100),
                            10,
                            100
                          )
                        : 0,
                    depth: clamp(Math.round(n.vibrato.depthCents), 0, 100),
                    rate: clamp(Math.round(n.vibrato.rateHz * 10), 30, 80),
                  },
                };
              });
            })(),
            controllers,
          },
        ],
      },
    ],
  };

  const zip = new JSZip();
  zip.file('Project/sequence.json', JSON.stringify(sequence, null, 2));
  return await zip.generateAsync({ type: 'blob' });
}

/* ============================================================================
 * 7. Steinberg VST3 Preset Exporter (.vstpreset) — Zero-Localhost Plugin Bridge
 *    Matches vst3-plugin/source/plugin_ids.h & vsp_state.cpp byte-for-byte.
 * ========================================================================== */
function writeUint32LE(view: DataView, offset: number, value: number): void {
  view.setUint32(offset, value >>> 0, true);
}

function writeInt64LE(view: DataView, offset: number, value: number): void {
  const big = BigInt(Math.trunc(value));
  view.setBigInt64(offset, big, true);
}

function writeAscii(bytes: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    bytes[offset + i] = text.charCodeAt(i) & 0x7f;
  }
}

export function buildVst3StatePayload(
  project: ArrangementProject,
  options?: {
    previewAudioEnabled?: boolean;
    loopArrangement?: boolean;
    tempoSync?: boolean;
    transposeSemitones?: number;
  }
): Vst3StatePayload {
  const vb = resolveVoicebank(project.engine, project.voicebankId);
  const { numer } = getTimeSignatureParts(project.timeSignature);
  const beatsPerBar = project.timeSignature === '6/8' ? 3 : numer;
  const maxBeat = project.notes.reduce(
    (max, n) => Math.max(max, (n.startBeat || 0) + (n.durationBeats || 0)),
    0
  );
  const loopBars = Math.max(
    1,
    Math.min(64, Math.ceil(Math.max(beatsPerBar, maxBeat) / beatsPerBar))
  );

  const notes = [...project.notes]
    .sort((a, b) => a.startBeat - b.startBeat)
    .map((n) => ({
      lyric: n.lyric || '',
      phoneme: (n.phoneme || '').trim(),
      language: n.language === 'jp' ? ('jp' as const) : ('en' as const),
      startBeat: Number.isFinite(n.startBeat) ? Math.max(0, n.startBeat) : 0,
      durationBeats: Number.isFinite(n.durationBeats)
        ? Math.max(0.02, n.durationBeats)
        : 0.5,
      midiPitch: clamp(Math.round(n.midiPitch || 60), 0, 127),
      velocity: clamp(Math.round(n.velocity || 96), 1, 127),
      isBreath: Boolean(n.isBreath),
      vibratoDepthCents: clamp(n.vibrato?.depthCents ?? 20, 0, 150),
      vibratoRateHz: clamp(n.vibrato?.rateHz ?? 5.5, 1, 12),
      vibratoOnsetRatio: clamp(n.vibrato?.onsetRatio ?? 0.4, 0, 1),
    }));

  const lanes = (project.lanes || []).map((lane) => ({
    paramKey: lane.paramKey,
    points: (lane.points || []).map((pt) => ({
      beat: Number.isFinite(pt.beat) ? Math.max(0, pt.beat) : 0,
      value: Number.isFinite(pt.value) ? clamp(pt.value, -1000, 1000) : 0,
    })),
  }));

  const safeBpm = clamp(project.bpm || 120, 40, 240);

  return {
    format: 'vocastudio-vst3-state',
    version: VST3_STATE_FORMAT_VERSION,
    title: project.title || 'Untitled Arrangement',
    bpm: safeBpm,
    timeSignature: project.timeSignature || '4/4',
    musicalKey: project.musicalKey || 'C Major',
    engine: project.engine,
    voicebankName: vb?.name || '',
    notes,
    lanes,
    params: {
      previewAudioEnabled: options?.previewAudioEnabled ?? true,
      masterGain: 0.65,
      transposeSemitones: clamp(Math.round(options?.transposeSemitones ?? 0), -24, 24),
      tension: 0,
      breathiness: 0,
      mouthOpening: 0,
      vibratoDepth: 100,
      tempoSync: options?.tempoSync ?? true,
      internalBpm: safeBpm,
      loopArrangement: options?.loopArrangement ?? true,
      loopBars,
    },
  };
}

export function buildVst3PresetBytes(
  project: ArrangementProject,
  options?: {
    previewAudioEnabled?: boolean;
    loopArrangement?: boolean;
    tempoSync?: boolean;
    transposeSemitones?: number;
  }
): Uint8Array {
  const payload = buildVst3StatePayload(project, options);
  const encoder = new TextEncoder();
  const jsonBytes = encoder.encode(JSON.stringify(payload));
  if (jsonBytes.byteLength > VST3_MAX_STATE_JSON_BYTES) {
    throw new Error('Arrangement exceeds the 8 MB VST3 preset size limit.');
  }

  // Comp chunk payload: 'VSP1' (4) + uint32 version (4) + uint32 jsonLen (4) + JSON
  const compSize = 12 + jsonBytes.byteLength;
  const headerSize = 48; // 'VST3'(4) + version(4) + classId(32) + listOffset(8)
  const listOffset = headerSize + compSize;
  const listSize = 8 + 20; // 'LIST'(4) + count(4) + 1 * ('Comp'(4) + offset(8) + size(8))
  const totalSize = listOffset + listSize;

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  // Steinberg .vstpreset header
  writeAscii(out, 0, 'VST3');
  writeUint32LE(view, 4, 1);
  writeAscii(out, 8, VST3_PROCESSOR_CLASS_ID);
  writeInt64LE(view, 40, listOffset);

  // Comp chunk (VSP1)
  writeAscii(out, headerSize, VST3_STATE_MAGIC);
  writeUint32LE(view, headerSize + 4, VST3_STATE_FORMAT_VERSION);
  writeUint32LE(view, headerSize + 8, jsonBytes.byteLength);
  out.set(jsonBytes, headerSize + 12);

  // LIST chunk directory
  writeAscii(out, listOffset, 'LIST');
  writeUint32LE(view, listOffset + 4, 1);
  writeAscii(out, listOffset + 8, 'Comp');
  writeInt64LE(view, listOffset + 12, headerSize);
  writeInt64LE(view, listOffset + 20, compSize);

  return out;
}

export function buildVst3PresetBlob(
  project: ArrangementProject,
  options?: {
    previewAudioEnabled?: boolean;
    loopArrangement?: boolean;
    tempoSync?: boolean;
    transposeSemitones?: number;
  }
): Blob {
  const bytes = buildVst3PresetBytes(project, options);
  return new Blob([bytes.slice().buffer], { type: 'application/octet-stream' });
}

export function getExportFileName(
  project: ArrangementProject,
  ext: string
): string {
  return `${slugify(project.title)}${ext}`;
}
