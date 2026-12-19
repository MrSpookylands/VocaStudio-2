import JSZip from 'jszip';
import type { ArrangementProject, VocalNote } from '../types/studio';
import {
  evaluateNoteCentsAtRatio,
  getTimeSignatureParts,
} from './musicTheory';
import { resolveVoicebank } from '../data/voicebanks';
import {
  adaptNotesForTargetSpec,
  getPhoneticTargetSpec,
  isValidSynthVPhoneme,
  isValidYamahaXSampa,
} from './phonetics';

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
    'diffsinger'
  );
  const svJpSpec = getPhoneticTargetSpec(
    'synthesizer-v',
    resolveVoicebank('synthesizer-v', 'sv-mai'),
    'diffsinger'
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

  const svpNotes = sortedNotes.map((n) => {
    const isJpNote = !n.isBreath && n.language === 'jp';
    const noteBase: Record<string, unknown> = {
      musicalType: 'singing',
      onset: Math.round(Math.max(0, n.startBeat) * BL_PER_BEAT),
      duration: Math.round(Math.max(0.06, n.durationBeats) * BL_PER_BEAT),
      lyrics: n.isBreath ? 'br' : n.lyric,
      // Leave Japanese & breath phonemes empty so SynthV's native G2P synthesizes
      // cleanly across every installed Japanese and cross-lingual voicebank
      phonemes: n.isBreath || isJpNote
        ? ''
        : isValidSynthVPhoneme(n.phoneme, 'en')
        ? n.phoneme
        : '',
      pitch: clamp(Math.round(n.midiPitch), 0, 127),
      detune: 0,
      attributes: {
        tF0Left: 0.07,
        tF0Right: 0.07,
        dF0Left: 0.15,
        dF0Right: 0.15,
        dF0VbrMod: Number((n.vibrato.depthCents / 100).toFixed(4)),
        fF0Vbr: n.vibrato.rateHz,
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

  const mapPoints = (paramKey: string, fallback = 0) => {
    const lane = project.lanes.find((l) => l.paramKey === paramKey);
    if (!lane || lane.points.length === 0) return [0, fallback];
    const sorted = [...lane.points]
      .filter((pt) => Number.isFinite(pt.beat) && Number.isFinite(pt.value))
      .sort((a, b) => a.beat - b.beat);
    if (sorted.length === 0) return [0, fallback];
    const deduped: Array<{ beatTick: number; value: number }> = [];
    for (const pt of sorted) {
      const beatTick = Math.round(Math.max(0, pt.beat) * BL_PER_BEAT);
      const val = Number(pt.value.toFixed(3));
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
            pitchDelta: { mode: 'cubic', points: mapPoints('pitchDeviation', 0) },
            vibratoEnv: { mode: 'cubic', points: [0, 1] },
            loudness: { mode: 'cubic', points: mapPoints('loudness', 0) },
            tension: { mode: 'cubic', points: mapPoints('tension', 0) },
            breathiness: { mode: 'cubic', points: mapPoints('breathiness', 0) },
            // SynthV voicing ranges 0.0 (silent/unvoiced) to 1.0 (fully voiced)
            voicing: { mode: 'cubic', points: [0, 1] },
            gender: { mode: 'cubic', points: [0, 0] },
            toneShift: { mode: 'cubic', points: mapPoints('toneShift', 0) },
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
    return { abbr: 'tenc', value: clamp(Math.round(value * 100), -100, 100) };
  }
  if (key === 'cle' || key === 'clearness') {
    return { abbr: 'tenc', value: clamp(Math.round(value - 64), -100, 100) };
  }
  if (key === 'brec') return { abbr: 'brec', value: clamp(Math.round(value), -100, 100) };
  if (key === 'breathiness') {
    return { abbr: 'brec', value: clamp(Math.round(value * 100), -100, 100) };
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
  const mode = project.openUtauMode || 'diffsinger';

  const effectiveVb =
    project.engine === 'openutau'
      ? sourceVb
      : resolveVoicebank(
          'openutau',
          mode === 'vcv' ? 'ou-teto' : 'ou-diffsinger'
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
    project.openUtauMode || 'diffsinger'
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
  if (key === 'air' || key === 'mouthopening' || key === 'ope') {
    return { name: 'Air', value: clamp(Math.round(value), 0, 127) };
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
  if (key === 'bre' || key === 'brec' || key === 'breathiness') {
    return { name: 'Breathiness', value: clamp(Math.round(value), 0, 127) };
  }
  if (key === 'cle' || key === 'clearness' || key === 'tenc' || key === 'tension') {
    return { name: 'Clearness', value: clamp(Math.round(value), 0, 127) };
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
            notes: sungNotes.map((n) => ({
              pos: Math.max(0, Math.round(n.startBeat * PPQ)),
              duration: Math.max(60, Math.round(n.durationBeats * PPQ)),
              number: clamp(Math.round(n.midiPitch), 0, 127),
              velocity: clamp(Math.round(n.velocity), 1, 127),
              lyric: n.lyric || 'a',
              phoneme: n.phoneme || 'a',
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
            })),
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
 * 7. FL Studio Fruity HTML NoteBook Native Embed Launcher (.html)
 * ========================================================================== */
function escapeHtmlAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Enter a valid http:// or https:// URL for the FL Studio launcher.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('FL Studio launcher URL must start with http:// or https://.');
  }
  return parsed.toString();
}

export function buildFruityHtmlLauncher(appUrl: string): string {
  const normalizedUrl = normalizeHttpUrl(appUrl);
  const safeAttrUrl = escapeHtmlAttr(normalizedUrl);
  const safeJsUrl = JSON.stringify(normalizedUrl).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="refresh" content="0; url=${safeAttrUrl}" />
  <title>VocaStudio FL Studio Bridge</title>
  <style>
    body { background: #0b0e14; color: #f1f5f9; font-family: system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 24px; box-sizing: border-box; }
    .card { max-width: 460px; background: #111620; border: 1px solid #242d3d; border-radius: 8px; padding: 20px; line-height: 1.5; }
    h1 { font-size: 16px; margin: 0 0 8px; }
    p { font-size: 13px; color: #94a3b8; margin: 8px 0; }
    code { color: #e2e8f0; background: #0b0e14; padding: 2px 6px; border-radius: 4px; word-break: break-all; }
    a { color: #38bdf8; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Opening VocaStudio inside FL Studio...</h1>
    <p>Target: <code>${safeAttrUrl}</code></p>
    <p><a href="${safeAttrUrl}">Click here if not redirected automatically</a></p>
    <p>If this fails to connect, open VocaStudio Desktop → <strong>FL Bridge</strong> and click <strong>Start Local Host</strong>, or use the <code>.pyscript</code> / MIDI export directly inside FL Studio.</p>
  </div>
  <script>
    setTimeout(function () {
      try { window.location.replace(${safeJsUrl}); } catch (e) {}
    }, 150);
  </script>
</body>
</html>`;
}

export function getExportFileName(
  project: ArrangementProject,
  ext: string
): string {
  return `${slugify(project.title)}${ext}`;
}
