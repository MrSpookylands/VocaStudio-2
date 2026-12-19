import type {
  AutomationLane,
  OpenUtauMode,
  SynthEngine,
  TuningRecommendation,
  VocalStyle,
} from '../types/studio';

export interface SynthLaneTemplate {
  paramKey: string;
  label: string;
  unit: string;
  min: number;
  max: number;
  defaultValue: number;
  description: string;
}

export interface SynthEngineProfile {
  id: SynthEngine;
  name: string;
  shortName: string;
  developer: string;
  paradigm: string;
  nativeExportExt: '.svp' | '.ustx' | '.vpr' | '.vsqx';
  nativeExportLabel: string;
  tuningPhilosophy: string;
  keyParametersSummary: string[];
  lanes: SynthLaneTemplate[];
}

export const OPENUTAU_MODES: Array<{
  id: OpenUtauMode;
  label: string;
  description: string;
}> = [
  {
    id: 'diffsinger',
    label: 'DiffSinger AI',
    description: 'Continuous neural pitd, tenc, brec & genc conditioning curves.',
  },
  {
    id: 'vcv',
    label: 'Classic VCV / CV',
    description: 'Continuous-vowel Japanese oto.ini concatenation with vel & flags.',
  },
  {
    id: 'arpasing',
    label: 'English ARPAsing',
    description: 'CVC English phonetic transitions with tight vel & pitd smoothing.',
  },
];

