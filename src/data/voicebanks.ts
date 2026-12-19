import type { SynthEngine, VoicebankProfile } from '../types/studio';

export const VOICEBANKS_BY_ENGINE: Record<SynthEngine, VoicebankProfile[]> = {
  'synthesizer-v': [
    {
      id: 'sv-solaria',
      engine: 'synthesizer-v',
      name: 'SOLARIA (Eclipsed Sounds)',
      developer: 'Eclipsed Sounds',
      language: 'multilingual',
      minMidi: 52, // E3
      maxMidi: 79, // G5
      recommendedBpmMin: 65,
      recommendedBpmMax: 160,
      officialModes: ['Clear', 'Soft', 'Airy', 'Power', 'Passionate', 'Solid', 'Light'],
      parameterFocus: 'Vocal Modes (Passionate/Power/Airy), Tension, Tone Shift',
      promptGuidance:
        'SOLARIA shines in soprano-alto belt (E3–G5). Use Passionate/Power modes on chorus peaks, Airy/Soft on verses, moderate vibrato (25–42c), and minimal manual pitch deviations.',
      exportVoiceName: 'SOLARIA',
    },
    {
      id: 'sv-teto',
      engine: 'synthesizer-v',
      name: 'Kasane Teto AI (AHS)',
      developer: 'AH-Software / Twindrill',
      language: 'multilingual',
      minMidi: 50, // D3
      maxMidi: 79, // G5
      recommendedBpmMin: 75,
      recommendedBpmMax: 185,
      officialModes: ['Joyful', 'Cute', 'Power', 'Mellow', 'Low', 'Mini', 'Rock'],
      parameterFocus: 'Vocal Modes (Joyful/Power/Rock/Mellow), Crisp Pre-Attacks',
      promptGuidance:
        'Kasane Teto AI covers D3–G5 with energetic attack transients. Blend Rock/Power on dynamic choruses, Mellow/Cute on soft phrases, and punchy consonant anticipation (-25ms to -42ms).',
      exportVoiceName: 'Kasane Teto AI',
    },
    {
      id: 'sv-eleanor',
      engine: 'synthesizer-v',
      name: 'Eleanor Forte AI (VOLOR)',
      developer: 'VOLOR',
      language: 'en',
      minMidi: 48, // C3
      maxMidi: 76, // E5
      recommendedBpmMin: 60,
      recommendedBpmMax: 145,
      officialModes: ['Melancholic', 'Solid', 'Warm', 'Powerful', 'Dark', 'Clear', 'Tender', 'Bold'],
      parameterFocus: 'Warm/Melancholic Modes, Breathiness & Smooth Legato',
      promptGuidance:
        'Eleanor Forte AI excels in mid-to-high lyrical English phrasing (C3–E5). Favor smooth legato transitions, Tender/Melancholic breath tails, and avoid pushing far below C3.',
      exportVoiceName: 'Eleanor Forte AI',
    },
    {
      id: 'sv-mai',
      engine: 'synthesizer-v',
      name: 'Mai (Dreamtonics)',
      developer: 'Dreamtonics',
      language: 'jp',
      minMidi: 53, // F3
      maxMidi: 76, // E5
      recommendedBpmMin: 70,
      recommendedBpmMax: 160,
      officialModes: ['Emotional', 'Soft', 'Clear'],
      parameterFocus: 'Loudness Swells, Mouth Opening & Natural AI Vibrato',
      promptGuidance:
        'Mai thrives on contemporary J-pop phrasing (F3–E5) with clear mora separation, soft scoop-ins (-35c to -65c), and natural Emotional/Soft loudness contour.',
      exportVoiceName: 'Mai',
    },
    {
      id: 'sv-kevin',
      engine: 'synthesizer-v',
      name: 'Kevin (Dreamtonics)',
      developer: 'Dreamtonics',
      language: 'en',
      minMidi: 48, // C3
      maxMidi: 72, // C5
      recommendedBpmMin: 65,
      recommendedBpmMax: 165,
      officialModes: ['Belt', 'Clear', 'Soft', 'Solid', 'Mellow'],
      parameterFocus: 'Vocal Modes (Belt/Clear/Soft/Solid), Strong High Tenor & Pop/Rock Edge',
      promptGuidance:
        'Kevin delivers a clear, powerful English masculine tenor-baritone voice across C3–C5 (extending smoothly into high belts). Blend Belt/Solid on chorus peaks, Soft/Clear on verses, and crisp consonant anticipation (-22ms to -38ms).',
      exportVoiceName: 'Kevin',
    },
  ],
  openutau: [
    {
      id: 'ou-diffsinger',
      engine: 'openutau',
      name: 'DiffSinger Neural Standard',
      developer: 'OpenUTAU Community',
      language: 'multilingual',
      minMidi: 52, // E3
      maxMidi: 79, // G5
      recommendedBpmMin: 65,
      recommendedBpmMax: 175,
      officialModes: ['pitd', 'tenc', 'brec', 'genc'],
      parameterFocus: 'Continuous Neural pitd, tenc, brec & genc Conditioning',
      promptGuidance:
        'DiffSinger neural banks model smooth continuous variance across E3–G5. Use organic S-curve pitd glides, smooth tenc swells, and avoid jagged step changes.',
      exportVoiceName: 'DiffSinger Neural',
    },
    {
      id: 'ou-teto',
      engine: 'openutau',
      name: 'Kasane Teto (UTAU VCV/CV)',
      developer: 'Twindrill',
      language: 'jp',
      minMidi: 55, // G3
      maxMidi: 76, // E5
      recommendedBpmMin: 80,
      recommendedBpmMax: 185,
      officialModes: ['VCV', 'Power', 'Whisper', 'g+15..30 (Low)'],
      parameterFocus: 'Optimal G3–E5 Tessitura, vel Alignment & Gender Flag',
      promptGuidance:
        'Classic UTAU Kasane Teto is monopitch with an optimal sweet spot of G3–E5. Keep melodies strictly inside G3–E5 to prevent high-note squeakiness or muddy lows; tune vel around 105–120.',
      exportVoiceName: 'Kasane Teto UTAU',
    },
    {
      id: 'ou-defoko',
      engine: 'openutau',
      name: 'Utane Uta / Defoko',
      developer: 'AquesTalk / UTAU Default',
      language: 'jp',
      minMidi: 50, // D3
      maxMidi: 65, // F4
      recommendedBpmMin: 75,
      recommendedBpmMax: 145,
      officialModes: ['Alto CV', 'Short-Sample Safe'],
      parameterFocus: 'Strict D3–F4 Alto Window & Moderate Note Durations',
      promptGuidance:
        'Defoko uses short AquesTalk alto samples that clip if stretched too long or pushed above F4. Keep melody strictly within D3–F4 and prefer concise 0.25–1.5 beat phrasing.',
      exportVoiceName: 'Utane Uta (Defoko)',
    },
    {
      id: 'ou-momo',
      engine: 'openutau',
      name: 'Momone Momo',
      developer: 'Fujimoto Momoko',
      language: 'jp',
      minMidi: 60, // C4
      maxMidi: 72, // C5
      recommendedBpmMin: 70,
      recommendedBpmMax: 150,
      officialModes: ['Sweet', 'Airy', 'Whisper'],
      parameterFocus: 'Mid-Octave C4–C5 Sweet Spot & Elevated brec',
      promptGuidance:
        'Momone Momo has a soft, airy mid-octave voice centered tightly on C4–C5. Keep melody centered in C4–C5, raise brec gently (+10 to +28), and keep vel soft (85–98).',
      exportVoiceName: 'Momone Momo',
    },
    {
      id: 'ou-rei',
      engine: 'openutau',
      name: 'Adachi Rei',
      developer: 'Missile39',
      language: 'jp',
      minMidi: 53, // F3
      maxMidi: 79, // G5
      recommendedBpmMin: 85,
      recommendedBpmMax: 190,
      officialModes: ['Sine-Synth', 'Crisp Glissando'],
      parameterFocus: 'F3–G5 Wide-Leap Precision & Mechanical Vibrato',
      promptGuidance:
        'Adachi Rei is sine-synthesized and handles wide melodic leaps cleanly across F3–G5. Embrace crisp rhythmic attacks, clean glissandos, and focused pitd steps.',
      exportVoiceName: 'Adachi Rei',
    },
  ],
  'vocaloid-7': [
    {
      id: 'v7-soprano',
      engine: 'vocaloid-7',
      name: 'V7 Neural Soprano (AI)',
      developer: 'Yamaha',
      language: 'multilingual',
      minMidi: 52, // E3
      maxMidi: 79, // G5
      recommendedBpmMin: 60,
      recommendedBpmMax: 175,
      officialModes: ['AI Direction', 'Articulation', 'Air', 'Formant'],
      parameterFocus: 'Adaptive AI Direction, Articulation & Breath/Air Flow',
      promptGuidance:
        'V7 Neural Soprano targets E3–G5 with expressive AI Direction blooms, adaptive Articulation on rhythmic pickups, and delicate Breath/Air on phrase endings.',
      exportVoiceName: 'VOCALOID7 Neural Soprano',
      compId: 'VOCALOID7_SOPRANO_AI',
    },
    {
      id: 'v7-tenor',
      engine: 'vocaloid-7',
      name: 'V7 Neural Tenor (AI)',
      developer: 'Yamaha',
      language: 'multilingual',
      minMidi: 48, // C3
      maxMidi: 72, // C5
      recommendedBpmMin: 60,
      recommendedBpmMax: 170,
      officialModes: ['AI Direction', 'Chest Formant', 'Articulation'],
      parameterFocus: 'C3–C5 Tenor Tessitura, Formant Weight & DYN Arcs',
      promptGuidance:
        'V7 Neural Tenor operates best across C3–C5. Emphasize warm chest formant balance, subtle low-note scoops, and strong DYN phrasing into chorus peaks.',
      exportVoiceName: 'VOCALOID7 Neural Tenor',
      compId: 'VOCALOID7_TENOR_AI',
    },
  ],
  'vocaloid-6': [
    {
      id: 'v6-haruka',
      engine: 'vocaloid-6',
      name: 'Haruka (VOCALOID:AI JP)',
      developer: 'Yamaha',
      language: 'jp',
      minMidi: 53, // F3
      maxMidi: 77, // F5
      recommendedBpmMin: 65,
      recommendedBpmMax: 170,
      officialModes: ['VOCALOID:AI', 'Direction', 'Air', 'Attack/Release'],
      parameterFocus: 'AI Direction, Air Shimmer & Bilingual Phrasing',
      promptGuidance:
        'Haruka (VOCALOID:AI) delivers natural female phrasing across F3–F5. Pair Direction +15..+30% with Air 28–42% and subtle 3-semitone PBS pitch curves.',
      exportVoiceName: 'Haruka',
      compId: 'VOCALOID6_HARUKA_AI',
    },
    {
      id: 'v6-sarah',
      engine: 'vocaloid-6',
      name: 'Sarah (VOCALOID:AI EN)',
      developer: 'Yamaha',
      language: 'en',
      minMidi: 52, // E3
      maxMidi: 76, // E5
      recommendedBpmMin: 65,
      recommendedBpmMax: 165,
      officialModes: ['VOCALOID:AI', 'Direction', 'Air', 'Formant'],
      parameterFocus: 'English AI Pronunciation, Air & Dynamics Contour',
      promptGuidance:
        'Sarah (VOCALOID:AI) excels at natural English pop/soul phrasing across E3–E5. Shape smooth legato transitions and automate Direction upward on sustained chorus notes.',
      exportVoiceName: 'Sarah',
      compId: 'VOCALOID6_SARAH_AI',
    },
    {
      id: 'v6-akito',
      engine: 'vocaloid-6',
      name: 'Akito (VOCALOID:AI JP Male)',
      developer: 'Yamaha',
      language: 'jp',
      minMidi: 48, // C3
      maxMidi: 71, // B4
      recommendedBpmMin: 70,
      recommendedBpmMax: 165,
      officialModes: ['VOCALOID:AI', 'Direction', 'Character'],
      parameterFocus: 'C3–B4 Male Range, Character Edge & Tight Rhythm',
      promptGuidance:
        'Akito handles male J-pop/rock vocals cleanly from C3–B4. Keep high notes below B4, dial Character subtly (+8 to +18%), and use crisp consonant timing.',
      exportVoiceName: 'Akito',
      compId: 'VOCALOID6_AKITO_AI',
    },
    {
      id: 'v6-allen',
      engine: 'vocaloid-6',
      name: 'Allen (VOCALOID:AI EN Male)',
      developer: 'Yamaha',
      language: 'en',
      minMidi: 48, // C3
      maxMidi: 72, // C5
      recommendedBpmMin: 70,
      recommendedBpmMax: 160,
      officialModes: ['VOCALOID:AI', 'Direction', 'Air', 'Formant'],
      parameterFocus: 'C3–C5 Male Pop Range & Warm Phrase Releases',
      promptGuidance:
        'Allen is tailored for English male contemporary vocals across C3–C5. Use relaxed pre-attacks (-20ms) and gentle Air bloom on phrase endings.',
      exportVoiceName: 'Allen',
      compId: 'VOCALOID6_ALLEN_AI',
    },
    {
      id: 'v6-gumi',
      engine: 'vocaloid-6',
      name: 'GUMI V6 AI (Megpoid)',
      developer: 'Internet Co.',
      language: 'multilingual',
      minMidi: 53, // F3
      maxMidi: 79, // G5
      recommendedBpmMin: 70,
      recommendedBpmMax: 180,
      officialModes: ['VOCALOID:AI', 'Direction', 'Formant', 'Character'],
      parameterFocus: 'F3–G5 Bright Pop Clarity & Dynamic Overshoots',
      promptGuidance:
        'GUMI V6 AI shines in bright pop/rock from F3–G5. Use lively pitch overshoots (+15 to +28c) on high accents and strong DYN swells.',
      exportVoiceName: 'GUMI_V6',
      compId: 'VOCALOID6_GUMI_AI',
    },
  ],
  'vocaloid-5': [
    {
      id: 'v5-amy',
      engine: 'vocaloid-5',
      name: 'Amy (EN Pop / R&B)',
      developer: 'Yamaha',
      language: 'en',
      minMidi: 57, // A3
      maxMidi: 74, // D5
      recommendedBpmMin: 80,
      recommendedBpmMax: 135,
      officialModes: ['Attack/Release', 'Exciter', 'Air', 'Clearness'],
      parameterFocus: 'A3–D5 Soprano R&B Groove, Air & Exciter Presence',
      promptGuidance:
        'Amy is a versatile English pop/R&B soprano best kept in A3–D5 at 80–135 BPM. Favor soulful scoops, smooth R&B melisma runs, and refined Air release tails.',
      exportVoiceName: 'Amy',
      compId: 'VOCALOID5_AMY',
    },
    {
      id: 'v5-chris',
      engine: 'vocaloid-5',
      name: 'Chris (EN Baritone-Tenor R&B)',
      developer: 'Yamaha',
      language: 'en',
      minMidi: 48, // C3
      maxMidi: 69, // A4
      recommendedBpmMin: 65,
      recommendedBpmMax: 130,
      officialModes: ['Attack/Release', 'Character', 'Air', 'Dynamics'],
      parameterFocus: 'C3–A4 Warm Baritone-Tenor, Character Depth & Breath',
      promptGuidance:
        'Chris excels in warm baritone-tenor R&B and ballad phrasing across C3–A4. Keep upper sustains below A4, favor relaxed onset timing, and lean into warm DYN curves.',
      exportVoiceName: 'Chris',
      compId: 'VOCALOID5_CHRIS',
    },
    {
      id: 'v5-kaori',
      engine: 'vocaloid-5',
      name: 'Kaori (JP Ballad / Dramatic)',
      developer: 'Yamaha',
      language: 'jp',
      minMidi: 53, // F3
      maxMidi: 76, // E5
      recommendedBpmMin: 60,
      recommendedBpmMax: 125,
      officialModes: ['Power Sustain', 'Air', 'Exciter', 'Vibrato'],
      parameterFocus: 'F3–E5 Long Sustained Notes & Expressive Vibrato',
      promptGuidance:
        'Kaori is voiced for dramatic sustained Japanese ballads (F3–E5, 60–125 BPM). Give phrase endings generous held durations (1.5–3 beats) with rich vibrato (30–45c).',
      exportVoiceName: 'Kaori',
      compId: 'VOCALOID5_KAORI',
    },
    {
      id: 'v5-ken',
      engine: 'vocaloid-5',
      name: 'Ken (JP Bright Pop Tenor)',
      developer: 'Yamaha',
      language: 'jp',
      minMidi: 50, // D3
      maxMidi: 72, // C5
      recommendedBpmMin: 100,
      recommendedBpmMax: 165,
      officialModes: ['Upbeat J-Pop', 'Exciter', 'Clearness'],
      parameterFocus: 'D3–C5 Upbeat J-Pop Tenor, Clearness & Crisp Attacks',
      promptGuidance:
        'Ken excels at energetic, bright J-pop male vocals across D3–C5 (100–165 BPM). Use tight rhythmic syllables, elevated Clearness, and punchy consonant pre-attacks.',
      exportVoiceName: 'Ken',
      compId: 'VOCALOID5_KEN',
    },
  ],
  'vocaloid-4': [
    {
      id: 'v4-flower',
      engine: 'vocaloid-4',
      name: 'v flower V4 (Gynoid)',
      developer: 'Gynoid',
      language: 'jp',
      minMidi: 54, // F#3
      maxMidi: 78, // F#5 (Yamaha F#2-F#4)
      recommendedBpmMin: 80,
      recommendedBpmMax: 200,
      officialModes: ['Rock Belt', 'GWL (Growl)', 'CLE (Clearness)'],
      parameterFocus: 'Official F#3–F#5 Range (80–200 BPM), High VEL & GWL Peaks',
      promptGuidance:
        'v flower V4 is an intense rock voicebank with official optimum range F#3–F#5 and 80–200 BPM. Use energetic pitches in F#3–F#5, sharp VEL (72–88), dynamic PIT scoops, and GWL accents on high peaks.',
      exportVoiceName: 'v4_flower',
    },
    {
      id: 'v4-fukase',
      engine: 'vocaloid-4',
      name: 'Fukase V4 (Normal / Soft / EN)',
      developer: 'Yamaha',
      language: 'multilingual',
      minMidi: 53, // F3
      maxMidi: 69, // A4 (Yamaha F2-A3)
      recommendedBpmMin: 80,
      recommendedBpmMax: 160,
      officialModes: ['Normal', 'Soft', 'English'],
      parameterFocus: 'Official F3–A4 Range (80–160 BPM), Storyteller Phrasing',
      promptGuidance:
        'Fukase V4 has an official recommended range of F3–A4 at 80–160 BPM. Keep melodies focused in F3–A4 with clear rhythmic enunciation, crisp VEL, and tasteful DYN arcs.',
      exportVoiceName: 'Fukase_Normal',
    },
    {
      id: 'v4-cyber-diva',
      engine: 'vocaloid-4',
      name: 'CYBER DIVA V4 (EN)',
      developer: 'Yamaha',
      language: 'en',
      minMidi: 53, // F3
      maxMidi: 72, // C5
      recommendedBpmMin: 75,
      recommendedBpmMax: 155,
      officialModes: ['Standard EN', 'CLE', 'PBS=4'],
      parameterFocus: 'F3–C5 American English Diphone Clarity & DYN Swells',
      promptGuidance:
        'CYBER DIVA V4 excels in clear American English pop/EDM across F3–C5. Draw explicit PIT scoops (-80c to -140c) and active DYN curves so sustains never sound flat.',
      exportVoiceName: 'CYBER_DIVA',
    },
  ],
  'piapro-studio': [
    {
      id: 'piapro-miku-v4x',
      engine: 'piapro-studio',
      name: 'Hatsune Miku V4X (JP EVEC)',
      developer: 'Crypton Future Media',
      language: 'jp',
      minMidi: 57, // A3
      maxMidi: 76, // E5 (Yamaha A2-E4)
      recommendedBpmMin: 60,
      recommendedBpmMax: 160,
      officialModes: ['Original (EVEC)', 'Soft (EVEC)', 'Solid (EVEC)', 'Dark', 'Sweet'],
      parameterFocus: 'Official A3–E5 Range (60–160 BPM), EVEC Tags & OPE',
      promptGuidance:
        'Hatsune Miku V4X official Original/Soft range is A3–E5 at 60–160 BPM. Keep melodies strictly in A3–E5, assign authentic EVEC tags (Power, Soft, Whisper, Crisp Attack), and shape OPE around vowels.',
      exportVoiceName: 'MIKU_V4X_Original',
    },
    {
      id: 'piapro-miku-en',
      engine: 'piapro-studio',
      name: 'Hatsune Miku V4 English',
      developer: 'Crypton Future Media',
      language: 'en',
      minMidi: 59, // B3
      maxMidi: 73, // C#5 (Yamaha B2-C#4)
      recommendedBpmMin: 80,
      recommendedBpmMax: 135,
      officialModes: ['V4 English', 'Soft/Clear OPE', 'XSY'],
      parameterFocus: 'Official B3–C#5 Range (80–135 BPM) & Moderate Consonant Pace',
      promptGuidance:
        'Hatsune Miku V4 English has an official recommended range of B3–C#5 and 80–135 BPM. Keep English syllables comfortably inside B3–C#5 with clear vowel lengths and moderate OPE (65–82).',
      exportVoiceName: 'MIKU_V4_English',
    },
    {
      id: 'piapro-luka-v4x',
      engine: 'piapro-studio',
      name: 'Megurine Luka V4X (JP / EN)',
      developer: 'Crypton Future Media',
      language: 'multilingual',
      minMidi: 52, // E3
      maxMidi: 77, // F5 (JP E2-F4 / EN G#2-C4)
      recommendedBpmMin: 50,
      recommendedBpmMax: 170,
      officialModes: ['Straight (EVEC)', 'Soft (EVEC)', 'EN Straight/Soft'],
      parameterFocus: 'Official E3–F5 Range (50–170 BPM), Warm Alto & BRE',
      promptGuidance:
        'Megurine Luka V4X shines in warm alto/mezzo registers (E3–F5 JP, G#3–C5 EN; 50–170 BPM). Favor Soft/Whisper EVEC tags, elevated BRE (28–42), and rich ballad sustains.',
      exportVoiceName: 'LUKA_V4X',
    },
    {
      id: 'piapro-rin-v4x',
      engine: 'piapro-studio',
      name: 'Kagamine Rin V4X (Power / Warm)',
      developer: 'Crypton Future Media',
      language: 'jp',
      minMidi: 54, // F#3
      maxMidi: 73, // C#5
      recommendedBpmMin: 60,
      recommendedBpmMax: 175,
      officialModes: ['Power (EVEC)', 'Warm (EVEC)', 'Sweet'],
      parameterFocus: 'Official F#3–C#5 Range (60–175 BPM), Punchy EVEC Power',
      promptGuidance:
        'Kagamine Rin V4X delivers punchy high-energy phrasing across F#3–C#5 (60–175 BPM). Favor Power and Crisp Attack EVEC tags on downbeats and tight VEL (68–78).',
      exportVoiceName: 'RIN_V4X_Power',
    },
  ],
};

export function resolveVoicebank(
  engine: SynthEngine,
  voicebankId?: string
): VoicebankProfile {
  const list = VOICEBANKS_BY_ENGINE[engine];
  if (voicebankId) {
    const matched = list.find((vb) => vb.id === voicebankId);
    if (matched) return matched;
  }
  return list[0];
}

export function foldPitchToRange(
  midi: number,
  minMidi: number,
  maxMidi: number
): number {
  let pitch = Math.round(midi);
  while (pitch < minMidi && pitch + 12 <= maxMidi) {
    pitch += 12;
  }
  while (pitch > maxMidi && pitch - 12 >= minMidi) {
    pitch -= 12;
  }
  return Math.min(maxMidi, Math.max(minMidi, pitch));
}