export const SYNTH_PROFILES: Record<SynthEngine, SynthEngineProfile> = {
  'synthesizer-v': {
    id: 'synthesizer-v',
    name: 'Synthesizer V',
    shortName: 'Synth V',
    developer: 'Dreamtonics',
    paradigm: 'AI Pitch & Formant Modeling',
    nativeExportExt: '.svp',
    nativeExportLabel: 'Synthesizer V (.svp)',
    tuningPhilosophy:
      'Relies on neural pitch generation (Sing / Rap mode) and expressive Vocal Modes. Focus on subtle Pitch Deviation micro-corrections, Loudness shaping, Tension, Tone Shift, and Mouth Opening rather than drawing every transition manually.',
    keyParametersSummary: [
      'Pitch Deviation (cents)',
      'Loudness (dB)',
      'Tension (%)',
      'Breathiness (%)',
      'Tone Shift (cents)',
      'Mouth Opening (%)',
    ],
    lanes: [
      {
        paramKey: 'pitchDeviation',
        label: 'Pitch Deviation',
        unit: 'c',
        min: -400,
        max: 400,
        defaultValue: 0,
        description:
          'Fine-tunes AI-generated pitch in cents for scoop-ins, overshoots, and tail drops.',
      },
      {
        paramKey: 'loudness',
        label: 'Loudness',
        unit: 'dB',
        min: -12,
        max: 12,
        defaultValue: 0,
        description:
          'Shapes phrase swells and syllable emphasis independently of note velocity.',
      },
      {
        paramKey: 'tension',
        label: 'Tension',
        unit: '%',
        min: -100,
        max: 100,
        defaultValue: 0,
        description:
          'Adjusts vocal fold tightness from relaxed head-tone to high-intensity belting.',
      },
      {
        paramKey: 'breathiness',
        label: 'Breathiness',
        unit: '%',
        min: -100,
        max: 100,
        defaultValue: 0,
        description:
          'Adds aspiration noise at phrase endings and intimate low-register passages.',
      },
      {
        paramKey: 'toneShift',
        label: 'Tone Shift',
        unit: 'c',
        min: -600,
        max: 600,
        defaultValue: 0,
        description:
          'Shifts register resonance between chest weight and lighter head voice without changing pitch.',
      },
      {
        paramKey: 'mouthOpening',
        label: 'Mouth Opening',
        unit: '%',
        min: -100,
        max: 100,
        defaultValue: 0,
        description:
          'Controls articulatory vowel openness (Synth V Pro 2) for forward clarity or rounded warmth.',
      },
    ],
  },
  openutau: {
    id: 'openutau',
    name: 'OpenUTAU',
    shortName: 'OpenUTAU',
    developer: 'OpenUTAU Project',
    paradigm: 'DiffSinger / VCV / ARPAsing',
    nativeExportExt: '.ustx',
    nativeExportLabel: 'OpenUTAU Project (.ustx)',
    tuningPhilosophy:
      'Versatile open-source workstation supporting neural DiffSinger curves (pitd, tenc, brec, genc), Japanese VCV oto.ini consonant velocity (vel), and English ARPAsing CVC transitions.',
    keyParametersSummary: [
      'pitd (Pitch Deviation)',
      'dyn (Dynamics)',
      'vel (Consonant Velocity)',
      'tenc (Tension Curve)',
      'brec (Breathiness Curve)',
      'genc (Gender Curve)',
    ],
    lanes: [
      {
        paramKey: 'pitd',
        label: 'pitd (Pitch Dev)',
        unit: 'c',
        min: -500,
        max: 500,
        defaultValue: 0,
        description:
          'Continuous pitch deviation curve used across DiffSinger, VCV, and ARPAsing phonemizers.',
      },
      {
        paramKey: 'dyn',
        label: 'dyn (Dynamics)',
        unit: '',
        min: 0,
        max: 200,
        defaultValue: 100,
        description:
          'Phrase volume and expression energy curve (100 = nominal unity level).',
      },
      {
        paramKey: 'vel',
        label: 'vel (Velocity)',
        unit: '',
        min: 0,
        max: 200,
        defaultValue: 100,
        description:
          'Stretches or compresses consonant pre-utterance speed in VCV and ARPAsing banks.',
      },
      {
        paramKey: 'tenc',
        label: 'tenc (Tension)',
        unit: '',
        min: -100,
        max: 100,
        defaultValue: 0,
        description:
          'DiffSinger neural tension curve controlling vocal cord strength and chest bite.',
      },
      {
        paramKey: 'brec',
        label: 'brec (Breathiness)',
        unit: '',
        min: -100,
        max: 100,
        defaultValue: 0,
        description:
          'Controls air/aspiration (maps to B flag in classic resamplers and brec in DiffSinger).',
      },
      {
        paramKey: 'genc',
        label: 'genc (Gender)',
        unit: '',
        min: -100,
        max: 100,
        defaultValue: 0,
        description:
          'Continuous formant gender shift (maps to g flag in VCV/ARPAsing or genc in DiffSinger).',
      },
    ],
  },
  'vocaloid-7': {
    id: 'vocaloid-7',
    name: 'Vocaloid 7',
    shortName: 'Vocaloid 7',
    developer: 'Yamaha',
    paradigm: 'Next-Gen Neural AI Vocaloid',
    nativeExportExt: '.vpr',
    nativeExportLabel: 'Vocaloid 7 (.vpr)',
    tuningPhilosophy:
      'Next-generation neural Vocaloid preset targeting micro-articulated phrasing, fine AI Direction contour, natural Breath/Air flow, and smooth cross-register formant tracking.',
    keyParametersSummary: [
      'Dynamics (DYN)',
      'Pitch Bend (PIT)',
      'AI Direction (%)',
      'Breath / Air (%)',
      'Articulation (%)',
      'Formant (%)',
    ],
    lanes: [
      {
        paramKey: 'dynamics',
        label: 'Dynamics (DYN)',
        unit: '',
        min: 0,
        max: 127,
        defaultValue: 68,
        description:
          'Primary neural intensity & dynamic swell envelope across phrases.',
      },
      {
        paramKey: 'pitchBend',
        label: 'Pitch Bend (PIT)',
        unit: '',
        min: -8192,
        max: 8191,
        defaultValue: 0,
        description:
          'Micro-tonal pitch inflection and scoop overrides scaled by PBS.',
      },
      {
        paramKey: 'direction',
        label: 'AI Direction',
        unit: '%',
        min: -100,
        max: 100,
        defaultValue: 20,
        description:
          'Steers next-gen neural emotional projection and melodic phrasing emphasis.',
      },
      {
        paramKey: 'air',
        label: 'Breath / Air',
        unit: '%',
        min: 0,
        max: 100,
        defaultValue: 30,
        description:
          'Modulates organic air turbulence on phrase pickups and quiet releases.',
      },
      {
        paramKey: 'articulation',
        label: 'Articulation',
        unit: '%',
        min: -100,
        max: 100,
        defaultValue: 10,
        description:
          'Balances crisp consonant enunciation against fluid legato vowel morphing.',
      },
      {
        paramKey: 'formant',
        label: 'Formant',
        unit: '%',
        min: -100,
        max: 100,
        defaultValue: 0,
        description:
          'Shapes vocal tract brightness and register weight without altering fundamental pitch.',
      },
    ],
  },
  'vocaloid-6': {
    id: 'vocaloid-6',
    name: 'Vocaloid 6',
    shortName: 'Vocaloid 6',
    developer: 'Yamaha',
    paradigm: 'VOCALOID:AI Neural Engine',
    nativeExportExt: '.vpr',
    nativeExportLabel: 'Vocaloid 6 (.vpr)',
    tuningPhilosophy:
      'Built on the VOCALOID:AI engine with native multilingual phrasing. Shape performance character with AI Direction, Attack/Release accents, Air, and Formant alongside Dynamics and Pitch Bend.',
    keyParametersSummary: [
      'Dynamics (DYN)',
      'Pitch Bend (PIT)',
      'Direction (%)',
      'Air (%)',
      'Formant (%)',
      'Character (%)',
    ],
    lanes: [
      {
        paramKey: 'dynamics',
        label: 'Dynamics (DYN)',
        unit: '',
        min: 0,
        max: 127,
        defaultValue: 64,
        description:
          'Drives overall vocal projection and neural timbre intensity across phrases.',
      },
      {
        paramKey: 'pitchBend',
        label: 'Pitch Bend (PIT)',
        unit: '',
        min: -8192,
        max: 8191,
        defaultValue: 0,
        description:
          'Manual pitch inflection scaled by Pitch Bend Sensitivity (PBS) for slides and bends.',
      },
      {
        paramKey: 'direction',
        label: 'Direction',
        unit: '%',
        min: -100,
        max: 100,
        defaultValue: 15,
        description:
          'Controls VOCALOID:AI expressive phrasing intensity from understated to dramatic.',
      },
      {
        paramKey: 'air',
        label: 'Air',
        unit: '%',
        min: 0,
        max: 100,
        defaultValue: 32,
        description:
          'Blends airy vocal sheen into sustained vowels without thinning core harmonics.',
      },
      {
        paramKey: 'formant',
        label: 'Formant',
        unit: '%',
        min: -100,
        max: 100,
        defaultValue: 0,
        description:
          'Shifts vocal tract resonance brighter or deeper while maintaining pitch stability.',
      },
      {
        paramKey: 'character',
        label: 'Character',
        unit: '%',
        min: -100,
        max: 100,
        defaultValue: 0,
        description:
          'Shapes voicebank tonal edge and harmonic presence on chorus peaks.',
      },
    ],
  },
  'vocaloid-5': {
    id: 'vocaloid-5',
    name: 'Vocaloid 5',
    shortName: 'Vocaloid 5',
    developer: 'Yamaha',
    paradigm: 'Style Presets + Attack/Release',
    nativeExportExt: '.vpr',
    nativeExportLabel: 'Vocaloid 5 (.vpr)',
    tuningPhilosophy:
      'Combines standard V5 voicebanks with Attack & Release Effects, Exciter upper-harmonic bite, Air breath texture, Character formant shaping, and Clearness.',
    keyParametersSummary: [
      'Dynamics (DYN)',
      'Pitch Bend (PIT)',
      'Exciter (0–127)',
      'Air (0–127)',
      'Character (-64–63)',
      'Clearness (0–127)',
    ],
    lanes: [
      {
        paramKey: 'dynamics',
        label: 'Dynamics (DYN)',
        unit: '',
        min: 0,
        max: 127,
        defaultValue: 68,
        description:
          'Controls V5 note projection, harmonic fullness, and dynamic phrase swells.',
      },
      {
        paramKey: 'pitchBend',
        label: 'Pitch Bend (PIT)',
        unit: '',
        min: -8192,
        max: 8191,
        defaultValue: 0,
        description:
          'Manual pitch bend contour complementing V5 Attack & Release effect icons.',
      },
      {
        paramKey: 'exciter',
        label: 'Exciter',
        unit: '',
        min: -64,
        max: 63,
        defaultValue: 16,
        description:
          'Adds upper-harmonic edge and presence so vocals cut cleanly through dense mixes.',
      },
      {
        paramKey: 'air',
        label: 'Air',
        unit: '',
        min: 0,
        max: 127,
        defaultValue: 34,
        description:
          'Mixes refined high-frequency breath texture into soft verses and tail releases.',
      },
      {
        paramKey: 'character',
        label: 'Character',
        unit: '',
        min: -64,
        max: 63,
        defaultValue: 0,
        description:
          'Formant shift altering perceived vocal tract size (brighter vs deeper).',
      },
      {
        paramKey: 'clearness',
        label: 'Clearness',
        unit: '',
        min: 0,
        max: 127,
        defaultValue: 40,
        description:
          'Clarifies upper-mid vowel resonance for tight pop and rock articulation.',
      },
    ],
  },
  'vocaloid-4': {
    id: 'vocaloid-4',
    name: 'Vocaloid 4',
    shortName: 'Vocaloid 4',
    developer: 'Yamaha',
    paradigm: 'Concatenative Diphone Synthesis',
    nativeExportExt: '.vsqx',
    nativeExportLabel: 'Vocaloid 4 (.vsqx)',
    tuningPhilosophy:
      'Concatenative engine where realism comes from manual craft: draw explicit PIT scoops and transitions, modulate VEL for crisp consonant timing, balance DYN swells, and dial CLE, BRI, and GWL for presence.',
    keyParametersSummary: [
      'DYN (0–127)',
      'PIT (-8192–8191)',
      'VEL (Consonant Attack)',
      'BRE (Breathiness)',
      'CLE (Clearness)',
      'GWL (Growl)',
    ],
    lanes: [
      {
        paramKey: 'dyn',
        label: 'DYN (Dynamics)',
        unit: '',
        min: 0,
        max: 127,
        defaultValue: 68,
        description:
          'Essential in V4 for avoiding flat robotic sustains; swell into long notes and taper tails.',
      },
      {
        paramKey: 'pit',
        label: 'PIT (Pitch Bend)',
        unit: '',
        min: -8192,
        max: 8191,
        defaultValue: 0,
        description:
          'Manually draws pitch scoops, vibrato overrides, and glissandos (set PBS to 4–6).',
      },
      {
        paramKey: 'vel',
        label: 'VEL (Velocity)',
        unit: '',
        min: 0,
        max: 127,
        defaultValue: 64,
        description:
          'Controls consonant attack speed; higher VEL tightens rhythmic plosives, lower VEL softens legato.',
      },
      {
        paramKey: 'bre',
        label: 'BRE (Breathiness)',
        unit: '',
        min: 0,
        max: 127,
        defaultValue: 18,
        description:
          'Injects high-frequency breath noise; raise slightly at phrase ends for human release.',
      },
      {
        paramKey: 'cle',
        label: 'CLE (Clearness)',
        unit: '',
        min: 0,
        max: 127,
        defaultValue: 42,
        description:
          'Boosts upper-mid vocal clarity so diphone joins cut cleanly through dense mixes.',
      },
      {
        paramKey: 'gwl',
        label: 'GWL (Growl)',
        unit: '',
        min: 0,
        max: 127,
        defaultValue: 0,
        description:
          'Adds V4 vocal cord grit on emotional peaks and rock/belting high notes.',
      },
    ],
  },
  'piapro-studio': {
    id: 'piapro-studio',
    name: 'Piapro Studio',
    shortName: 'Piapro',
    developer: 'Crypton Future Media',
    paradigm: 'V4X / NT with EVEC & XSY',
    nativeExportExt: '.vsqx',
    nativeExportLabel: 'Piapro Studio (.vsqx)',
    tuningPhilosophy:
      'Combines V4X concatenative tuning with Crypton EVEC per-note phonetic expressions (Power, Soft, Whisper, Falsetto, Crisp Attack), Cross-Synthesis (XSY) voice blending, and OPE mouth-opening resonance.',
    keyParametersSummary: [
      'EVEC Note Expression',
      'DYN & PIT Curves',
      'VEL (Consonant Speed)',
      'OPE (Mouth Opening)',
      'BRE (Breathiness)',
      'XSY (Cross-Synthesis)',
    ],
    lanes: [
      {
        paramKey: 'dyn',
        label: 'DYN (Dynamics)',
        unit: '',
        min: 0,
        max: 127,
        defaultValue: 70,
        description:
          'Shapes syllable energy and blends smoothly with EVEC Power/Soft note assignments.',
      },
      {
        paramKey: 'pit',
        label: 'PIT (Pitch Bend)',
        unit: '',
        min: -8192,
        max: 8191,
        defaultValue: 0,
        description:
          'Precision pitch curves paired with Piapro Note Transition curves and PBS.',
      },
      {
        paramKey: 'vel',
        label: 'VEL (Consonant)',
        unit: '',
        min: 0,
        max: 127,
        defaultValue: 66,
        description:
          'Balances Crypton consonant transient length before sustained vowel cores.',
      },
      {
        paramKey: 'ope',
        label: 'OPE (Mouth Opening)',
        unit: '',
        min: 0,
        max: 127,
        defaultValue: 78,
        description:
          'Adjusts articulatory openness; drop slightly on soft/whispered syllables for warmth.',
      },
      {
        paramKey: 'bre',
        label: 'BRE (Breathiness)',
        unit: '',
        min: 0,
        max: 127,
        defaultValue: 24,
        description:
          'Enhances Crypton airiness on Whisper/Soft EVEC tagged notes.',
      },
      {
        paramKey: 'gen',
        label: 'GEN (Gender Factor)',
        unit: '',
        min: 0,
        max: 127,
        defaultValue: 62,
        description:
          'Subtle formant thickness adjustment (keep 56–70 to preserve character timbre).',
      },
    ],
  },
};

export const VOCAL_STYLE_OPTIONS: Array<{
  id: VocalStyle;
  label: string;
  description: string;
}> = [
  {
    id: 'intimate-ballad',
    label: 'Intimate Ballad',
    description: 'Relaxed onset anticipation, gentle scoops, airy release tails.',
  },
  {
    id: 'energetic-pop',
    label: 'Energetic Pop',
    description: 'Tight groove sync, crisp consonant pre-attacks, bright chorus lift.',
  },
  {
    id: 'crisp-rock',
    label: 'Crisp Rock',
    description: 'High tension/velocity attacks, upward pitch overshoots, strong vibrato.',
  },
  {
    id: 'rhythmic-rap',
    label: 'Rhythmic / Talk-Sing',
    description: 'Percussive syllable alignment, minimal vibrato, tight micro-rests.',
  },
  {
    id: 'ethereal-ambient',
    label: 'Ethereal / Ambient',
    description: 'Legato glissandos, high breathiness, wide slow-onset vibrato.',
  },
];

export const MUSICAL_KEYS = [
  'C Major',
  'A Minor',
  'G Major',
  'E Minor',
  'D Major',
  'B Minor',
  'F Major',
  'D Minor',
  'Bb Major',
  'G Minor',
  'Eb Major',
  'C Minor',
  'A Major',
  'F# Minor',
  'E Major',
  'C# Minor',
  'B Major',
  'Ab Minor',
  'F# Major',
  'Eb Minor',
  'C# Major',
  'Bb Minor',
  'Ab Major',
  'F Minor',
];

export function buildDefaultLanesForEngine(
  engine: SynthEngine,
  totalBeats: number
): AutomationLane[] {
  const profile = SYNTH_PROFILES[engine];
  const endBeat = Math.max(8, Math.ceil(totalBeats));
  return profile.lanes.map((tmpl, idx) => ({
    id: `${engine}-${tmpl.paramKey}`,
    paramKey: tmpl.paramKey,
    label: tmpl.label,
    unit: tmpl.unit,
    min: tmpl.min,
    max: tmpl.max,
    defaultValue: tmpl.defaultValue,
    description: tmpl.description,
    points: [
      { beat: 0, value: tmpl.defaultValue },
      {
        beat: Number((endBeat * 0.25).toFixed(2)),
        value:
          idx === 0
            ? tmpl.defaultValue
            : Math.min(
                tmpl.max,
                Math.max(
                  tmpl.min,
                  Math.round(tmpl.defaultValue + (tmpl.max - tmpl.min) * 0.06)
                )
              ),
      },
      {
        beat: Number((endBeat * 0.7).toFixed(2)),
        value:
          idx === 0
            ? tmpl.defaultValue
            : Math.min(
                tmpl.max,
                Math.max(
                  tmpl.min,
                  Math.round(tmpl.defaultValue - (tmpl.max - tmpl.min) * 0.04)
                )
              ),
      },
      { beat: endBeat, value: tmpl.defaultValue },
    ],
  }));
}

export function buildFallbackRecommendation(
  engine: SynthEngine,
  style: VocalStyle,
  openUtauMode: OpenUtauMode = 'diffsinger'
): TuningRecommendation {
  if (engine === 'synthesizer-v') {
    return {
      engine,
      voicebankArchetype:
        style === 'intimate-ballad'
          ? 'AI Ballad / Soft Register (e.g., Solaria / Eleanor Forte AI)'
          : 'AI Contemporary Pop / Expressive (e.g., Mai / Kevin / Hayden)',
      summary:
        'Keep AI Pitch Generation active and apply subtle Pitch Deviation scoops (-35c to -80c) on phrase openers while automating Loudness and Tension for dynamic bloom.',
      globalSettings: [
        {
          parameter: 'Pitch Mode / Retakes',
          code: 'SING / AI',
          recommendedValue:
            style === 'rhythmic-rap' ? 'Rap Mode (Tight)' : 'Sing Mode (Expressive)',
          range: 'Sing / Rap / Manual',
          rationale: 'Preserves natural AI micro-intonation without robotic step snapping.',
        },
        {
          parameter: 'Tension',
          code: 'TENSION',
          recommendedValue:
            style === 'crisp-rock' ? '+28%' : style === 'intimate-ballad' ? '-18%' : '+8%',
          range: '-100% to +100%',
          rationale: 'Controls vocal cord compression on higher chest/belt notes.',
        },
        {
          parameter: 'Breathiness',
          code: 'BREATH',
          recommendedValue: style === 'intimate-ballad' ? '+22%' : '+6%',
          range: '-100% to +100%',
          rationale: 'Adds intimate air on soft transitions and phrase release tails.',
        },
        {
          parameter: 'Tone Shift',
          code: 'TONE',
          recommendedValue: style === 'intimate-ballad' ? '-60 cents' : '+40 cents',
          range: '-1200c to +1200c',
          rationale: 'Shapes head-vs-chest register weight without changing sung pitch.',
        },
        {
          parameter: 'Mouth Opening',
          code: 'MOUTH',
          recommendedValue: style === 'energetic-pop' ? '+18%' : '+5%',
          range: '-100% to +100%',
          rationale: 'Opens vowels (/a/, /e/) on chorus peaks for forward clarity.',
        },
      ],
      phrasingTips: [
        'Leave consonant pre-attacks 25–45ms ahead of the downbeat so vowels lock cleanly onto the beat.',
        'Use Pitch Deviation only at note attacks and phrase tails rather than overwriting AI vibrato mid-note.',
        'Insert explicit breath markers (br) between 2-bar clauses to let the AI engine reset phrasing energy.',
      ],
    };
  }

  if (engine === 'openutau') {
    const modeLabel =
      openUtauMode === 'diffsinger'
        ? 'DiffSinger Neural (continuous curves)'
        : openUtauMode === 'vcv'
        ? 'Classic Japanese VCV (oto.ini + Moresampler/Worldline)'
        : 'English ARPAsing (CVC phonetic alignment)';

    return {
      engine,
      voicebankArchetype: modeLabel,
      summary:
        openUtauMode === 'diffsinger'
          ? 'Feed continuous pitd, tenc, brec, and genc curves directly to the DiffSinger variance predictor while keeping note boundaries cleanly connected.'
          : openUtauMode === 'vcv'
          ? 'Align Japanese moras with VCV vowel connections, shape pitch transitions with pitd, and tune vel per consonant so pre-utterance overlaps stay in the pocket.'
          : 'Use ARPAsing CVC segmentation with elevated vel on fast English consonant clusters and smooth pitd ramps across diphthongs.',
      globalSettings: [
        {
          parameter: 'Phonemizer / Renderer',
          code: 'PHONEMIZER',
          recommendedValue:
            openUtauMode === 'diffsinger'
              ? 'DiffSinger'
              : openUtauMode === 'vcv'
              ? 'JA VCV'
              : 'EN ARPAsing',
          range: 'DiffSinger / VCV / ARPAsing',
          rationale: 'Matches syllable/mora tokenization to your installed OpenUTAU voicebank.',
        },
        {
          parameter: 'Consonant Velocity',
          code: 'vel',
          recommendedValue:
            openUtauMode === 'arpasing' ? '118' : style === 'intimate-ballad' ? '88' : '105',
          range: '0 to 200',
          rationale: 'Controls pre-utterance speed before the vowel core lands on the beat.',
        },
        {
          parameter: 'Tension Curve',
          code: 'tenc',
          recommendedValue: style === 'crisp-rock' ? '+28' : style === 'intimate-ballad' ? '-16' : '+10',
          range: '-100 to +100',
          rationale: 'Shapes DiffSinger vocal fold strength and chest/head timbre balance.',
        },
        {
          parameter: 'Breathiness Curve / Flag',
          code: 'brec / B',
          recommendedValue: style === 'intimate-ballad' ? '+24' : '+8',
          range: '-100 to +100',
          rationale: 'Adds breath noise on soft phrases; maps to B flag on classic resamplers.',
        },
        {
          parameter: 'Gender Curve / Flag',
          code: 'genc / g',
          recommendedValue: style === 'crisp-rock' ? '+6' : '-4',
          range: '-100 to +100',
          rationale: 'Fine-tunes vocal tract formant warmth without shifting pitch.',
        },
      ],
      phrasingTips: [
        openUtauMode === 'vcv'
          ? 'Prefix connected Japanese vowels with [- a] or [a ka] VCV aliases inside OpenUTAU when exporting.'
          : openUtauMode === 'arpasing'
          ? 'Keep vel slightly above 110 on multi-consonant English pickups so clusters do not drag behind the beat.'
          : 'Draw smooth S-curve ramps in pitd at phrase starts and let DiffSinger variance handle natural micro-vibrato.',
        'Use dyn swells (85 -> 118 -> 92) across sustained notes to avoid flat amplitude.',
        'Insert short breath notes (br) at clause boundaries so the phonemizer resets cleanly.',
      ],
    };
  }

  if (engine === 'vocaloid-7') {
    return {
      engine,
      voicebankArchetype: 'Next-Gen Neural AI Vocaloid (Multilingual Expressive)',
      summary:
        'Use AI Direction and Articulation for adaptive phrase contour, automate Breath/Air on soft transitions, and apply minimal PIT scoops (-40c to -90c) on emotional openers.',
      globalSettings: [
        {
          parameter: 'AI Direction',
          code: 'DIRECTION',
          recommendedValue:
            style === 'crisp-rock' ? '+38%' : style === 'intimate-ballad' ? '-12%' : '+22%',
          range: '-100% to +100%',
          rationale: 'Controls next-gen neural emotional inflection across melodic peaks.',
        },
        {
          parameter: 'Articulation',
          code: 'ARTIC',
          recommendedValue: style === 'rhythmic-rap' ? '+34%' : '+12%',
          range: '-100% to +100%',
          rationale: 'Balances crisp consonant onset definition against smooth vowel legato.',
        },
        {
          parameter: 'Breath / Air',
          code: 'AIR',
          recommendedValue: style === 'intimate-ballad' ? '46%' : '26%',
          range: '0% to 100%',
          rationale: 'Adds natural vocal airiness on phrase tails and quiet entrances.',
        },
        {
          parameter: 'Pitch Bend Sensitivity',
          code: 'PBS',
          recommendedValue: '3 st',
          range: '1 to 24 semitones',
          rationale: 'Provides smooth high-resolution pitch bends when overriding neural glides.',
        },
        {
          parameter: 'Formant',
          code: 'FORMANT',
          recommendedValue: '+6%',
          range: '-100% to +100%',
          rationale: 'Enhances modern upper-mid clarity across dense synth or guitar mixes.',
        },
      ],
      phrasingTips: [
        'Let Articulation rise slightly on rhythmic consonants and relax on sustained vowels.',
        'Automate Dynamics (DYN) upward by +15 points into chorus downbeats for natural lift.',
        'Keep vibrato onset around 40–55% of long notes so initial pitch locks before oscillation begins.',
      ],
    };
  }

  if (engine === 'vocaloid-6') {
    return {
      engine,
      voicebankArchetype: 'VOCALOID:AI Bilingual (e.g., Haruka / Allen / Po-uta / GUMI V6)',
      summary:
        'Leverage VOCALOID:AI Direction and Air parameters to drive phrasing contour, keeping Pitch Bend Sensitivity (PBS) at 3 semitones for organic expressive slides.',
      globalSettings: [
        {
          parameter: 'AI Direction',
          code: 'DIRECTION',
          recommendedValue:
            style === 'crisp-rock' ? '+35%' : style === 'intimate-ballad' ? '-15%' : '+18%',
          range: '-100% to +100%',
          rationale: 'Steers the neural engine toward stronger or gentler emotional inflection.',
        },
        {
          parameter: 'Pitch Bend Sensitivity',
          code: 'PBS',
          recommendedValue: '3 st',
          range: '1 to 24 semitones',
          rationale: 'Gives smooth 14-bit resolution across scoop-ins and tail slides.',
        },
        {
          parameter: 'Air',
          code: 'AIR',
          recommendedValue: style === 'intimate-ballad' ? '48%' : '28%',
          range: '0% to 100%',
          rationale: 'Enhances upper-register shimmer without losing vowel body.',
        },
        {
          parameter: 'Attack / Release Accent',
          code: 'ATK/REL',
          recommendedValue:
            style === 'energetic-pop' ? 'Crisp Attack (+15%)' : 'Soft Attack (-10%)',
          range: 'Auto / Custom',
          rationale: 'Matches consonant onset bite to the song groove.',
        },
        {
          parameter: 'Formant',
          code: 'FORMANT',
          recommendedValue: '+4%',
          range: '-100% to +100%',
          rationale: 'Subtle forward brilliance for modern pop/electronic mixes.',
        },
      ],
      phrasingTips: [
        'Automate Dynamics (DYN) upward by +12 to +20 across held quarter/half notes.',
        'Pair VOCALOID:AI Harmony / Doubling on the final chorus word for natural width.',
        'Keep English diphthongs split across two tied notes when sustaining across more than 1.5 beats.',
      ],
    };
  }

  if (engine === 'vocaloid-5') {
    return {
      engine,
      voicebankArchetype: 'Vocaloid 5 Standard / Premium (e.g., Amy / Chris / Kaori / Ken / Cyber Songman II)',
      summary:
        'Combine V5 Attack & Release Effect icons on phrase boundaries with Exciter harmonic bite, Air breath texture, and expressive Dynamics arcs.',
      globalSettings: [
        {
          parameter: 'Attack & Release Effects',
          code: 'ATK / REL',
          recommendedValue:
            style === 'crisp-rock' ? 'Power Scoop + Fall' : 'Soft Rise + Breath Release',
          range: 'V5 Style Icons',
          rationale: 'Shapes V5 note onset glides and release tails without tedious manual PIT drawing.',
        },
        {
          parameter: 'Exciter',
          code: 'EXCITER',
          recommendedValue: style === 'crisp-rock' ? '+28' : style === 'intimate-ballad' ? '+6' : '+16',
          range: '-64 to +63',
          rationale: 'Adds crisp upper-harmonic edge so V5 vocals sit forward in the mix.',
        },
        {
          parameter: 'Air',
          code: 'AIR',
          recommendedValue: style === 'intimate-ballad' ? '52' : '32',
          range: '0 to 127',
          rationale: 'Introduces warm breath texture on soft verses and sustained phrase tails.',
        },
        {
          parameter: 'Character',
          code: 'CHARACTER',
          recommendedValue: '0 to +6',
          range: '-64 to +63',
          rationale: 'Subtle formant shift to balance brightness vs chest depth.',
        },
        {
          parameter: 'Clearness',
          code: 'CLEARNESS',
          recommendedValue: '42',
          range: '0 to 127',
          rationale: 'Enhances vowel definition across fast 8th/16th note passages.',
        },
      ],
      phrasingTips: [
        'Apply V5 Attack Effects only on phrase starters and melodic leaps—avoid stacking them on every 8th note.',
        'Draw a gentle Dynamics (DYN) swell from 60 -> 86 across held sustains.',
        'Boost Air by +15 on the last syllable before a breath marker (br) for realistic exhale decay.',
      ],
    };
  }

  if (engine === 'vocaloid-4') {
    return {
      engine,
      voicebankArchetype: 'Concatenative V4 Voicebank (e.g., V4 Flower / Fukase / Cyber Diva)',
      summary:
        'Draw deliberate PIT scoops and taper DYN on every sustained vowel. Use VEL to tame hard plosives and add CLE + subtle GWL on high-energy peaks.',
      globalSettings: [
        {
          parameter: 'Pitch Bend Sensitivity',
          code: 'PBS',
          recommendedValue: '4 st',
          range: '1 to 24 semitones',
          rationale: 'Provides enough headroom for expressive -150c scoops and octave-approach slides.',
        },
        {
          parameter: 'Consonant Velocity',
          code: 'VEL',
          recommendedValue:
            style === 'crisp-rock' ? '78' : style === 'intimate-ballad' ? '52' : '66',
          range: '0 to 127',
          rationale: 'Higher VEL sharpens consonant snap; lower VEL blends lyrical legato transitions.',
        },
        {
          parameter: 'Clearness',
          code: 'CLE',
          recommendedValue: '44',
          range: '0 to 127',
          rationale: 'Reduces diphone muddiness around 1.5–3 kHz in dense arrangements.',
        },
        {
          parameter: 'Portamento Timing',
          code: 'POR',
          recommendedValue: style === 'intimate-ballad' ? '72' : '48',
          range: '0 to 127',
          rationale: 'Delays or advances pitch glide timing between connected notes.',
        },
        {
          parameter: 'Growl',
          code: 'GWL',
          recommendedValue: style === 'crisp-rock' ? '26' : '0',
          range: '0 to 127',
          rationale: 'Engages V4 vocal fry/grit strictly on climactic rock or belted syllables.',
        },
      ],
      phrasingTips: [
        'Never leave DYN flat at 64—carve an arc from 58 -> 84 -> 52 across every sustained phrase.',
        'Start phrase-initial notes with a 40ms PIT dip (-1200 to -2000 PIT units) that curves smoothly to 0.',
        'Place short 1/16th breath notes (br) with elevated BRE (45–60) before downbeat pickups.',
      ],
    };
  }

  return {
    engine: 'piapro-studio',
    voicebankArchetype: 'Crypton V4X / NT (e.g., Hatsune Miku V4X / Kagamine Rin V4X / Luka V4X)',
    summary:
      'Combine EVEC per-note expressions (Power, Soft, Whisper, Crisp Attack) with OPE mouth-opening curves and smooth DYN/PIT phrasing.',
    globalSettings: [
      {
        parameter: 'EVEC Expression Mix',
        code: 'EVEC',
        recommendedValue:
          style === 'crisp-rock' ? 'Power + Crisp Attack' : 'Soft / Normal Blend',
        range: 'Power / Soft / Whisper / Falsetto',
        rationale: 'Triggers Crypton’s native phonetic attack and sustain samples per syllable.',
      },
      {
        parameter: 'Mouth Opening',
        code: 'OPE',
        recommendedValue: style === 'intimate-ballad' ? '64' : '82',
        range: '0 to 127',
        rationale: 'Shapes vowel resonance; lower OPE softens bright Crypton sibilance.',
      },
      {
        parameter: 'Cross-Synthesis (XSY)',
        code: 'XSY',
        recommendedValue:
          style === 'intimate-ballad'
            ? 'Original 65% / Soft 35%'
            : 'Original 60% / Solid 40%',
        range: '0% to 100% Blend',
        rationale: 'Smoothly morphs timbre between Soft and Solid/Power voice colors.',
      },
      {
        parameter: 'Consonant Velocity',
        code: 'VEL',
        recommendedValue: '68',
        range: '0 to 127',
        rationale: 'Keeps Japanese CV moras and English clusters aligned to the rhythmic pocket.',
      },
      {
        parameter: 'Gender Factor',
        code: 'GEN',
        recommendedValue: '62',
        range: '0 to 127',
        rationale: 'Adds subtle body without shifting iconic Crypton character formants.',
      },
    ],
    phrasingTips: [
      'Assign EVEC "Soft" or "Whisper" to pickup syllables and "Power" to stressed downbeat vowels.',
      'Lower OPE slightly (55–65) on /i/ and /u/ vowels to prevent harsh upper-mid peaks.',
      'Use short 1/16 rests before explosive consonants (/t/, /k/, /p/) so the V4X attack sample fires cleanly.',
    ],
  };
}
