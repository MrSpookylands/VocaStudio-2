import type {
  OpenUtauMode,
  SynthEngine,
  VocalNote,
  VoicebankProfile,
} from '../types/studio';
import type { LanguageMode } from '../types/studio';

export type PhoneticAlphabet =
  | 'yamaha-xsampa'
  | 'synthv-arpabet'
  | 'utau-vcv'
  | 'utau-cv'
  | 'utau-arpasing'
  | 'utau-diffsinger';

export interface PhoneticTargetSpec {
  engine: SynthEngine;
  voicebank: VoicebankProfile;
  openUtauMode: OpenUtauMode;
  alphabet: PhoneticAlphabet;
  supportsEnglish: boolean;
  supportsJapanese: boolean;
  prefersJapaneseOnly: boolean;
  prefersEnglishOnly: boolean;
  minNoteBeats: number;
  maxNoteBeats: number | null;
  displayLabel: string;
}

export interface AdaptedPhoneticToken {
  lyric: string;
  phoneme: string;
  language: 'en' | 'jp';
  sourceWord: string;
  onsetOffsetMs: number;
  isStressed: boolean;
}

export function getPhoneticTargetSpec(
  engine: SynthEngine,
  voicebank: VoicebankProfile,
  openUtauMode: OpenUtauMode = 'diffsinger'
): PhoneticTargetSpec {
  const minNoteBeats =
    voicebank.id === 'piapro-miku-en' ||
    engine === 'vocaloid-4' ||
    voicebank.id === 'ou-defoko'
      ? 0.25
      : 0.18;

  const maxNoteBeats = voicebank.id === 'ou-defoko' ? 1.5 : null;

  if (engine === 'synthesizer-v') {
    const supportsEnglish =
      voicebank.language === 'en' || voicebank.language === 'multilingual';
    const supportsJapanese =
      voicebank.language === 'jp' || voicebank.language === 'multilingual';
    return {
      engine,
      voicebank,
      openUtauMode,
      alphabet: 'synthv-arpabet',
      supportsEnglish,
      supportsJapanese,
      prefersJapaneseOnly: !supportsEnglish,
      prefersEnglishOnly: !supportsJapanese,
      minNoteBeats,
      maxNoteBeats,
      displayLabel:
        voicebank.language === 'jp'
          ? 'JP Mora · Romaji'
          : voicebank.language === 'en'
          ? 'EN · ARPAbet'
          : 'EN ARPAbet / JP Romaji',
    };
  }

  if (engine === 'openutau') {
    const isClassicCv =
      voicebank.id === 'ou-defoko' ||
      voicebank.id === 'ou-momo' ||
      voicebank.id === 'ou-rei';
    const isVcv =
      openUtauMode === 'vcv' ||
      (voicebank.id === 'ou-teto' && openUtauMode !== 'arpasing');

    if (openUtauMode === 'arpasing' && voicebank.language !== 'jp') {
      return {
        engine,
        voicebank,
        openUtauMode,
        alphabet: 'utau-arpasing',
        supportsEnglish: true,
        supportsJapanese: true,
        prefersJapaneseOnly: false,
        prefersEnglishOnly: false,
        minNoteBeats,
        maxNoteBeats,
        displayLabel: 'EN ARPAsing / JP Kana',
      };
    }

    if (isClassicCv) {
      return {
        engine,
        voicebank,
        openUtauMode,
        alphabet: 'utau-cv',
        supportsEnglish: false,
        supportsJapanese: true,
        prefersJapaneseOnly: true,
        prefersEnglishOnly: false,
        minNoteBeats,
        maxNoteBeats,
        displayLabel:
          voicebank.id === 'ou-defoko'
            ? 'JP CV Kana · Short-Sample Safe'
            : 'JP CV Kana · UTAU',
      };
    }

    if (isVcv) {
      return {
        engine,
        voicebank,
        openUtauMode,
        alphabet: 'utau-vcv',
        supportsEnglish: false,
        supportsJapanese: true,
        prefersJapaneseOnly: true,
        prefersEnglishOnly: false,
        minNoteBeats,
        maxNoteBeats,
        displayLabel: 'JP VCV Aliases · UTAU',
      };
    }

    return {
      engine,
      voicebank,
      openUtauMode,
      alphabet: 'utau-diffsinger',
      supportsEnglish: voicebank.language !== 'jp',
      supportsJapanese: voicebank.language !== 'en',
      prefersJapaneseOnly: voicebank.language === 'jp',
      prefersEnglishOnly: voicebank.language === 'en',
      minNoteBeats,
      maxNoteBeats,
      displayLabel: 'DiffSinger EN/JP',
    };
  }

  // Piapro Studio & Vocaloid 4 / 5 / 6 / 7 -> Official Yamaha X-SAMPA
  const supportsEnglish =
    voicebank.language === 'en' || voicebank.language === 'multilingual';
  const supportsJapanese =
    voicebank.language === 'jp' || voicebank.language === 'multilingual';

  return {
    engine,
    voicebank,
    openUtauMode,
    alphabet: 'yamaha-xsampa',
    supportsEnglish,
    supportsJapanese,
    prefersJapaneseOnly: !supportsEnglish,
    prefersEnglishOnly: !supportsJapanese,
    minNoteBeats,
    maxNoteBeats,
    displayLabel: !supportsEnglish
      ? 'JP Mora · Yamaha X-SAMPA'
      : !supportsJapanese
      ? 'EN · Yamaha X-SAMPA'
      : 'EN/JP · Yamaha X-SAMPA',
  };
}

/* ============================================================================
 * 1. Canonical Japanese Mora -> Romaji & Yamaha JP X-SAMPA Tables
 * ========================================================================== */
export const KANA_TO_ROMAJI: Record<string, string> = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o',
  か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko',
  さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to',
  な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no',
  は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo',
  や: 'ya', ゆ: 'yu', よ: 'yo',
  ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro',
  わ: 'wa', を: 'o', ん: 'N',
  が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
  ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo',
  だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo',
  ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po',
  きゃ: 'kya', きゅ: 'kyu', きょ: 'kyo',
  しゃ: 'sha', しゅ: 'shu', しょ: 'sho',
  ちゃ: 'cha', ちゅ: 'chu', ちょ: 'cho',
  にゃ: 'nya', にゅ: 'nyu', にょ: 'nyo',
  ひゃ: 'hya', ひゅ: 'hyu', ひょ: 'hyo',
  みゃ: 'mya', みゅ: 'myu', みょ: 'myo',
  りゃ: 'rya', りゅ: 'ryu', りょ: 'ryo',
  ぎゃ: 'gya', ぎゅ: 'gyu', ぎょ: 'gyo',
  じゃ: 'ja', じゅ: 'ju', じょ: 'jo',
  びゃ: 'bya', びゅ: 'byu', びょ: 'byo',
  ぴゃ: 'pya', ぴゅ: 'pyu', ぴょ: 'pyo',
  ふぁ: 'fa', ふぃ: 'fi', ふぇ: 'fe', ふぉ: 'fo',
  てぃ: 'ti', でぃ: 'di', とぅ: 'tu', どぅ: 'du',
  しぇ: 'she', じぇ: 'je', ちぇ: 'che',
  うぃ: 'wi', うぇ: 'we', うぉ: 'wo',
  ゔぁ: 'va', ゔぃ: 'vi', ゔ: 'vu', ゔぇ: 've', ゔぉ: 'vo',
};

const KANA_TO_YAMAHA_JP_XSAMPA: Record<string, string> = {
  あ: 'a', い: 'i', う: 'M', え: 'e', お: 'o',
  か: 'k a', き: "k' i", く: 'k M', け: 'k e', こ: 'k o',
  さ: 's a', し: 'S i', す: 's M', せ: 's e', そ: 's o',
  た: 't a', ち: 'tS i', つ: 'ts M', て: 't e', と: 't o',
  な: 'n a', に: 'J i', ぬ: 'n M', ね: 'n e', の: 'n o',
  は: 'h a', ひ: 'C i', ふ: 'p\\ M', へ: 'h e', ほ: 'h o',
  ま: 'm a', み: "m' i", む: 'm M', め: 'm e', も: 'm o',
  や: 'j a', ゆ: 'j M', よ: 'j o',
  ら: '4 a', り: "4' i", る: '4 M', れ: '4 e', ろ: '4 o',
  わ: 'w a', を: 'o', ん: 'N\\',
  が: 'g a', ぎ: "g' i", ぐ: 'g M', げ: 'g e', ご: 'g o',
  ざ: 'dz a', じ: 'dZ i', ず: 'dz M', ぜ: 'dz e', ぞ: 'dz o',
  だ: 'd a', ぢ: 'dZ i', づ: 'dz M', で: 'd e', ど: 'd o',
  ば: 'b a', び: "b' i", ぶ: 'b M', べ: 'b e', ぼ: 'b o',
  ぱ: 'p a', ぴ: "p' i", ぷ: 'p M', ぺ: 'p e', ぽ: 'p o',
  きゃ: "k' a", きゅ: "k' M", きょ: "k' o",
  しゃ: 'S a', しゅ: 'S M', しょ: 'S o',
  ちゃ: 'tS a', ちゅ: 'tS M', ちょ: 'tS o',
  にゃ: 'J a', にゅ: 'J M', にょ: 'J o',
  ひゃ: 'C a', ひゅ: 'C M', ひょ: 'C o',
  みゃ: "m' a", みゅ: "m' M", みょ: "m' o",
  りゃ: "4' a", りゅ: "4' M", りょ: "4' o",
  ぎゃ: "g' a", ぎゅ: "g' M", ぎょ: "g' o",
  じゃ: 'dZ a', じゅ: 'dZ M', じょ: 'dZ o',
  びゃ: "b' a", びゅ: "b' M", びょ: "b' o",
  ぴゃ: "p' a", ぴゅ: "p' M", ぴょ: "p' o",
  ふぁ: 'p\\ a', ふぃ: "p\\' i", ふぇ: 'p\\ e', ふぉ: 'p\\ o',
  てぃ: "t' i", でぃ: "d' i", とぅ: 't M', どぅ: 'd M',
  しぇ: 'S e', じぇ: 'dZ e', ちぇ: 'tS e',
  うぃ: 'w i', うぇ: 'w e', うぉ: 'w o',
  ゔぁ: 'b a', ゔぃ: "b' i", ゔ: 'b M', ゔぇ: 'b e', ゔぉ: 'b o',
};

const ROMAJI_TO_KANA: Record<string, string> = {};
for (const [kana, rom] of Object.entries(KANA_TO_ROMAJI)) {
  const key = rom.toLowerCase();
  if (!ROMAJI_TO_KANA[key]) {
    ROMAJI_TO_KANA[key] = kana;
  }
}
ROMAJI_TO_KANA.n = 'ん';
ROMAJI_TO_KANA.si = 'し';
ROMAJI_TO_KANA.ti = 'ち';
ROMAJI_TO_KANA.tu = 'つ';
ROMAJI_TO_KANA.hu = 'ふ';
ROMAJI_TO_KANA.zi = 'じ';
ROMAJI_TO_KANA.di = 'ぢ';
ROMAJI_TO_KANA.du = 'づ';
ROMAJI_TO_KANA.wo = 'を';

const KANJI_READING_MAP: Array<[string, string]> = [
  ['さくら', 'さくら'],
  ['明日', 'あした'],
  ['今日', 'きょう'],
  ['昨日', 'きのう'],
  ['世界', 'せかい'],
  ['未来', 'みらい'],
  ['時間', 'じかん'],
  ['記憶', 'きおく'],
  ['太陽', 'たいよう'],
  ['言葉', 'ことば'],
  ['笑顔', 'えがお'],
  ['約束', 'やくそく'],
  ['永遠', 'えいえん'],
  ['瞬間', 'しゅんかん'],
  ['本当', 'ほんとう'],
  ['秘密', 'ひみつ'],
  ['奇跡', 'きせき'],
  ['運命', 'うんめい'],
  ['希望', 'きぼう'],
  ['勇気', 'ゆうき'],
  ['一人', 'ひとり'],
  ['二人', 'ふたり'],
  ['貴方', 'あなた'],
  ['桜', 'さくら'],
  ['舞う', 'まう'],
  ['舞', 'ま'],
  ['夜に', 'よるに'],
  ['夜', 'よる'],
  ['君', 'きみ'],
  ['声', 'こえ'],
  ['待つ', 'まつ'],
  ['待', 'ま'],
  ['夢', 'ゆめ'],
  ['空', 'そら'],
  ['雨', 'あめ'],
  ['風', 'かぜ'],
  ['光', 'ひかり'],
  ['星', 'ほし'],
  ['花', 'はな'],
  ['涙', 'なみだ'],
  ['愛', 'あい'],
  ['恋', 'こい'],
  ['心', 'こころ'],
  ['夏', 'なつ'],
  ['冬', 'ふゆ'],
  ['春', 'はる'],
  ['秋', 'あき'],
  ['海', 'うみ'],
  ['月', 'つき'],
  ['歌', 'うた'],
  ['音', 'おと'],
  ['色', 'いろ'],
  ['道', 'みち'],
  ['街', 'まち'],
  ['雲', 'くも'],
  ['雪', 'ゆき'],
  ['虹', 'にじ'],
  ['翼', 'つばさ'],
  ['手', 'て'],
  ['目', 'め'],
  ['誰', 'だれ'],
  ['何', 'なに'],
  ['今', 'いま'],
  ['僕', 'ぼく'],
  ['私', 'わたし'],
  ['俺', 'おれ'],
  ['見', 'み'],
  ['聞', 'き'],
  ['走', 'はし'],
  ['飛', 'と'],
  ['歩', 'ある'],
  ['笑', 'わら'],
  ['泣', 'な'],
  ['叫', 'さけ'],
  ['願', 'ねが'],
  ['思', 'おも'],
  ['知', 'し'],
  ['消', 'き'],
  ['輝', 'かがや'],
  ['流', 'なが'],
  ['届', 'とど'],
  ['抱', 'だ'],
  ['離', 'はな'],
  ['生', 'い'],
  ['青', 'あお'],
  ['蒼', 'あお'],
  ['白', 'しろ'],
  ['黒', 'くろ'],
  ['赤', 'あか'],
  ['闇', 'やみ'],
  ['朝', 'あさ'],
  ['影', 'かげ'],
  ['炎', 'ほのお'],
  ['氷', 'こおり'],
  ['扉', 'とびら'],
  ['傷', 'きず'],
  ['嘘', 'うそ'],
];

const VOWEL_FROM_ROMAJI: Record<string, string> = {
  a: 'a',
  i: 'i',
  u: 'u',
  e: 'e',
  o: 'o',
  n: 'N',
  N: 'N',
};

const VOWEL_KANA_BY_SOUND: Record<string, string> = {
  a: 'あ',
  i: 'い',
  u: 'う',
  e: 'え',
  o: 'お',
};

function katakanaToHiragana(str: string): string {
  return str.replace(/[\u30a1-\u30f6]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0x60)
  );
}

function replaceCommonKanjiWithKana(word: string): string {
  let out = word;
  for (const [kanji, reading] of KANJI_READING_MAP) {
    if (out.includes(kanji)) {
      out = out.split(kanji).join(reading);
    }
  }
  return out;
}

export function splitJapaneseWordIntoKanaMoras(rawWord: string): string[] {
  const expanded = katakanaToHiragana(replaceCommonKanjiWithKana(rawWord));
  const hasKana = /[\u3040-\u309f]/.test(expanded);

  if (hasKana) {
    const cleaned = expanded.replace(/[^\u3040-\u309fー]/g, '');
    const moras: string[] = [];
    const smallDigraphs = new Set([
      'ゃ', 'ゅ', 'ょ', 'ぁ', 'ぃ', 'ぅ', 'ぇ', 'ぉ',
    ]);

    for (let i = 0; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (ch === 'っ') {
        // Sokuon geminate: skip emitting a silent stop note so 100% of blocks sing cleanly
        continue;
      }
      if (ch === 'ー') {
        const prevKana = moras[moras.length - 1];
        const prevRom = prevKana ? KANA_TO_ROMAJI[prevKana] || 'a' : 'a';
        const vChar = prevRom.slice(-1).toLowerCase();
        moras.push(VOWEL_KANA_BY_SOUND[vChar] || 'あ');
        continue;
      }
      const next = cleaned[i + 1];
      if (next && smallDigraphs.has(next)) {
        const pair = ch + next;
        if (KANA_TO_ROMAJI[pair]) {
          moras.push(pair);
          i++;
          continue;
        }
      }
      if (KANA_TO_ROMAJI[ch]) {
        moras.push(ch);
      }
    }
    return moras;
  }

  // Romaji -> Hiragana moras
  const lower = rawWord.toLowerCase().replace(/[^a-z]/g, '');
  if (!lower) return [];
  const moras: string[] = [];
  let idx = 0;
  while (idx < lower.length) {
    const rem = lower.slice(idx);
    // Geminate double consonants like 'tt', 'kk', 'pp', 'ss'
    if (
      rem.length >= 2 &&
      rem[0] === rem[1] &&
      !'aiueon'.includes(rem[0])
    ) {
      idx++;
      continue;
    }
    const match = rem.match(
      /^(tsu|shi|chi|sha|shu|sho|cha|chu|cho|kya|kyu|kyo|nya|nyu|nyo|hya|hyu|hyo|mya|myu|myo|rya|ryu|ryo|gya|gyu|gyo|bya|byu|byo|pya|pyu|pyo|she|je|che|fa|fi|fe|fo|ti|di|tu|du|wi|we|wo|va|vi|vu|ve|vo|fu|[kgsztdnhbpmyrwj][aiueo]|[aiueo]|n(?![aiueo]))/
    );
    if (match) {
      const rom = match[1];
      const kana = ROMAJI_TO_KANA[rom];
      if (kana) {
        moras.push(kana);
      }
      idx += rom.length;
    } else {
      // Epenthetic vowel fallback for stray romaji consonants
      const ch = lower[idx];
      const fallbackRom = ch === 't' || ch === 'd' ? `${ch}o` : `${ch}u`;
      const kana = ROMAJI_TO_KANA[fallbackRom] || 'あ';
      moras.push(kana);
      idx++;
    }
  }
  return moras;
}

/* ============================================================================
 * 2. English Lexicon + Rule-Based G2P (Canonical ARPAbet Syllables)
 * ========================================================================== */
interface ArpabetSyllable {
  lyric: string;
  phones: string[]; // Canonical ARPAbet lowercase tokens
  stressed: boolean;
}

const ARPABET_VOWELS = new Set([
  'aa', 'ae', 'ah', 'ao', 'aw', 'ax', 'ay', 'eh', 'er', 'ey',
  'ih', 'iy', 'ow', 'oy', 'uh', 'uw',
]);

// Canonical ARPAbet -> Official Yamaha VOCALOID3/4 / Piapro Studio English X-SAMPA
const ARPABET_TO_YAMAHA_EN_XSAMPA: Record<string, string> = {
  aa: 'Q',
  ae: '{',
  ah: 'V',
  ax: '@',
  ao: 'O:',
  aw: 'aU',
  ay: 'aI',
  eh: 'e',
  er: '@r',
  ey: 'eI',
  ih: 'I',
  iy: 'i:',
  ow: '@U',
  oy: 'OI',
  uh: 'U',
  uw: 'u:',
  b: 'b',
  ch: 'tS',
  d: 'd',
  dh: 'D',
  f: 'f',
  g: 'g',
  hh: 'h',
  jh: 'dZ',
  k: 'k',
  l: 'l',
  m: 'm',
  n: 'n',
  ng: 'N',
  p: 'p',
  r: 'r',
  s: 's',
  sh: 'S',
  t: 't',
  th: 'T',
  v: 'v',
  w: 'w',
  y: 'j',
  z: 'z',
  zh: 'Z',
};

const YAMAHA_EN_VOWEL_XSAMPA = new Set([
  'Q', 'V', '@', 'A:', '{', 'e', '@r', 'O:', 'aU', 'aI', 'eI', 'I', 'i:',
  '@U', 'OI', 'U', 'u:', 'I@', 'e@', 'U@', 'O@', 'Q@',
]);

const YAMAHA_EN_VALID_XSAMPA = new Set([
  ...YAMAHA_EN_VOWEL_XSAMPA,
  'w', 'j', 'b', 'bh', 'd', 'dh', 'g', 'gh', 'p', 'ph', 't', 'th', 'k', 'kh',
  'tS', 'dZ', 'f', 'v', 'T', 'D', 's', 'z', 'S', 'Z', 'h', 'm', 'n', 'N',
  'l', 'r', 'Asp', 'Sil',
]);

const YAMAHA_JP_VALID_XSAMPA = new Set([
  'a', 'i', 'M', 'e', 'o',
  'k', "k'", 'g', "g'", 'N', "N'", 's', 'S', 'z', 'dz', 'dZ',
  't', "t'", 'ts', 'tS', 'd', "d'", 'n', 'J', 'h', "h'", 'C',
  'p\\', "p\\'", 'b', "b'", 'p', "p'", 'm', "m'", 'j', '4', "4'", 'w', 'N\\',
  'Asp', 'Sil',
]);

export function isValidYamahaXSampa(
  phonemeStr: string,
  lang?: 'en' | 'jp'
): boolean {
  const parts = phonemeStr.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return false;
  if (lang === 'jp') {
    return parts.every((p) => YAMAHA_JP_VALID_XSAMPA.has(p));
  }
  if (lang === 'en') {
    return (
      parts.every((p) => YAMAHA_EN_VALID_XSAMPA.has(p)) &&
      parts.some((p) => YAMAHA_EN_VOWEL_XSAMPA.has(p))
    );
  }
  return (
    parts.every((p) => YAMAHA_EN_VALID_XSAMPA.has(p)) ||
    parts.every((p) => YAMAHA_JP_VALID_XSAMPA.has(p))
  );
}

const SYNTHV_EN_ARPABET_VALID = new Set([
  'aa', 'ae', 'ah', 'ao', 'aw', 'ax', 'ay', 'eh', 'er', 'ey',
  'ih', 'iy', 'ow', 'oy', 'uh', 'uw',
  'b', 'ch', 'd', 'dh', 'dx', 'f', 'g', 'hh', 'jh', 'k', 'l',
  'm', 'n', 'ng', 'p', 'r', 's', 'sh', 't', 'th', 'v', 'w', 'y', 'z', 'zh',
  'br', 'cl', 'sil', 'pau',
]);

const SYNTHV_EN_VOWELS = new Set([
  'aa', 'ae', 'ah', 'ao', 'aw', 'ax', 'ay', 'eh', 'er', 'ey',
  'ih', 'iy', 'ow', 'oy', 'uh', 'uw',
]);

const SYNTHV_JP_ROMAJI_VALID = new Set([
  'a', 'i', 'u', 'e', 'o', 'N',
  'k', 'ky', 'g', 'gy', 's', 'sh', 'z', 'j', 't', 'ts', 'ch', 'ty',
  'd', 'dy', 'n', 'ny', 'h', 'hy', 'f', 'b', 'by', 'p', 'py',
  'm', 'my', 'y', 'r', 'ry', 'w', 'v', 'cl', 'br', 'sil', 'pau',
]);

export function kanaRomajiToSynthVPhonemes(romaji: string): string {
  const trimmed = romaji.trim();
  if (!trimmed) return 'a';
  if (trimmed === 'N' || trimmed === 'n') return 'N';
  if (/^[aiueo]$/.test(trimmed)) return trimmed;
  const match = trimmed.match(
    /^(sh|ch|ts|ky|gy|ny|hy|my|ry|by|py|ty|dy|[kgsztdnhfbpmyrwjv])([aiueo])$/
  );
  if (match) {
    return `${match[1]} ${match[2]}`;
  }
  return trimmed;
}

export function isValidSynthVPhoneme(
  phonemeStr: string,
  lang?: 'en' | 'jp'
): boolean {
  const parts = phonemeStr.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return false;
  if (lang === 'jp') {
    return parts.every((p) => SYNTHV_JP_ROMAJI_VALID.has(p));
  }
  if (lang === 'en') {
    return (
      parts.every((p) => SYNTHV_EN_ARPABET_VALID.has(p)) &&
      parts.some((p) => SYNTHV_EN_VOWELS.has(p))
    );
  }
  return (
    parts.every((p) => SYNTHV_EN_ARPABET_VALID.has(p)) ||
    parts.every((p) => SYNTHV_JP_ROMAJI_VALID.has(p))
  );
}

// High-frequency singing vocabulary dictionary for exact irregular pronunciation
const ENGLISH_PRON_LEXICON: Record<
  string,
  Array<{ lyric: string; phones: string[]; stressed?: boolean }>
> = {
  a: [{ lyric: 'a', phones: ['ax'] }],
  aah: [{ lyric: 'aah', phones: ['aa'] }],
  above: [
    { lyric: 'a', phones: ['ax'] },
    { lyric: 'bove', phones: ['b', 'ah', 'v'], stressed: true },
  ],
  again: [
    { lyric: 'a', phones: ['ax'] },
    { lyric: 'gain', phones: ['g', 'eh', 'n'], stressed: true },
  ],
  gonna: [
    { lyric: 'gon', phones: ['g', 'ah', 'n'], stressed: true },
    { lyric: 'na', phones: ['n', 'ax'] },
  ],
  gotta: [
    { lyric: 'got', phones: ['g', 'aa', 't'], stressed: true },
    { lyric: 'ta', phones: ['t', 'ax'] },
  ],
  kinda: [
    { lyric: 'kin', phones: ['k', 'ay', 'n'], stressed: true },
    { lyric: 'da', phones: ['d', 'ax'] },
  ],
  ok: [
    { lyric: 'o', phones: ['ow'] },
    { lyric: 'k', phones: ['k', 'ey'], stressed: true },
  ],
  okay: [
    { lyric: 'o', phones: ['ow'] },
    { lyric: 'kay', phones: ['k', 'ey'], stressed: true },
  ],
  ooh: [{ lyric: 'ooh', phones: ['uw'] }],
  wanna: [
    { lyric: 'wan', phones: ['w', 'aa', 'n'], stressed: true },
    { lyric: 'na', phones: ['n', 'ax'] },
  ],
  whoa: [{ lyric: 'whoa', phones: ['w', 'ow'] }],
  woah: [{ lyric: 'woah', phones: ['w', 'ow'] }],
  yeah: [{ lyric: 'yeah', phones: ['y', 'ae'] }],
  all: [{ lyric: 'all', phones: ['ao', 'l'], stressed: true }],
  alone: [
    { lyric: 'a', phones: ['ax'] },
    { lyric: 'lone', phones: ['l', 'ow', 'n'], stressed: true },
  ],
  always: [
    { lyric: 'al', phones: ['ao', 'l'], stressed: true },
    { lyric: 'ways', phones: ['w', 'ey', 'z'] },
  ],
  and: [{ lyric: 'and', phones: ['ae', 'n', 'd'] }],
  are: [{ lyric: 'are', phones: ['aa', 'r'] }],
  around: [
    { lyric: 'a', phones: ['ax'] },
    { lyric: 'round', phones: ['r', 'aw', 'n', 'd'], stressed: true },
  ],
  away: [
    { lyric: 'a', phones: ['ax'] },
    { lyric: 'way', phones: ['w', 'ey'], stressed: true },
  ],
  be: [{ lyric: 'be', phones: ['b', 'iy'] }],
  before: [
    { lyric: 'be', phones: ['b', 'ih'] },
    { lyric: 'fore', phones: ['f', 'ao', 'r'], stressed: true },
  ],
  behind: [
    { lyric: 'be', phones: ['b', 'ih'] },
    { lyric: 'hind', phones: ['hh', 'ay', 'n', 'd'], stressed: true },
  ],
  believe: [
    { lyric: 'be', phones: ['b', 'ih'] },
    { lyric: 'lieve', phones: ['l', 'iy', 'v'], stressed: true },
  ],
  blue: [{ lyric: 'blue', phones: ['b', 'l', 'uw'], stressed: true }],
  breath: [{ lyric: 'breath', phones: ['b', 'r', 'eh', 'th'], stressed: true }],
  breathe: [{ lyric: 'breathe', phones: ['b', 'r', 'iy', 'dh'], stressed: true }],
  bright: [{ lyric: 'bright', phones: ['b', 'r', 'ay', 't'], stressed: true }],
  broken: [
    { lyric: 'bro', phones: ['b', 'r', 'ow'], stressed: true },
    { lyric: 'ken', phones: ['k', 'ax', 'n'] },
  ],
  by: [{ lyric: 'by', phones: ['b', 'ay'] }],
  can: [{ lyric: 'can', phones: ['k', 'ae', 'n'] }],
  "can't": [{ lyric: "can't", phones: ['k', 'ae', 'n', 't'], stressed: true }],
  change: [{ lyric: 'change', phones: ['ch', 'ey', 'n', 'jh'], stressed: true }],
  chasing: [
    { lyric: 'chas', phones: ['ch', 'ey', 's'], stressed: true },
    { lyric: 'ing', phones: ['ih', 'ng'] },
  ],
  city: [
    { lyric: 'ci', phones: ['s', 'ih'], stressed: true },
    { lyric: 'ty', phones: ['t', 'iy'] },
  ],
  close: [{ lyric: 'close', phones: ['k', 'l', 'ow', 'z'], stressed: true }],
  cloud: [{ lyric: 'cloud', phones: ['k', 'l', 'aw', 'd'], stressed: true }],
  clouds: [{ lyric: 'clouds', phones: ['k', 'l', 'aw', 'd', 'z'], stressed: true }],
  cold: [{ lyric: 'cold', phones: ['k', 'ow', 'l', 'd'], stressed: true }],
  come: [{ lyric: 'come', phones: ['k', 'ah', 'm'], stressed: true }],
  could: [{ lyric: 'could', phones: ['k', 'uh', 'd'] }],
  crying: [
    { lyric: 'cry', phones: ['k', 'r', 'ay'], stressed: true },
    { lyric: 'ing', phones: ['ih', 'ng'] },
  ],
  dancing: [
    { lyric: 'dan', phones: ['d', 'ae', 'n'], stressed: true },
    { lyric: 'cing', phones: ['s', 'ih', 'ng'] },
  ],
  dark: [{ lyric: 'dark', phones: ['d', 'aa', 'r', 'k'], stressed: true }],
  day: [{ lyric: 'day', phones: ['d', 'ey'], stressed: true }],
  days: [{ lyric: 'days', phones: ['d', 'ey', 'z'], stressed: true }],
  do: [{ lyric: 'do', phones: ['d', 'uw'] }],
  "don't": [{ lyric: "don't", phones: ['d', 'ow', 'n', 't'], stressed: true }],
  down: [{ lyric: 'down', phones: ['d', 'aw', 'n'], stressed: true }],
  dream: [{ lyric: 'dream', phones: ['d', 'r', 'iy', 'm'], stressed: true }],
  dreams: [{ lyric: 'dreams', phones: ['d', 'r', 'iy', 'm', 'z'], stressed: true }],
  earth: [{ lyric: 'earth', phones: ['er', 'th'], stressed: true }],
  echo: [
    { lyric: 'ech', phones: ['eh', 'k'], stressed: true },
    { lyric: 'o', phones: ['ow'] },
  ],
  echoes: [
    { lyric: 'ech', phones: ['eh', 'k'], stressed: true },
    { lyric: 'oes', phones: ['ow', 'z'] },
  ],
  even: [
    { lyric: 'e', phones: ['iy'], stressed: true },
    { lyric: 'ven', phones: ['v', 'ax', 'n'] },
  ],
  ever: [
    { lyric: 'ev', phones: ['eh', 'v'], stressed: true },
    { lyric: 'er', phones: ['er'] },
  ],
  every: [
    { lyric: 'ev', phones: ['eh', 'v'], stressed: true },
    { lyric: 'ry', phones: ['r', 'iy'] },
  ],
  eye: [{ lyric: 'eye', phones: ['ay'], stressed: true }],
  eyes: [{ lyric: 'eyes', phones: ['ay', 'z'], stressed: true }],
  fade: [{ lyric: 'fade', phones: ['f', 'ey', 'd'], stressed: true }],
  falling: [
    { lyric: 'fall', phones: ['f', 'ao', 'l'], stressed: true },
    { lyric: 'ing', phones: ['ih', 'ng'] },
  ],
  far: [{ lyric: 'far', phones: ['f', 'aa', 'r'], stressed: true }],
  feel: [{ lyric: 'feel', phones: ['f', 'iy', 'l'], stressed: true }],
  find: [{ lyric: 'find', phones: ['f', 'ay', 'n', 'd'], stressed: true }],
  fire: [
    { lyric: 'fi', phones: ['f', 'ay'], stressed: true },
    { lyric: 're', phones: ['er'] },
  ],
  flame: [{ lyric: 'flame', phones: ['f', 'l', 'ey', 'm'], stressed: true }],
  fly: [{ lyric: 'fly', phones: ['f', 'l', 'ay'], stressed: true }],
  flying: [
    { lyric: 'fly', phones: ['f', 'l', 'ay'], stressed: true },
    { lyric: 'ing', phones: ['ih', 'ng'] },
  ],
  for: [{ lyric: 'for', phones: ['f', 'ao', 'r'] }],
  forever: [
    { lyric: 'for', phones: ['f', 'ao', 'r'] },
    { lyric: 'ev', phones: ['eh', 'v'], stressed: true },
    { lyric: 'er', phones: ['er'] },
  ],
  free: [{ lyric: 'free', phones: ['f', 'r', 'iy'], stressed: true }],
  from: [{ lyric: 'from', phones: ['f', 'r', 'ah', 'm'] }],
  future: [
    { lyric: 'fu', phones: ['f', 'y', 'uw'], stressed: true },
    { lyric: 'ture', phones: ['ch', 'er'] },
  ],
  glass: [{ lyric: 'glass', phones: ['g', 'l', 'ae', 's'], stressed: true }],
  glow: [{ lyric: 'glow', phones: ['g', 'l', 'ow'], stressed: true }],
  go: [{ lyric: 'go', phones: ['g', 'ow'] }],
  gold: [{ lyric: 'gold', phones: ['g', 'ow', 'l', 'd'], stressed: true }],
  gone: [{ lyric: 'gone', phones: ['g', 'ao', 'n'], stressed: true }],
  good: [{ lyric: 'good', phones: ['g', 'uh', 'd'], stressed: true }],
  hand: [{ lyric: 'hand', phones: ['hh', 'ae', 'n', 'd'], stressed: true }],
  hands: [{ lyric: 'hands', phones: ['hh', 'ae', 'n', 'd', 'z'], stressed: true }],
  have: [{ lyric: 'have', phones: ['hh', 'ae', 'v'] }],
  he: [{ lyric: 'he', phones: ['hh', 'iy'] }],
  hear: [{ lyric: 'hear', phones: ['hh', 'iy', 'r'], stressed: true }],
  heart: [{ lyric: 'heart', phones: ['hh', 'aa', 'r', 't'], stressed: true }],
  heaven: [
    { lyric: 'heav', phones: ['hh', 'eh', 'v'], stressed: true },
    { lyric: 'en', phones: ['ax', 'n'] },
  ],
  here: [{ lyric: 'here', phones: ['hh', 'iy', 'r'], stressed: true }],
  high: [{ lyric: 'high', phones: ['hh', 'ay'], stressed: true }],
  higher: [
    { lyric: 'high', phones: ['hh', 'ay'], stressed: true },
    { lyric: 'er', phones: ['er'] },
  ],
  hold: [{ lyric: 'hold', phones: ['hh', 'ow', 'l', 'd'], stressed: true }],
  home: [{ lyric: 'home', phones: ['hh', 'ow', 'm'], stressed: true }],
  hope: [{ lyric: 'hope', phones: ['hh', 'ow', 'p'], stressed: true }],
  how: [{ lyric: 'how', phones: ['hh', 'aw'] }],
  i: [{ lyric: 'I', phones: ['ay'] }],
  "i'll": [{ lyric: "I'll", phones: ['ay', 'l'] }],
  "i'm": [{ lyric: "I'm", phones: ['ay', 'm'] }],
  "i've": [{ lyric: "I've", phones: ['ay', 'v'] }],
  in: [{ lyric: 'in', phones: ['ih', 'n'] }],
  into: [
    { lyric: 'in', phones: ['ih', 'n'], stressed: true },
    { lyric: 'to', phones: ['t', 'uw'] },
  ],
  is: [{ lyric: 'is', phones: ['ih', 'z'] }],
  it: [{ lyric: 'it', phones: ['ih', 't'] }],
  "it's": [{ lyric: "it's", phones: ['ih', 't', 's'] }],
  just: [{ lyric: 'just', phones: ['jh', 'ah', 's', 't'] }],
  keep: [{ lyric: 'keep', phones: ['k', 'iy', 'p'], stressed: true }],
  know: [{ lyric: 'know', phones: ['n', 'ow'], stressed: true }],
  last: [{ lyric: 'last', phones: ['l', 'ae', 's', 't'], stressed: true }],
  lasts: [{ lyric: 'lasts', phones: ['l', 'ae', 's', 't', 's'], stressed: true }],
  let: [{ lyric: 'let', phones: ['l', 'eh', 't'] }],
  "let's": [{ lyric: "let's", phones: ['l', 'eh', 't', 's'] }],
  life: [{ lyric: 'life', phones: ['l', 'ay', 'f'], stressed: true }],
  light: [{ lyric: 'light', phones: ['l', 'ay', 't'], stressed: true }],
  lights: [{ lyric: 'lights', phones: ['l', 'ay', 't', 's'], stressed: true }],
  like: [{ lyric: 'like', phones: ['l', 'ay', 'k'] }],
  live: [{ lyric: 'live', phones: ['l', 'ih', 'v'], stressed: true }],
  lonely: [
    { lyric: 'lone', phones: ['l', 'ow', 'n'], stressed: true },
    { lyric: 'ly', phones: ['l', 'iy'] },
  ],
  long: [{ lyric: 'long', phones: ['l', 'ao', 'ng'], stressed: true }],
  look: [{ lyric: 'look', phones: ['l', 'uh', 'k'], stressed: true }],
  lost: [{ lyric: 'lost', phones: ['l', 'ao', 's', 't'], stressed: true }],
  love: [{ lyric: 'love', phones: ['l', 'ah', 'v'], stressed: true }],
  make: [{ lyric: 'make', phones: ['m', 'ey', 'k'], stressed: true }],
  me: [{ lyric: 'me', phones: ['m', 'iy'] }],
  midnight: [
    { lyric: 'mid', phones: ['m', 'ih', 'd'], stressed: true },
    { lyric: 'night', phones: ['n', 'ay', 't'] },
  ],
  mind: [{ lyric: 'mind', phones: ['m', 'ay', 'n', 'd'], stressed: true }],
  mine: [{ lyric: 'mine', phones: ['m', 'ay', 'n'], stressed: true }],
  moment: [
    { lyric: 'mo', phones: ['m', 'ow'], stressed: true },
    { lyric: 'ment', phones: ['m', 'ax', 'n', 't'] },
  ],
  moon: [{ lyric: 'moon', phones: ['m', 'uw', 'n'], stressed: true }],
  moonlight: [
    { lyric: 'moon', phones: ['m', 'uw', 'n'], stressed: true },
    { lyric: 'light', phones: ['l', 'ay', 't'] },
  ],
  more: [{ lyric: 'more', phones: ['m', 'ao', 'r'], stressed: true }],
  morning: [
    { lyric: 'morn', phones: ['m', 'ao', 'r', 'n'], stressed: true },
    { lyric: 'ing', phones: ['ih', 'ng'] },
  ],
  music: [
    { lyric: 'mu', phones: ['m', 'y', 'uw'], stressed: true },
    { lyric: 'sic', phones: ['z', 'ih', 'k'] },
  ],
  my: [{ lyric: 'my', phones: ['m', 'ay'] }],
  name: [{ lyric: 'name', phones: ['n', 'ey', 'm'], stressed: true }],
  need: [{ lyric: 'need', phones: ['n', 'iy', 'd'], stressed: true }],
  neon: [
    { lyric: 'ne', phones: ['n', 'iy'], stressed: true },
    { lyric: 'on', phones: ['aa', 'n'] },
  ],
  never: [
    { lyric: 'nev', phones: ['n', 'eh', 'v'], stressed: true },
    { lyric: 'er', phones: ['er'] },
  ],
  new: [{ lyric: 'new', phones: ['n', 'uw'], stressed: true }],
  night: [{ lyric: 'night', phones: ['n', 'ay', 't'], stressed: true }],
  nights: [{ lyric: 'nights', phones: ['n', 'ay', 't', 's'], stressed: true }],
  no: [{ lyric: 'no', phones: ['n', 'ow'] }],
  nothing: [
    { lyric: 'noth', phones: ['n', 'ah', 'th'], stressed: true },
    { lyric: 'ing', phones: ['ih', 'ng'] },
  ],
  now: [{ lyric: 'now', phones: ['n', 'aw'], stressed: true }],
  ocean: [
    { lyric: 'o', phones: ['ow'], stressed: true },
    { lyric: 'cean', phones: ['sh', 'ax', 'n'] },
  ],
  of: [{ lyric: 'of', phones: ['ah', 'v'] }],
  oh: [{ lyric: 'oh', phones: ['ow'] }],
  on: [{ lyric: 'on', phones: ['aa', 'n'] }],
  one: [{ lyric: 'one', phones: ['w', 'ah', 'n'] }],
  only: [
    { lyric: 'on', phones: ['ow', 'n'], stressed: true },
    { lyric: 'ly', phones: ['l', 'iy'] },
  ],
  open: [
    { lyric: 'o', phones: ['ow'], stressed: true },
    { lyric: 'pen', phones: ['p', 'ax', 'n'] },
  ],
  or: [{ lyric: 'or', phones: ['ao', 'r'] }],
  our: [{ lyric: 'our', phones: ['aw', 'r'] }],
  out: [{ lyric: 'out', phones: ['aw', 't'], stressed: true }],
  over: [
    { lyric: 'o', phones: ['ow'], stressed: true },
    { lyric: 'ver', phones: ['v', 'er'] },
  ],
  pain: [{ lyric: 'pain', phones: ['p', 'ey', 'n'], stressed: true }],
  peace: [{ lyric: 'peace', phones: ['p', 'iy', 's'], stressed: true }],
  rain: [{ lyric: 'rain', phones: ['r', 'ey', 'n'], stressed: true }],
  rhythm: [
    { lyric: 'rhy', phones: ['r', 'ih'], stressed: true },
    { lyric: 'thm', phones: ['dh', 'ax', 'm'] },
  ],
  right: [{ lyric: 'right', phones: ['r', 'ay', 't'], stressed: true }],
  rise: [{ lyric: 'rise', phones: ['r', 'ay', 'z'], stressed: true }],
  run: [{ lyric: 'run', phones: ['r', 'ah', 'n'], stressed: true }],
  running: [
    { lyric: 'run', phones: ['r', 'ah', 'n'], stressed: true },
    { lyric: 'ning', phones: ['ih', 'ng'] },
  ],
  said: [{ lyric: 'said', phones: ['s', 'eh', 'd'] }],
  say: [{ lyric: 'say', phones: ['s', 'ey'], stressed: true }],
  see: [{ lyric: 'see', phones: ['s', 'iy'], stressed: true }],
  shadow: [
    { lyric: 'sha', phones: ['sh', 'ae'], stressed: true },
    { lyric: 'dow', phones: ['d', 'ow'] },
  ],
  shadows: [
    { lyric: 'sha', phones: ['sh', 'ae'], stressed: true },
    { lyric: 'dows', phones: ['d', 'ow', 'z'] },
  ],
  she: [{ lyric: 'she', phones: ['sh', 'iy'] }],
  shine: [{ lyric: 'shine', phones: ['sh', 'ay', 'n'], stressed: true }],
  shining: [
    { lyric: 'shi', phones: ['sh', 'ay'], stressed: true },
    { lyric: 'ning', phones: ['n', 'ih', 'ng'] },
  ],
  should: [{ lyric: 'should', phones: ['sh', 'uh', 'd'] }],
  silence: [
    { lyric: 'si', phones: ['s', 'ay'], stressed: true },
    { lyric: 'lence', phones: ['l', 'ax', 'n', 's'] },
  ],
  sing: [{ lyric: 'sing', phones: ['s', 'ih', 'ng'], stressed: true }],
  sky: [{ lyric: 'sky', phones: ['s', 'k', 'ay'], stressed: true }],
  so: [{ lyric: 'so', phones: ['s', 'ow'] }],
  song: [{ lyric: 'song', phones: ['s', 'ao', 'ng'], stressed: true }],
  soul: [{ lyric: 'soul', phones: ['s', 'ow', 'l'], stressed: true }],
  sound: [{ lyric: 'sound', phones: ['s', 'aw', 'n', 'd'], stressed: true }],
  star: [{ lyric: 'star', phones: ['s', 't', 'aa', 'r'], stressed: true }],
  starlight: [
    { lyric: 'star', phones: ['s', 't', 'aa', 'r'], stressed: true },
    { lyric: 'light', phones: ['l', 'ay', 't'] },
  ],
  stars: [{ lyric: 'stars', phones: ['s', 't', 'aa', 'r', 'z'], stressed: true }],
  stay: [{ lyric: 'stay', phones: ['s', 't', 'ey'], stressed: true }],
  still: [{ lyric: 'still', phones: ['s', 't', 'ih', 'l'], stressed: true }],
  street: [{ lyric: 'street', phones: ['s', 't', 'r', 'iy', 't'], stressed: true }],
  strong: [{ lyric: 'strong', phones: ['s', 't', 'r', 'ao', 'ng'], stressed: true }],
  summer: [
    { lyric: 'sum', phones: ['s', 'ah', 'm'], stressed: true },
    { lyric: 'mer', phones: ['er'] },
  ],
  sun: [{ lyric: 'sun', phones: ['s', 'ah', 'n'], stressed: true }],
  sweet: [{ lyric: 'sweet', phones: ['s', 'w', 'iy', 't'], stressed: true }],
  take: [{ lyric: 'take', phones: ['t', 'ey', 'k'], stressed: true }],
  tears: [{ lyric: 'tears', phones: ['t', 'iy', 'r', 'z'], stressed: true }],
  tell: [{ lyric: 'tell', phones: ['t', 'eh', 'l'], stressed: true }],
  that: [{ lyric: 'that', phones: ['dh', 'ae', 't'] }],
  the: [{ lyric: 'the', phones: ['dh', 'ax'] }],
  their: [{ lyric: 'their', phones: ['dh', 'eh', 'r'] }],
  them: [{ lyric: 'them', phones: ['dh', 'eh', 'm'] }],
  then: [{ lyric: 'then', phones: ['dh', 'eh', 'n'] }],
  there: [{ lyric: 'there', phones: ['dh', 'eh', 'r'] }],
  these: [{ lyric: 'these', phones: ['dh', 'iy', 'z'] }],
  they: [{ lyric: 'they', phones: ['dh', 'ey'] }],
  think: [{ lyric: 'think', phones: ['th', 'ih', 'ng', 'k'], stressed: true }],
  this: [{ lyric: 'this', phones: ['dh', 'ih', 's'] }],
  those: [{ lyric: 'those', phones: ['dh', 'ow', 'z'] }],
  thought: [{ lyric: 'thought', phones: ['th', 'ao', 't'], stressed: true }],
  three: [{ lyric: 'three', phones: ['th', 'r', 'iy'], stressed: true }],
  through: [{ lyric: 'through', phones: ['th', 'r', 'uw'], stressed: true }],
  till: [{ lyric: 'till', phones: ['t', 'ih', 'l'] }],
  time: [{ lyric: 'time', phones: ['t', 'ay', 'm'], stressed: true }],
  to: [{ lyric: 'to', phones: ['t', 'uw'] }],
  today: [
    { lyric: 'to', phones: ['t', 'uw'] },
    { lyric: 'day', phones: ['d', 'ey'], stressed: true },
  ],
  together: [
    { lyric: 'to', phones: ['t', 'uw'] },
    { lyric: 'ge', phones: ['g', 'eh'], stressed: true },
    { lyric: 'ther', phones: ['dh', 'er'] },
  ],
  tomorrow: [
    { lyric: 'to', phones: ['t', 'uw'] },
    { lyric: 'mor', phones: ['m', 'aa', 'r'], stressed: true },
    { lyric: 'row', phones: ['ow'] },
  ],
  tonight: [
    { lyric: 'to', phones: ['t', 'uw'] },
    { lyric: 'night', phones: ['n', 'ay', 't'], stressed: true },
  ],
  touch: [{ lyric: 'touch', phones: ['t', 'ah', 'ch'], stressed: true }],
  true: [{ lyric: 'true', phones: ['t', 'r', 'uw'], stressed: true }],
  truth: [{ lyric: 'truth', phones: ['t', 'r', 'uw', 'th'], stressed: true }],
  under: [
    { lyric: 'un', phones: ['ah', 'n'], stressed: true },
    { lyric: 'der', phones: ['d', 'er'] },
  ],
  until: [
    { lyric: 'un', phones: ['ah', 'n'] },
    { lyric: 'til', phones: ['t', 'ih', 'l'], stressed: true },
  ],
  up: [{ lyric: 'up', phones: ['ah', 'p'] }],
  voice: [{ lyric: 'voice', phones: ['v', 'oy', 's'], stressed: true }],
  voices: [
    { lyric: 'voi', phones: ['v', 'oy'], stressed: true },
    { lyric: 'ces', phones: ['s', 'ih', 'z'] },
  ],
  wait: [{ lyric: 'wait', phones: ['w', 'ey', 't'], stressed: true }],
  waiting: [
    { lyric: 'wait', phones: ['w', 'ey', 't'], stressed: true },
    { lyric: 'ing', phones: ['ih', 'ng'] },
  ],
  wake: [{ lyric: 'wake', phones: ['w', 'ey', 'k'], stressed: true }],
  walk: [{ lyric: 'walk', phones: ['w', 'ao', 'k'], stressed: true }],
  want: [{ lyric: 'want', phones: ['w', 'aa', 'n', 't'], stressed: true }],
  was: [{ lyric: 'was', phones: ['w', 'ah', 'z'] }],
  water: [
    { lyric: 'wa', phones: ['w', 'ao'], stressed: true },
    { lyric: 'ter', phones: ['t', 'er'] },
  ],
  wave: [{ lyric: 'wave', phones: ['w', 'ey', 'v'], stressed: true }],
  waves: [{ lyric: 'waves', phones: ['w', 'ey', 'v', 'z'], stressed: true }],
  way: [{ lyric: 'way', phones: ['w', 'ey'], stressed: true }],
  we: [{ lyric: 'we', phones: ['w', 'iy'] }],
  "we're": [{ lyric: "we're", phones: ['w', 'iy', 'r'] }],
  were: [{ lyric: 'were', phones: ['w', 'er'] }],
  what: [{ lyric: 'what', phones: ['w', 'ah', 't'] }],
  when: [{ lyric: 'when', phones: ['w', 'eh', 'n'] }],
  where: [{ lyric: 'where', phones: ['w', 'eh', 'r'] }],
  whisper: [
    { lyric: 'whis', phones: ['w', 'ih', 's'], stressed: true },
    { lyric: 'per', phones: ['p', 'er'] },
  ],
  white: [{ lyric: 'white', phones: ['w', 'ay', 't'], stressed: true }],
  who: [{ lyric: 'who', phones: ['hh', 'uw'] }],
  why: [{ lyric: 'why', phones: ['w', 'ay'] }],
  wild: [{ lyric: 'wild', phones: ['w', 'ay', 'l', 'd'], stressed: true }],
  will: [{ lyric: 'will', phones: ['w', 'ih', 'l'] }],
  wind: [{ lyric: 'wind', phones: ['w', 'ih', 'n', 'd'], stressed: true }],
  wings: [{ lyric: 'wings', phones: ['w', 'ih', 'ng', 'z'], stressed: true }],
  wish: [{ lyric: 'wish', phones: ['w', 'ih', 'sh'], stressed: true }],
  with: [{ lyric: 'with', phones: ['w', 'ih', 'dh'] }],
  without: [
    { lyric: 'with', phones: ['w', 'ih', 'dh'] },
    { lyric: 'out', phones: ['aw', 't'], stressed: true },
  ],
  "won't": [{ lyric: "won't", phones: ['w', 'ow', 'n', 't'], stressed: true }],
  words: [{ lyric: 'words', phones: ['w', 'er', 'd', 'z'], stressed: true }],
  world: [{ lyric: 'world', phones: ['w', 'er', 'l', 'd'], stressed: true }],
  would: [{ lyric: 'would', phones: ['w', 'uh', 'd'] }],
  you: [{ lyric: 'you', phones: ['y', 'uw'] }],
  "you're": [{ lyric: "you're", phones: ['y', 'uh', 'r'] }],
  your: [{ lyric: 'your', phones: ['y', 'uh', 'r'] }],
  about: [
    { lyric: 'a', phones: ['ax'] },
    { lyric: 'bout', phones: ['b', 'aw', 't'], stressed: true },
  ],
  across: [
    { lyric: 'a', phones: ['ax'] },
    { lyric: 'cross', phones: ['k', 'r', 'ao', 's'], stressed: true },
  ],
  after: [
    { lyric: 'af', phones: ['ae', 'f'], stressed: true },
    { lyric: 'ter', phones: ['t', 'er'] },
  ],
  air: [{ lyric: 'air', phones: ['eh', 'r'], stressed: true }],
  almost: [
    { lyric: 'al', phones: ['ao', 'l'], stressed: true },
    { lyric: 'most', phones: ['m', 'ow', 's', 't'] },
  ],
  also: [
    { lyric: 'al', phones: ['ao', 'l'], stressed: true },
    { lyric: 'so', phones: ['s', 'ow'] },
  ],
  although: [
    { lyric: 'al', phones: ['ao', 'l'] },
    { lyric: 'though', phones: ['dh', 'ow'], stressed: true },
  ],
  another: [
    { lyric: 'a', phones: ['ax'] },
    { lyric: 'no', phones: ['n', 'ah'], stressed: true },
    { lyric: 'ther', phones: ['dh', 'er'] },
  ],
  any: [
    { lyric: 'an', phones: ['eh', 'n'], stressed: true },
    { lyric: 'y', phones: ['iy'] },
  ],
  anything: [
    { lyric: 'an', phones: ['eh', 'n'], stressed: true },
    { lyric: 'y', phones: ['iy'] },
    { lyric: 'thing', phones: ['th', 'ih', 'ng'] },
  ],
  baby: [
    { lyric: 'ba', phones: ['b', 'ey'], stressed: true },
    { lyric: 'by', phones: ['b', 'iy'] },
  ],
  back: [{ lyric: 'back', phones: ['b', 'ae', 'k'], stressed: true }],
  bear: [{ lyric: 'bear', phones: ['b', 'eh', 'r'], stressed: true }],
  beautiful: [
    { lyric: 'beau', phones: ['b', 'y', 'uw'], stressed: true },
    { lyric: 'ti', phones: ['t', 'ih'] },
    { lyric: 'ful', phones: ['f', 'uh', 'l'] },
  ],
  because: [
    { lyric: 'be', phones: ['b', 'ih'] },
    { lyric: 'cause', phones: ['k', 'ao', 'z'], stressed: true },
  ],
  better: [
    { lyric: 'bet', phones: ['b', 'eh', 't'], stressed: true },
    { lyric: 'ter', phones: ['er'] },
  ],
  between: [
    { lyric: 'be', phones: ['b', 'ih'] },
    { lyric: 'tween', phones: ['t', 'w', 'iy', 'n'], stressed: true },
  ],
  beyond: [
    { lyric: 'be', phones: ['b', 'ih'] },
    { lyric: 'yond', phones: ['y', 'aa', 'n', 'd'], stressed: true },
  ],
  bird: [{ lyric: 'bird', phones: ['b', 'er', 'd'], stressed: true }],
  black: [{ lyric: 'black', phones: ['b', 'l', 'ae', 'k'], stressed: true }],
  blind: [{ lyric: 'blind', phones: ['b', 'l', 'ay', 'n', 'd'], stressed: true }],
  blood: [{ lyric: 'blood', phones: ['b', 'l', 'ah', 'd'], stressed: true }],
  body: [
    { lyric: 'bo', phones: ['b', 'aa'], stressed: true },
    { lyric: 'dy', phones: ['d', 'iy'] },
  ],
  born: [{ lyric: 'born', phones: ['b', 'ao', 'r', 'n'], stressed: true }],
  both: [{ lyric: 'both', phones: ['b', 'ow', 'th'], stressed: true }],
  bought: [{ lyric: 'bought', phones: ['b', 'ao', 't'], stressed: true }],
  break: [{ lyric: 'break', phones: ['b', 'r', 'ey', 'k'], stressed: true }],
  bring: [{ lyric: 'bring', phones: ['b', 'r', 'ih', 'ng'], stressed: true }],
  brother: [
    { lyric: 'bro', phones: ['b', 'r', 'ah'], stressed: true },
    { lyric: 'ther', phones: ['dh', 'er'] },
  ],
  brought: [{ lyric: 'brought', phones: ['b', 'r', 'ao', 't'], stressed: true }],
  burn: [{ lyric: 'burn', phones: ['b', 'er', 'n'], stressed: true }],
  call: [{ lyric: 'call', phones: ['k', 'ao', 'l'], stressed: true }],
  care: [{ lyric: 'care', phones: ['k', 'eh', 'r'], stressed: true }],
  carry: [
    { lyric: 'car', phones: ['k', 'eh', 'r'], stressed: true },
    { lyric: 'ry', phones: ['iy'] },
  ],
  caught: [{ lyric: 'caught', phones: ['k', 'ao', 't'], stressed: true }],
  clear: [{ lyric: 'clear', phones: ['k', 'l', 'ih', 'r'], stressed: true }],
  color: [
    { lyric: 'co', phones: ['k', 'ah'], stressed: true },
    { lyric: 'lor', phones: ['l', 'er'] },
  ],
  cool: [{ lyric: 'cool', phones: ['k', 'uw', 'l'], stressed: true }],
  dare: [{ lyric: 'dare', phones: ['d', 'eh', 'r'], stressed: true }],
  dead: [{ lyric: 'dead', phones: ['d', 'eh', 'd'], stressed: true }],
  dear: [{ lyric: 'dear', phones: ['d', 'ih', 'r'], stressed: true }],
  deep: [{ lyric: 'deep', phones: ['d', 'iy', 'p'], stressed: true }],
  die: [{ lyric: 'die', phones: ['d', 'ay'], stressed: true }],
  door: [{ lyric: 'door', phones: ['d', 'ao', 'r'], stressed: true }],
  drive: [{ lyric: 'drive', phones: ['d', 'r', 'ay', 'v'], stressed: true }],
  dry: [{ lyric: 'dry', phones: ['d', 'r', 'ay'], stressed: true }],
  each: [{ lyric: 'each', phones: ['iy', 'ch'], stressed: true }],
  early: [
    { lyric: 'ear', phones: ['er'], stressed: true },
    { lyric: 'ly', phones: ['l', 'iy'] },
  ],
  easy: [
    { lyric: 'ea', phones: ['iy'], stressed: true },
    { lyric: 'sy', phones: ['z', 'iy'] },
  ],
  empty: [
    { lyric: 'emp', phones: ['eh', 'm', 'p'], stressed: true },
    { lyric: 'ty', phones: ['t', 'iy'] },
  ],
  end: [{ lyric: 'end', phones: ['eh', 'n', 'd'], stressed: true }],
  enough: [
    { lyric: 'e', phones: ['ih'] },
    { lyric: 'nough', phones: ['n', 'ah', 'f'], stressed: true },
  ],
  evening: [
    { lyric: 'eve', phones: ['iy', 'v'], stressed: true },
    { lyric: 'ning', phones: ['n', 'ih', 'ng'] },
  ],
  everything: [
    { lyric: 'ev', phones: ['eh', 'v'], stressed: true },
    { lyric: 'ry', phones: ['r', 'iy'] },
    { lyric: 'thing', phones: ['th', 'ih', 'ng'] },
  ],
  everywhere: [
    { lyric: 'ev', phones: ['eh', 'v'], stressed: true },
    { lyric: 'ry', phones: ['r', 'iy'] },
    { lyric: 'where', phones: ['w', 'eh', 'r'] },
  ],
  face: [{ lyric: 'face', phones: ['f', 'ey', 's'], stressed: true }],
  fair: [{ lyric: 'fair', phones: ['f', 'eh', 'r'], stressed: true }],
  faith: [{ lyric: 'faith', phones: ['f', 'ey', 'th'], stressed: true }],
  fall: [{ lyric: 'fall', phones: ['f', 'ao', 'l'], stressed: true }],
  fast: [{ lyric: 'fast', phones: ['f', 'ae', 's', 't'], stressed: true }],
  father: [
    { lyric: 'fa', phones: ['f', 'aa'], stressed: true },
    { lyric: 'ther', phones: ['dh', 'er'] },
  ],
  fear: [{ lyric: 'fear', phones: ['f', 'ih', 'r'], stressed: true }],
  fell: [{ lyric: 'fell', phones: ['f', 'eh', 'l'], stressed: true }],
  felt: [{ lyric: 'felt', phones: ['f', 'eh', 'l', 't'], stressed: true }],
  few: [{ lyric: 'few', phones: ['f', 'y', 'uw'], stressed: true }],
  fight: [{ lyric: 'fight', phones: ['f', 'ay', 't'], stressed: true }],
  finally: [
    { lyric: 'fi', phones: ['f', 'ay'], stressed: true },
    { lyric: 'nal', phones: ['n', 'ax', 'l'] },
    { lyric: 'ly', phones: ['l', 'iy'] },
  ],
  first: [{ lyric: 'first', phones: ['f', 'er', 's', 't'], stressed: true }],
  floor: [{ lyric: 'floor', phones: ['f', 'l', 'ao', 'r'], stressed: true }],
  follow: [
    { lyric: 'fol', phones: ['f', 'aa', 'l'], stressed: true },
    { lyric: 'low', phones: ['ow'] },
  ],
  fought: [{ lyric: 'fought', phones: ['f', 'ao', 't'], stressed: true }],
  found: [{ lyric: 'found', phones: ['f', 'aw', 'n', 'd'], stressed: true }],
  friend: [{ lyric: 'friend', phones: ['f', 'r', 'eh', 'n', 'd'], stressed: true }],
  friends: [{ lyric: 'friends', phones: ['f', 'r', 'eh', 'n', 'd', 'z'], stressed: true }],
  full: [{ lyric: 'full', phones: ['f', 'uh', 'l'], stressed: true }],
  gave: [{ lyric: 'gave', phones: ['g', 'ey', 'v'], stressed: true }],
  get: [{ lyric: 'get', phones: ['g', 'eh', 't'] }],
  ghost: [{ lyric: 'ghost', phones: ['g', 'ow', 's', 't'], stressed: true }],
  girl: [{ lyric: 'girl', phones: ['g', 'er', 'l'], stressed: true }],
  give: [{ lyric: 'give', phones: ['g', 'ih', 'v'], stressed: true }],
  glory: [
    { lyric: 'glo', phones: ['g', 'l', 'ao'], stressed: true },
    { lyric: 'ry', phones: ['r', 'iy'] },
  ],
  going: [
    { lyric: 'go', phones: ['g', 'ow'], stressed: true },
    { lyric: 'ing', phones: ['ih', 'ng'] },
  ],
  grace: [{ lyric: 'grace', phones: ['g', 'r', 'ey', 's'], stressed: true }],
  gray: [{ lyric: 'gray', phones: ['g', 'r', 'ey'], stressed: true }],
  great: [{ lyric: 'great', phones: ['g', 'r', 'ey', 't'], stressed: true }],
  green: [{ lyric: 'green', phones: ['g', 'r', 'iy', 'n'], stressed: true }],
  ground: [{ lyric: 'ground', phones: ['g', 'r', 'aw', 'n', 'd'], stressed: true }],
  grow: [{ lyric: 'grow', phones: ['g', 'r', 'ow'], stressed: true }],
  had: [{ lyric: 'had', phones: ['hh', 'ae', 'd'] }],
  hair: [{ lyric: 'hair', phones: ['hh', 'eh', 'r'], stressed: true }],
  half: [{ lyric: 'half', phones: ['hh', 'ae', 'f'], stressed: true }],
  happy: [
    { lyric: 'hap', phones: ['hh', 'ae', 'p'], stressed: true },
    { lyric: 'py', phones: ['iy'] },
  ],
  hard: [{ lyric: 'hard', phones: ['hh', 'aa', 'r', 'd'], stressed: true }],
  has: [{ lyric: 'has', phones: ['hh', 'ae', 'z'] }],
  head: [{ lyric: 'head', phones: ['hh', 'eh', 'd'], stressed: true }],
  heard: [{ lyric: 'heard', phones: ['hh', 'er', 'd'], stressed: true }],
  heavy: [
    { lyric: 'hea', phones: ['hh', 'eh'], stressed: true },
    { lyric: 'vy', phones: ['v', 'iy'] },
  ],
  help: [{ lyric: 'help', phones: ['hh', 'eh', 'l', 'p'], stressed: true }],
  her: [{ lyric: 'her', phones: ['hh', 'er'] }],
  him: [{ lyric: 'him', phones: ['hh', 'ih', 'm'] }],
  his: [{ lyric: 'his', phones: ['hh', 'ih', 'z'] }],
  hour: [{ lyric: 'hour', phones: ['aw', 'er'], stressed: true }],
  house: [{ lyric: 'house', phones: ['hh', 'aw', 's'], stressed: true }],
  human: [
    { lyric: 'hu', phones: ['hh', 'y', 'uw'], stressed: true },
    { lyric: 'man', phones: ['m', 'ax', 'n'] },
  ],
  hurt: [{ lyric: 'hurt', phones: ['hh', 'er', 't'], stressed: true }],
  inside: [
    { lyric: 'in', phones: ['ih', 'n'] },
    { lyric: 'side', phones: ['s', 'ay', 'd'], stressed: true },
  ],
  kept: [{ lyric: 'kept', phones: ['k', 'eh', 'p', 't'], stressed: true }],
  key: [{ lyric: 'key', phones: ['k', 'iy'], stressed: true }],
  kind: [{ lyric: 'kind', phones: ['k', 'ay', 'n', 'd'], stressed: true }],
  knew: [{ lyric: 'knew', phones: ['n', 'uw'], stressed: true }],
  known: [{ lyric: 'known', phones: ['n', 'ow', 'n'], stressed: true }],
  laugh: [{ lyric: 'laugh', phones: ['l', 'ae', 'f'], stressed: true }],
  learn: [{ lyric: 'learn', phones: ['l', 'er', 'n'], stressed: true }],
  leave: [{ lyric: 'leave', phones: ['l', 'iy', 'v'], stressed: true }],
  left: [{ lyric: 'left', phones: ['l', 'eh', 'f', 't'], stressed: true }],
  less: [{ lyric: 'less', phones: ['l', 'eh', 's'] }],
  lie: [{ lyric: 'lie', phones: ['l', 'ay'], stressed: true }],
  lies: [{ lyric: 'lies', phones: ['l', 'ay', 'z'], stressed: true }],
  listen: [
    { lyric: 'lis', phones: ['l', 'ih', 's'], stressed: true },
    { lyric: 'ten', phones: ['ax', 'n'] },
  ],
  little: [
    { lyric: 'lit', phones: ['l', 'ih', 't'], stressed: true },
    { lyric: 'tle', phones: ['ax', 'l'] },
  ],
  lose: [{ lyric: 'lose', phones: ['l', 'uw', 'z'], stressed: true }],
  made: [{ lyric: 'made', phones: ['m', 'ey', 'd'], stressed: true }],
  many: [
    { lyric: 'ma', phones: ['m', 'eh'], stressed: true },
    { lyric: 'ny', phones: ['n', 'iy'] },
  ],
  may: [{ lyric: 'may', phones: ['m', 'ey'] }],
  maybe: [
    { lyric: 'may', phones: ['m', 'ey'], stressed: true },
    { lyric: 'be', phones: ['b', 'iy'] },
  ],
  mean: [{ lyric: 'mean', phones: ['m', 'iy', 'n'], stressed: true }],
  memory: [
    { lyric: 'me', phones: ['m', 'eh'], stressed: true },
    { lyric: 'mo', phones: ['m', 'er'] },
    { lyric: 'ry', phones: ['iy'] },
  ],
  might: [{ lyric: 'might', phones: ['m', 'ay', 't'], stressed: true }],
  miss: [{ lyric: 'miss', phones: ['m', 'ih', 's'], stressed: true }],
  mother: [
    { lyric: 'mo', phones: ['m', 'ah'], stressed: true },
    { lyric: 'ther', phones: ['dh', 'er'] },
  ],
  move: [{ lyric: 'move', phones: ['m', 'uw', 'v'], stressed: true }],
  much: [{ lyric: 'much', phones: ['m', 'ah', 'ch'], stressed: true }],
  must: [{ lyric: 'must', phones: ['m', 'ah', 's', 't'] }],
  myself: [
    { lyric: 'my', phones: ['m', 'ay'] },
    { lyric: 'self', phones: ['s', 'eh', 'l', 'f'], stressed: true },
  ],
  near: [{ lyric: 'near', phones: ['n', 'ih', 'r'], stressed: true }],
  next: [{ lyric: 'next', phones: ['n', 'eh', 'k', 's', 't'], stressed: true }],
  none: [{ lyric: 'none', phones: ['n', 'ah', 'n'], stressed: true }],
  nowhere: [
    { lyric: 'no', phones: ['n', 'ow'], stressed: true },
    { lyric: 'where', phones: ['w', 'eh', 'r'] },
  ],
  old: [{ lyric: 'old', phones: ['ow', 'l', 'd'], stressed: true }],
  once: [{ lyric: 'once', phones: ['w', 'ah', 'n', 's'], stressed: true }],
  other: [
    { lyric: 'o', phones: ['ah'], stressed: true },
    { lyric: 'ther', phones: ['dh', 'er'] },
  ],
  outside: [
    { lyric: 'out', phones: ['aw', 't'], stressed: true },
    { lyric: 'side', phones: ['s', 'ay', 'd'] },
  ],
  own: [{ lyric: 'own', phones: ['ow', 'n'], stressed: true }],
  pair: [{ lyric: 'pair', phones: ['p', 'eh', 'r'], stressed: true }],
  part: [{ lyric: 'part', phones: ['p', 'aa', 'r', 't'], stressed: true }],
  past: [{ lyric: 'past', phones: ['p', 'ae', 's', 't'], stressed: true }],
  people: [
    { lyric: 'peo', phones: ['p', 'iy'], stressed: true },
    { lyric: 'ple', phones: ['p', 'ax', 'l'] },
  ],
  place: [{ lyric: 'place', phones: ['p', 'l', 'ey', 's'], stressed: true }],
  play: [{ lyric: 'play', phones: ['p', 'l', 'ey'], stressed: true }],
  please: [{ lyric: 'please', phones: ['p', 'l', 'iy', 'z'], stressed: true }],
  poor: [{ lyric: 'poor', phones: ['p', 'uh', 'r'], stressed: true }],
  pour: [{ lyric: 'pour', phones: ['p', 'ao', 'r'], stressed: true }],
  power: [
    { lyric: 'pow', phones: ['p', 'aw'], stressed: true },
    { lyric: 'er', phones: ['er'] },
  ],
  pretty: [
    { lyric: 'pret', phones: ['p', 'r', 'ih', 't'], stressed: true },
    { lyric: 'ty', phones: ['iy'] },
  ],
  promise: [
    { lyric: 'pro', phones: ['p', 'r', 'aa'], stressed: true },
    { lyric: 'mise', phones: ['m', 'ih', 's'] },
  ],
  prove: [{ lyric: 'prove', phones: ['p', 'r', 'uw', 'v'], stressed: true }],
  pure: [{ lyric: 'pure', phones: ['p', 'y', 'uh', 'r'], stressed: true }],
  put: [{ lyric: 'put', phones: ['p', 'uh', 't'] }],
  quiet: [
    { lyric: 'qui', phones: ['k', 'w', 'ay'], stressed: true },
    { lyric: 'et', phones: ['ax', 't'] },
  ],
  reach: [{ lyric: 'reach', phones: ['r', 'iy', 'ch'], stressed: true }],
  read: [{ lyric: 'read', phones: ['r', 'iy', 'd'], stressed: true }],
  ready: [
    { lyric: 'rea', phones: ['r', 'eh'], stressed: true },
    { lyric: 'dy', phones: ['d', 'iy'] },
  ],
  real: [{ lyric: 'real', phones: ['r', 'iy', 'l'], stressed: true }],
  really: [
    { lyric: 'real', phones: ['r', 'ih', 'l'], stressed: true },
    { lyric: 'ly', phones: ['iy'] },
  ],
  remember: [
    { lyric: 're', phones: ['r', 'ih'] },
    { lyric: 'mem', phones: ['m', 'eh', 'm'], stressed: true },
    { lyric: 'ber', phones: ['b', 'er'] },
  ],
  rest: [{ lyric: 'rest', phones: ['r', 'eh', 's', 't'], stressed: true }],
  road: [{ lyric: 'road', phones: ['r', 'ow', 'd'], stressed: true }],
  room: [{ lyric: 'room', phones: ['r', 'uw', 'm'], stressed: true }],
  rough: [{ lyric: 'rough', phones: ['r', 'ah', 'f'], stressed: true }],
  round: [{ lyric: 'round', phones: ['r', 'aw', 'n', 'd'], stressed: true }],
  same: [{ lyric: 'same', phones: ['s', 'ey', 'm'], stressed: true }],
  save: [{ lyric: 'save', phones: ['s', 'ey', 'v'], stressed: true }],
  saw: [{ lyric: 'saw', phones: ['s', 'ao'], stressed: true }],
  says: [{ lyric: 'says', phones: ['s', 'eh', 'z'] }],
  sea: [{ lyric: 'sea', phones: ['s', 'iy'], stressed: true }],
  search: [{ lyric: 'search', phones: ['s', 'er', 'ch'], stressed: true }],
  second: [
    { lyric: 'se', phones: ['s', 'eh'], stressed: true },
    { lyric: 'cond', phones: ['k', 'ax', 'n', 'd'] },
  ],
  secret: [
    { lyric: 'se', phones: ['s', 'iy'], stressed: true },
    { lyric: 'cret', phones: ['k', 'r', 'ax', 't'] },
  ],
  seen: [{ lyric: 'seen', phones: ['s', 'iy', 'n'], stressed: true }],
  share: [{ lyric: 'share', phones: ['sh', 'eh', 'r'], stressed: true }],
  show: [{ lyric: 'show', phones: ['sh', 'ow'], stressed: true }],
  side: [{ lyric: 'side', phones: ['s', 'ay', 'd'], stressed: true }],
  sigh: [{ lyric: 'sigh', phones: ['s', 'ay'], stressed: true }],
  sight: [{ lyric: 'sight', phones: ['s', 'ay', 't'], stressed: true }],
  sign: [{ lyric: 'sign', phones: ['s', 'ay', 'n'], stressed: true }],
  silver: [
    { lyric: 'sil', phones: ['s', 'ih', 'l'], stressed: true },
    { lyric: 'ver', phones: ['v', 'er'] },
  ],
  simple: [
    { lyric: 'sim', phones: ['s', 'ih', 'm'], stressed: true },
    { lyric: 'ple', phones: ['p', 'ax', 'l'] },
  ],
  since: [{ lyric: 'since', phones: ['s', 'ih', 'n', 's'] }],
  sleep: [{ lyric: 'sleep', phones: ['s', 'l', 'iy', 'p'], stressed: true }],
  slow: [{ lyric: 'slow', phones: ['s', 'l', 'ow'], stressed: true }],
  small: [{ lyric: 'small', phones: ['s', 'm', 'ao', 'l'], stressed: true }],
  smile: [{ lyric: 'smile', phones: ['s', 'm', 'ay', 'l'], stressed: true }],
  snow: [{ lyric: 'snow', phones: ['s', 'n', 'ow'], stressed: true }],
  soft: [{ lyric: 'soft', phones: ['s', 'ao', 'f', 't'], stressed: true }],
  some: [{ lyric: 'some', phones: ['s', 'ah', 'm'] }],
  someone: [
    { lyric: 'some', phones: ['s', 'ah', 'm'], stressed: true },
    { lyric: 'one', phones: ['w', 'ah', 'n'] },
  ],
  something: [
    { lyric: 'some', phones: ['s', 'ah', 'm'], stressed: true },
    { lyric: 'thing', phones: ['th', 'ih', 'ng'] },
  ],
  sometimes: [
    { lyric: 'some', phones: ['s', 'ah', 'm'], stressed: true },
    { lyric: 'times', phones: ['t', 'ay', 'm', 'z'] },
  ],
  somewhere: [
    { lyric: 'some', phones: ['s', 'ah', 'm'], stressed: true },
    { lyric: 'where', phones: ['w', 'eh', 'r'] },
  ],
  soon: [{ lyric: 'soon', phones: ['s', 'uw', 'n'], stressed: true }],
  sorry: [
    { lyric: 'sor', phones: ['s', 'aa', 'r'], stressed: true },
    { lyric: 'ry', phones: ['iy'] },
  ],
  speak: [{ lyric: 'speak', phones: ['s', 'p', 'iy', 'k'], stressed: true }],
  stand: [{ lyric: 'stand', phones: ['s', 't', 'ae', 'n', 'd'], stressed: true }],
  stare: [{ lyric: 'stare', phones: ['s', 't', 'eh', 'r'], stressed: true }],
  start: [{ lyric: 'start', phones: ['s', 't', 'aa', 'r', 't'], stressed: true }],
  stop: [{ lyric: 'stop', phones: ['s', 't', 'aa', 'p'], stressed: true }],
  storm: [{ lyric: 'storm', phones: ['s', 't', 'ao', 'r', 'm'], stressed: true }],
  story: [
    { lyric: 'sto', phones: ['s', 't', 'ao'], stressed: true },
    { lyric: 'ry', phones: ['r', 'iy'] },
  ],
  strange: [{ lyric: 'strange', phones: ['s', 't', 'r', 'ey', 'n', 'jh'], stressed: true }],
  sure: [{ lyric: 'sure', phones: ['sh', 'uh', 'r'], stressed: true }],
  swear: [{ lyric: 'swear', phones: ['s', 'w', 'eh', 'r'], stressed: true }],
  talk: [{ lyric: 'talk', phones: ['t', 'ao', 'k'], stressed: true }],
  taught: [{ lyric: 'taught', phones: ['t', 'ao', 't'], stressed: true }],
  tear: [{ lyric: 'tear', phones: ['t', 'ih', 'r'], stressed: true }],
  than: [{ lyric: 'than', phones: ['dh', 'ae', 'n'] }],
  thank: [{ lyric: 'thank', phones: ['th', 'ae', 'ng', 'k'], stressed: true }],
  "that's": [{ lyric: "that's", phones: ['dh', 'ae', 't', 's'] }],
  "there's": [{ lyric: "there's", phones: ['dh', 'eh', 'r', 'z'] }],
  "they're": [{ lyric: "they're", phones: ['dh', 'eh', 'r'] }],
  thing: [{ lyric: 'thing', phones: ['th', 'ih', 'ng'], stressed: true }],
  things: [{ lyric: 'things', phones: ['th', 'ih', 'ng', 'z'], stressed: true }],
  though: [{ lyric: 'though', phones: ['dh', 'ow'] }],
  thousand: [
    { lyric: 'thou', phones: ['th', 'aw'], stressed: true },
    { lyric: 'sand', phones: ['z', 'ax', 'n', 'd'] },
  ],
  tired: [
    { lyric: 'ti', phones: ['t', 'ay'], stressed: true },
    { lyric: 'red', phones: ['er', 'd'] },
  ],
  told: [{ lyric: 'told', phones: ['t', 'ow', 'l', 'd'], stressed: true }],
  too: [{ lyric: 'too', phones: ['t', 'uw'] }],
  took: [{ lyric: 'took', phones: ['t', 'uh', 'k'], stressed: true }],
  tough: [{ lyric: 'tough', phones: ['t', 'ah', 'f'], stressed: true }],
  tour: [{ lyric: 'tour', phones: ['t', 'uh', 'r'], stressed: true }],
  town: [{ lyric: 'town', phones: ['t', 'aw', 'n'], stressed: true }],
  tried: [{ lyric: 'tried', phones: ['t', 'r', 'ay', 'd'], stressed: true }],
  try: [{ lyric: 'try', phones: ['t', 'r', 'ay'], stressed: true }],
  trying: [
    { lyric: 'try', phones: ['t', 'r', 'ay'], stressed: true },
    { lyric: 'ing', phones: ['ih', 'ng'] },
  ],
  turn: [{ lyric: 'turn', phones: ['t', 'er', 'n'], stressed: true }],
  two: [{ lyric: 'two', phones: ['t', 'uw'] }],
  very: [
    { lyric: 've', phones: ['v', 'eh'], stressed: true },
    { lyric: 'ry', phones: ['r', 'iy'] },
  ],
  wall: [{ lyric: 'wall', phones: ['w', 'ao', 'l'], stressed: true }],
  warm: [{ lyric: 'warm', phones: ['w', 'ao', 'r', 'm'], stressed: true }],
  watch: [{ lyric: 'watch', phones: ['w', 'aa', 'ch'], stressed: true }],
  wear: [{ lyric: 'wear', phones: ['w', 'eh', 'r'], stressed: true }],
  well: [{ lyric: 'well', phones: ['w', 'eh', 'l'] }],
  went: [{ lyric: 'went', phones: ['w', 'eh', 'n', 't'] }],
  "what's": [{ lyric: "what's", phones: ['w', 'ah', 't', 's'] }],
  which: [{ lyric: 'which', phones: ['w', 'ih', 'ch'] }],
  while: [{ lyric: 'while', phones: ['w', 'ay', 'l'] }],
  whole: [{ lyric: 'whole', phones: ['hh', 'ow', 'l'], stressed: true }],
  whose: [{ lyric: 'whose', phones: ['hh', 'uw', 'z'] }],
  winter: [
    { lyric: 'win', phones: ['w', 'ih', 'n'], stressed: true },
    { lyric: 'ter', phones: ['t', 'er'] },
  ],
  woman: [
    { lyric: 'wo', phones: ['w', 'uh'], stressed: true },
    { lyric: 'man', phones: ['m', 'ax', 'n'] },
  ],
  women: [
    { lyric: 'wo', phones: ['w', 'ih'], stressed: true },
    { lyric: 'men', phones: ['m', 'ax', 'n'] },
  ],
  wonder: [
    { lyric: 'won', phones: ['w', 'ah', 'n'], stressed: true },
    { lyric: 'der', phones: ['d', 'er'] },
  ],
  word: [{ lyric: 'word', phones: ['w', 'er', 'd'], stressed: true }],
  work: [{ lyric: 'work', phones: ['w', 'er', 'k'], stressed: true }],
  worth: [{ lyric: 'worth', phones: ['w', 'er', 'th'], stressed: true }],
  write: [{ lyric: 'write', phones: ['r', 'ay', 't'], stressed: true }],
  wrong: [{ lyric: 'wrong', phones: ['r', 'ao', 'ng'], stressed: true }],
  year: [{ lyric: 'year', phones: ['y', 'ih', 'r'], stressed: true }],
  years: [{ lyric: 'years', phones: ['y', 'ih', 'r', 'z'], stressed: true }],
  yes: [{ lyric: 'yes', phones: ['y', 'eh', 's'] }],
  yet: [{ lyric: 'yet', phones: ['y', 'eh', 't'] }],
  young: [{ lyric: 'young', phones: ['y', 'ah', 'ng'], stressed: true }],
};

function ruleBasedGraphemeToArpabet(sylText: string, isFinalSyl: boolean): string[] {
  const s = sylText.toLowerCase().replace(/[^a-z]/g, '');
  if (!s) return ['ax'];

  const phones: string[] = [];
  let i = 0;

  while (i < s.length) {
    const rem = s.slice(i);

    // 4+ char orthographic patterns
    if (rem.startsWith('tion')) {
      phones.push('sh', 'ax', 'n');
      i += 4;
      continue;
    }
    if (rem.startsWith('sion')) {
      phones.push('zh', 'ax', 'n');
      i += 4;
      continue;
    }
    if (rem.startsWith('eigh')) {
      phones.push('ey');
      i += 4;
      continue;
    }
    if (rem.startsWith('ough')) {
      phones.push('ao');
      i += 4;
      continue;
    }

    // 3 char patterns
    if (rem.startsWith('igh')) {
      phones.push('ay');
      i += 3;
      continue;
    }
    if (rem.startsWith('tch')) {
      phones.push('ch');
      i += 3;
      continue;
    }
    if (rem.startsWith('dge')) {
      phones.push('jh');
      i += 3;
      continue;
    }
    if (isFinalSyl && rem === 'ing') {
      phones.push('ih', 'ng');
      i += 3;
      continue;
    }

    // 3 char rhotic & suffix patterns (checked before silent-e VCe so -are/-ore become rhotics)
    if (rem.startsWith('air') || rem.startsWith('are')) {
      phones.push('eh', 'r');
      i += 3;
      continue;
    }
    if (rem.startsWith('ear') || rem.startsWith('eer') || rem.startsWith('ier')) {
      phones.push('ih', 'r');
      i += 3;
      continue;
    }
    if (rem.startsWith('oor')) {
      phones.push('uh', 'r');
      i += 3;
      continue;
    }
    if (rem.startsWith('ore')) {
      phones.push('ao', 'r');
      i += 3;
      continue;
    }

    // Magic silent trailing e pattern (VCe)
    if (
      isFinalSyl &&
      i + 2 === s.length - 1 &&
      'aeiou'.includes(rem[0]) &&
      !'aeiouwyx'.includes(rem[1]) &&
      rem[2] === 'e'
    ) {
      const longMap: Record<string, string> = {
        a: 'ey',
        e: 'iy',
        i: 'ay',
        o: 'ow',
        u: 'uw',
      };
      phones.push(longMap[rem[0]] || 'ax');
      const cons = ruleConsonantToPhones(rem[1], 'e');
      phones.push(...cons);
      break;
    }
    if (rem.startsWith('all')) {
      phones.push('ao', 'l');
      i += 3;
      continue;
    }
    if (rem.startsWith('alk')) {
      phones.push('ao', 'k');
      i += 3;
      continue;
    }
    if (isFinalSyl && rem === 'ous') {
      phones.push('ax', 's');
      i += 3;
      continue;
    }
    if (isFinalSyl && rem === 'ful') {
      phones.push('f', 'uh', 'l');
      i += 3;
      continue;
    }
    if (isFinalSyl && rem === 'less') {
      phones.push('l', 'ax', 's');
      i += 4;
      continue;
    }
    if (isFinalSyl && rem === 'ness') {
      phones.push('n', 'ax', 's');
      i += 4;
      continue;
    }
    if (isFinalSyl && rem === 'ment') {
      phones.push('m', 'ax', 'n', 't');
      i += 4;
      continue;
    }

    // 2-char vowel digraphs & r-controlled vowels
    if (rem.startsWith('ee') || rem.startsWith('ea') || rem.startsWith('ie')) {
      phones.push('iy');
      i += 2;
      continue;
    }
    if (rem.startsWith('oa')) {
      phones.push('ow');
      i += 2;
      continue;
    }
    if (rem.startsWith('oo')) {
      const nextAfterOo = rem[2];
      phones.push(nextAfterOo === 'k' || nextAfterOo === 'd' ? 'uh' : 'uw');
      i += 2;
      continue;
    }
    if (rem.startsWith('ew')) {
      phones.push('uw');
      i += 2;
      continue;
    }
    if (rem.startsWith('ou')) {
      phones.push('aw');
      i += 2;
      continue;
    }
    if (rem.startsWith('ow')) {
      phones.push(i + 2 === s.length ? 'ow' : 'aw');
      i += 2;
      continue;
    }
    if (rem.startsWith('ai') || rem.startsWith('ay') || rem.startsWith('ey')) {
      phones.push('ey');
      i += 2;
      continue;
    }
    if (rem.startsWith('oi') || rem.startsWith('oy')) {
      phones.push('oy');
      i += 2;
      continue;
    }
    if (rem.startsWith('au') || rem.startsWith('aw')) {
      phones.push('ao');
      i += 2;
      continue;
    }
    if (rem.startsWith('ar')) {
      phones.push('aa', 'r');
      i += 2;
      continue;
    }
    if (rem.startsWith('or')) {
      phones.push('ao', 'r');
      i += 2;
      continue;
    }
    if (rem.startsWith('er') || rem.startsWith('ir') || rem.startsWith('ur')) {
      phones.push('er');
      i += 2;
      continue;
    }

    // 2-char consonant digraphs
    if (rem.startsWith('sh')) {
      phones.push('sh');
      i += 2;
      continue;
    }
    if (rem.startsWith('ch')) {
      phones.push('ch');
      i += 2;
      continue;
    }
    if (rem.startsWith('th')) {
      const voicedStarts =
        i === 0 &&
        (s.startsWith('the') ||
          s.startsWith('tha') ||
          s.startsWith('thi') ||
          s.startsWith('tho'));
      phones.push(voicedStarts ? 'dh' : 'th');
      i += 2;
      continue;
    }
    if (rem.startsWith('ph')) {
      phones.push('f');
      i += 2;
      continue;
    }
    if (rem.startsWith('wh')) {
      phones.push('w');
      i += 2;
      continue;
    }
    if (rem.startsWith('qu')) {
      phones.push('k', 'w');
      i += 2;
      continue;
    }
    if (rem.startsWith('ng')) {
      phones.push('ng');
      i += 2;
      continue;
    }
    if (rem.startsWith('ck')) {
      phones.push('k');
      i += 2;
      continue;
    }
    if (i === 0 && (rem.startsWith('kn') || rem.startsWith('gn'))) {
      phones.push('n');
      i += 2;
      continue;
    }
    if (i === 0 && rem.startsWith('wr')) {
      phones.push('r');
      i += 2;
      continue;
    }

    const ch = s[i];
    // Final -le syllable (e.g. 'tle', 'ple', 'ble')
    if (isFinalSyl && rem === 'le' && phones.length > 0) {
      phones.push('ax', 'l');
      break;
    }
    // Final -ly syllable
    if (isFinalSyl && rem === 'ly') {
      phones.push('l', 'iy');
      break;
    }
    // Silent trailing 'e'
    if (isFinalSyl && ch === 'e' && i === s.length - 1 && phones.some((p) => ARPABET_VOWELS.has(p))) {
      i++;
      continue;
    }

    // Skip doubled identical consonants ('ll', 'ss', 'tt', etc.)
    if (i + 1 < s.length && s[i + 1] === ch && !'aeiou'.includes(ch)) {
      i++;
      continue;
    }

    if (ch === 'a') {
      phones.push('ae');
    } else if (ch === 'e') {
      phones.push('eh');
    } else if (ch === 'i') {
      phones.push('ih');
    } else if (ch === 'o') {
      phones.push('aa');
    } else if (ch === 'u') {
      phones.push('ah');
    } else if (ch === 'y') {
      phones.push(i === 0 ? 'y' : 'iy');
    } else {
      phones.push(...ruleConsonantToPhones(ch, s[i + 1]));
    }
    i++;
  }

  if (!phones.some((p) => ARPABET_VOWELS.has(p))) {
    phones.push('ax');
  }
  return phones;
}

function ruleConsonantToPhones(ch: string, nextChar?: string): string[] {
  if (ch === 'c') return nextChar && 'eiy'.includes(nextChar) ? ['s'] : ['k'];
  if (ch === 'g') return nextChar && 'eiy'.includes(nextChar) ? ['jh'] : ['g'];
  if (ch === 'j') return ['jh'];
  if (ch === 'h') return ['hh'];
  if (ch === 'q') return ['k'];
  if (ch === 'x') return ['k', 's'];
  if ('bdfklmnprstvwz'.includes(ch)) return [ch];
  return [];
}

function splitEnglishOrthographicSyllables(cleanWord: string): string[] {
  if (cleanWord.length <= 3) return [cleanWord];
  const lower = cleanWord.toLowerCase();
  const vowels = 'aeiouy';
  const isVowel = (ch: string) => vowels.includes(ch);

  const nuclei: Array<{ start: number; end: number }> = [];
  let i = 0;
  while (i < lower.length) {
    if (isVowel(lower[i])) {
      const start = i;
      while (i + 1 < lower.length && isVowel(lower[i + 1])) {
        i++;
      }
      nuclei.push({ start, end: i });
    }
    i++;
  }

  if (
    nuclei.length > 1 &&
    lower.endsWith('e') &&
    !lower.endsWith('le') &&
    nuclei[nuclei.length - 1].start === lower.length - 1
  ) {
    nuclei.pop();
  }

  if (nuclei.length <= 1) return [cleanWord];

  const cuts: number[] = [0];
  for (let n = 0; n < nuclei.length - 1; n++) {
    const gapStart = nuclei[n].end + 1;
    const gapEnd = nuclei[n + 1].start;
    const count = gapEnd - gapStart;
    if (count <= 0) {
      cuts.push(gapEnd);
    } else if (count === 1) {
      cuts.push(gapStart);
    } else {
      const cluster = lower.slice(gapStart, gapEnd);
      const keepTogether = [
        'th', 'sh', 'ch', 'ph', 'wh', 'tr', 'dr', 'br', 'cr', 'fr', 'gr',
        'pr', 'st', 'sp', 'sk', 'sl', 'sm', 'sn', 'sw',
      ];
      cuts.push(
        keepTogether.some((k) => cluster.startsWith(k)) ? gapStart : gapStart + 1
      );
    }
  }
  cuts.push(cleanWord.length);

  const out: string[] = [];
  for (let c = 0; c < cuts.length - 1; c++) {
    const part = cleanWord.slice(cuts[c], cuts[c + 1]);
    if (part) out.push(part);
  }
  return out.length > 0 ? out : [cleanWord];
}

function getEnglishWordArpabetSyllables(rawWord: string): ArpabetSyllable[] {
  const clean = rawWord.replace(/^[^a-zA-Z0-9']+|[^a-zA-Z0-9']+$/g, '');
  if (!clean) return [];

  const lower = clean.toLowerCase();
  const lex = ENGLISH_PRON_LEXICON[lower];
  if (lex) {
    return lex.map((s, idx) => ({
      lyric: s.lyric,
      phones: s.phones,
      stressed: s.stressed ?? idx === 0,
    }));
  }

  // Handle plural -s / -ed suffix on known lexicon stems cleanly
  if (lower.endsWith('s') && lower.length > 3 && ENGLISH_PRON_LEXICON[lower.slice(0, -1)]) {
    const base = ENGLISH_PRON_LEXICON[lower.slice(0, -1)];
    const cloned = base.map((s, idx) => ({
      lyric: s.lyric,
      phones: [...s.phones],
      stressed: s.stressed ?? idx === 0,
    }));
    const last = cloned[cloned.length - 1];
    last.lyric += 's';
    const prevPhone = last.phones[last.phones.length - 1];
    const voicedEnd = 'bdgjlmnrvzwy'.includes(prevPhone?.[0] || '') || ARPABET_VOWELS.has(prevPhone);
    last.phones.push(voicedEnd ? 'z' : 's');
    return cloned;
  }

  const parts = splitEnglishOrthographicSyllables(clean);
  return parts.map((part, idx) => ({
    lyric: part,
    phones: ruleBasedGraphemeToArpabet(part, idx === parts.length - 1),
    stressed: idx === 0,
  }));
}

/* ============================================================================
 * 3. Target-Specific Conversion Helpers (X-SAMPA, Japanese Mora, UTAU VCV)
 * ========================================================================== */
function arpabetPhonesToYamahaEnXSampa(
  phones: string[],
  spec: PhoneticTargetSpec
): string {
  // 1. Collapse vowel + rhotic 'r' into authentic Yamaha VOCALOID4 / Piapro EN
  //    centering diphthongs (e@, I@, O@, U@, Q@, @r) whenever 'r' is not prevocalic
  const collapsed: string[] = [];
  for (let i = 0; i < phones.length; i++) {
    const p = phones[i];
    const next = phones[i + 1];
    const next2 = phones[i + 2];
    const rIsPrevocalic = Boolean(next2 && ARPABET_VOWELS.has(next2));

    if (next === 'r' && !rIsPrevocalic && ARPABET_VOWELS.has(p)) {
      if (p === 'eh' || p === 'ae') {
        collapsed.push('e@');
        i++;
        continue;
      }
      if (p === 'ih' || p === 'iy') {
        collapsed.push('I@');
        i++;
        continue;
      }
      if (p === 'ao') {
        collapsed.push('O@');
        i++;
        continue;
      }
      if (p === 'uh' || p === 'uw') {
        collapsed.push('U@');
        i++;
        continue;
      }
      if (p === 'aa') {
        collapsed.push('Q@');
        i++;
        continue;
      }
      if (p === 'ah' || p === 'ax' || p === 'er') {
        collapsed.push('@r');
        i++;
        continue;
      }
    }

    const mapped = ARPABET_TO_YAMAHA_EN_XSAMPA[p] || '@';
    collapsed.push(mapped);
  }

  // 2. For concatenative diphone English engines (Piapro V4 EN, Vocaloid 4 EN),
  //    simplify triple-consonant codas (e.g. s-t-s -> s t) so diphone joins never choke
  let finalTokens = collapsed;
  if (
    spec.voicebank.id === 'piapro-miku-en' ||
    spec.engine === 'vocaloid-4'
  ) {
    let lastVowelIdx = -1;
    for (let i = 0; i < finalTokens.length; i++) {
      if (YAMAHA_EN_VOWEL_XSAMPA.has(finalTokens[i])) {
        lastVowelIdx = i;
      }
    }
    if (lastVowelIdx !== -1) {
      const coda = finalTokens.slice(lastVowelIdx + 1);
      if (coda.length >= 3) {
        finalTokens = [
          ...finalTokens.slice(0, lastVowelIdx + 1),
          coda[0],
          coda[coda.length - 1],
        ];
      }
    }
  }

  // 3. Strict Yamaha EN X-SAMPA validation (never emit unknown tokens like 'ax')
  const validated = finalTokens.map((t) =>
    YAMAHA_EN_VALID_XSAMPA.has(t) ? t : '@'
  );
  if (!validated.some((t) => YAMAHA_EN_VOWEL_XSAMPA.has(t))) {
    validated.push('@');
  }
  return validated.join(' ');
}

const ARPABET_VOWEL_TO_JP: Record<string, { kana: string; v: string }> = {
  aa: { kana: 'あ', v: 'a' },
  ae: { kana: 'あ', v: 'a' },
  ah: { kana: 'あ', v: 'a' },
  ax: { kana: 'あ', v: 'a' },
  ao: { kana: 'お', v: 'o' },
  aw: { kana: 'あう', v: 'a' },
  ay: { kana: 'あい', v: 'a' },
  eh: { kana: 'え', v: 'e' },
  er: { kana: 'あ', v: 'a' },
  ey: { kana: 'えい', v: 'e' },
  ih: { kana: 'い', v: 'i' },
  iy: { kana: 'い', v: 'i' },
  ow: { kana: 'おう', v: 'o' },
  oy: { kana: 'おい', v: 'o' },
  uh: { kana: 'う', v: 'u' },
  uw: { kana: 'う', v: 'u' },
};

const JP_CV_GRID: Record<string, Record<string, string>> = {
  k: { a: 'か', i: 'き', u: 'く', e: 'け', o: 'こ' },
  g: { a: 'が', i: 'ぎ', u: 'ぐ', e: 'げ', o: 'ご' },
  s: { a: 'さ', i: 'し', u: 'す', e: 'せ', o: 'そ' },
  z: { a: 'ざ', i: 'じ', u: 'ず', e: 'ぜ', o: 'ぞ' },
  t: { a: 'た', i: 'ち', u: 'つ', e: 'て', o: 'と' },
  d: { a: 'だ', i: 'じ', u: 'ず', e: 'で', o: 'ど' },
  n: { a: 'な', i: 'に', u: 'ぬ', e: 'ね', o: 'の' },
  h: { a: 'は', i: 'ひ', u: 'ふ', e: 'へ', o: 'ほ' },
  b: { a: 'ば', i: 'び', u: 'ぶ', e: 'べ', o: 'ぼ' },
  p: { a: 'ぱ', i: 'ぴ', u: 'ぷ', e: 'ぺ', o: 'ぽ' },
  m: { a: 'ま', i: 'み', u: 'む', e: 'め', o: 'も' },
  r: { a: 'ら', i: 'り', u: 'る', e: 'れ', o: 'ろ' },
  w: { a: 'わ', i: 'い', u: 'う', e: 'え', o: 'を' },
  y: { a: 'や', i: 'い', u: 'ゆ', e: 'え', o: 'よ' },
  sh: { a: 'しゃ', i: 'し', u: 'しゅ', e: 'しぇ', o: 'しょ' },
  ch: { a: 'ちゃ', i: 'ち', u: 'ちゅ', e: 'ちぇ', o: 'ちょ' },
  jh: { a: 'じゃ', i: 'じ', u: 'じゅ', e: 'じぇ', o: 'じょ' },
  f: { a: 'ふ', i: 'ひ', u: 'ふ', e: 'へ', o: 'ほ' },
  v: { a: 'ば', i: 'び', u: 'ぶ', e: 'べ', o: 'ぼ' },
  th: { a: 'さ', i: 'し', u: 'す', e: 'せ', o: 'そ' },
  dh: { a: 'ざ', i: 'じ', u: 'ず', e: 'ぜ', o: 'ぞ' },
  hh: { a: 'は', i: 'ひ', u: 'ふ', e: 'へ', o: 'ほ' },
};

function consonantFallbackMora(cons: string): string {
  if (cons === 'n' || cons === 'ng') return 'ん';
  if (cons === 't') return 'と';
  if (cons === 'd') return 'ど';
  if (cons === 'ch') return 'ち';
  if (cons === 'jh') return 'じ';
  if (cons === 'sh') return 'しゅ';
  if (cons === 's' || cons === 'th') return 'す';
  if (cons === 'z' || cons === 'dh') return 'ず';
  if (cons === 'm') return 'む';
  if (cons === 'b') return 'ぶ';
  if (cons === 'p') return 'ぷ';
  if (cons === 'k') return 'く';
  if (cons === 'g') return 'ぐ';
  if (cons === 'f') return 'ふ';
  if (cons === 'v') return 'ぶ';
  if (cons === 'l' || cons === 'r') return 'る';
  return 'う';
}

function arpabetPhonesToJapaneseKanaMoras(phones: string[]): string[] {
  const moras: string[] = [];
  let i = 0;

  while (i < phones.length) {
    const p = phones[i];
    if (ARPABET_VOWELS.has(p)) {
      const mapped = ARPABET_VOWEL_TO_JP[p] || { kana: 'あ', v: 'a' };
      for (const ch of mapped.kana) {
        moras.push(ch);
      }
      i++;
      continue;
    }

    const next = phones[i + 1];
    if (next && ARPABET_VOWELS.has(next)) {
      const vowelInfo = ARPABET_VOWEL_TO_JP[next] || { kana: 'あ', v: 'a' };
      const consKey = p === 'l' ? 'r' : p;
      const cvRow = JP_CV_GRID[consKey];
      const baseMora = cvRow
        ? cvRow[vowelInfo.v] || 'あ'
        : VOWEL_KANA_BY_SOUND[vowelInfo.v] || 'あ';

      // Collapse non-standard 'しぇ' / 'ちぇ' / 'じぇ' to universal UTAU/V4X safe moras if needed
      if (baseMora === 'しぇ') moras.push('し', 'え');
      else if (baseMora === 'ちぇ') moras.push('ち', 'え');
      else if (baseMora === 'じぇ') moras.push('じ', 'え');
      else moras.push(baseMora);

      // Append off-glide vowel if diphthong (ay -> a + い, ow -> o + う, aw -> a + う, ey -> e + い, oy -> o + い)
      if (vowelInfo.kana.length > 1) {
        moras.push(vowelInfo.kana[1]);
      }
      i += 2;
      continue;
    }

    // Consonant cluster or coda
    if (p === 't' && next === 's') {
      moras.push('つ');
      i += 2;
      continue;
    }
    if (p === 'd' && next === 'z') {
      moras.push('ず');
      i += 2;
      continue;
    }
    if (p === 'ng' && next === 'k') {
      moras.push('ん', 'く');
      i += 2;
      continue;
    }
    moras.push(consonantFallbackMora(p));
    i++;
  }

  return moras.length > 0 ? moras : ['あ'];
}

function estimateConsonantOffset(phonemeOrSyl: string): number {
  const clean = phonemeOrSyl.toLowerCase().replace(/[^a-z]/g, '');
  if (!clean) return -18;
  const first = clean[0];
  if ('ptkbdg'.includes(first)) return -34;
  if ('scfzvh'.includes(first)) return -28;
  if ('mnlrwyj'.includes(first)) return -20;
  return -12;
}

function formatJapaneseMoraForSpec(
  kana: string,
  spec: PhoneticTargetSpec,
  prevTailVowel: string | null
): { lyric: string; phoneme: string; tailVowel: string | null } {
  const romaji = KANA_TO_ROMAJI[kana] || 'a';
  const tailChar = romaji.slice(-1).toLowerCase();
  const tailVowel =
    kana === 'ん'
      ? 'n'
      : 'aiueo'.includes(tailChar)
      ? tailChar
      : prevTailVowel || 'a';

  if (spec.alphabet === 'yamaha-xsampa') {
    return {
      lyric: kana,
      phoneme: KANA_TO_YAMAHA_JP_XSAMPA[kana] || 'a',
      tailVowel,
    };
  }

  if (spec.alphabet === 'utau-vcv') {
    const prefix = prevTailVowel || '-';
    const vcvAlias = `${prefix} ${kana}`;
    return {
      lyric: vcvAlias,
      phoneme: romaji === 'N' ? 'n' : romaji,
      tailVowel,
    };
  }

  if (spec.alphabet === 'utau-cv' || spec.alphabet === 'utau-diffsinger' || spec.alphabet === 'utau-arpasing') {
    return {
      lyric: kana,
      phoneme: romaji === 'N' ? 'n' : romaji,
      tailVowel,
    };
  }

  // Synthesizer V Japanese Romaji (space-separated tokens like "s a", "sh i", "ts u")
  return {
    lyric: kana,
    phoneme: kanaRomajiToSynthVPhonemes(romaji),
    tailVowel,
  };
}

function isJapaneseToken(word: string, mode: LanguageMode): boolean {
  if (mode === 'jp') return true;
  if (mode === 'en') return false;
  if (/[\u3040-\u30ff\u4e00-\u9faf]/.test(word)) return true;
  const lower = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!lower) return false;
  const romajiLike =
    /^((tsu|shi|chi|sha|shu|sho|cha|chu|cho|[kgsztdnhbpmyrwj]?[aiueo]|n)+)$/.test(
      lower
    ) && !/^(a|i|me|we|he|she|be|no|go|so|to|do|in|on|at|or|it|is)$/.test(lower);
  return mode === 'mixed' ? romajiLike : false;
}

/* ============================================================================
 * 4. Public Engine-Aware Tokenizer & Block Re-Adapter
 * ========================================================================== */
export interface VoicebankLineTokens {
  lineIndex: number;
  tokens: AdaptedPhoneticToken[];
}

export function tokenizeLyricsForTarget(
  rawLyrics: string,
  languageMode: LanguageMode,
  spec: PhoneticTargetSpec
): VoicebankLineTokens[] {
  const lines = rawLyrics
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const result: VoicebankLineTokens[] = [];

  lines.forEach((line, lineIndex) => {
    const words = line.split(/\s+/).filter(Boolean);
    const lineTokens: AdaptedPhoneticToken[] = [];
    let prevJpTailVowel: string | null = null;

    words.forEach((word, wordIdx) => {
      const cleanWord = word.replace(/[.,!?;:"()[\]]+/g, '').trim();
      if (!cleanWord) return;

      const sourceIsJp = isJapaneseToken(cleanWord, languageMode);

      if (sourceIsJp) {
        const moras = splitJapaneseWordIntoKanaMoras(cleanWord);
        if (spec.prefersEnglishOnly) {
          // English-only bank singing Japanese/Romaji text
          prevJpTailVowel = null;
          moras.forEach((kana, mIdx) => {
            const rom = KANA_TO_ROMAJI[kana] || 'a';
            const enSyls = getEnglishWordArpabetSyllables(rom === 'N' ? 'n' : rom);
            const first = enSyls[0] || { lyric: rom, phones: ['ax'], stressed: false };
            const phoneme =
              spec.alphabet === 'yamaha-xsampa'
                ? arpabetPhonesToYamahaEnXSampa(first.phones, spec)
                : first.phones.join(' ');
            lineTokens.push({
              lyric: rom === 'N' ? 'n' : rom,
              phoneme,
              language: 'en',
              sourceWord: cleanWord,
              onsetOffsetMs: estimateConsonantOffset(rom),
              isStressed: wordIdx === 0 && mIdx === 0,
            });
          });
        } else {
          moras.forEach((kana, mIdx) => {
            const formatted = formatJapaneseMoraForSpec(kana, spec, prevJpTailVowel);
            prevJpTailVowel = formatted.tailVowel;
            lineTokens.push({
              lyric: formatted.lyric,
              phoneme: formatted.phoneme,
              language: 'jp',
              sourceWord: cleanWord,
              onsetOffsetMs: estimateConsonantOffset(KANA_TO_ROMAJI[kana] || kana),
              isStressed: wordIdx === 0 && mIdx === 0,
            });
          });
        }
      } else {
        // Source word is English
        const enSyls = getEnglishWordArpabetSyllables(cleanWord);

        if (spec.prefersJapaneseOnly) {
          // Convert 100% of English words into pronounceable Japanese Hiragana moras!
          const allPhones = enSyls.flatMap((s) => s.phones);
          const moras = arpabetPhonesToJapaneseKanaMoras(allPhones);
          moras.forEach((kana, mIdx) => {
            const formatted = formatJapaneseMoraForSpec(kana, spec, prevJpTailVowel);
            prevJpTailVowel = formatted.tailVowel;
            lineTokens.push({
              lyric: formatted.lyric,
              phoneme: formatted.phoneme,
              language: 'jp',
              sourceWord: cleanWord,
              onsetOffsetMs: estimateConsonantOffset(KANA_TO_ROMAJI[kana] || kana),
              isStressed: mIdx === 0 && (wordIdx === 0 || enSyls[0]?.stressed === true),
            });
          });
        } else {
          prevJpTailVowel = null;
          enSyls.forEach((syl) => {
            const phoneme =
              spec.alphabet === 'yamaha-xsampa'
                ? arpabetPhonesToYamahaEnXSampa(syl.phones, spec)
                : syl.phones.join(' ');
            lineTokens.push({
              lyric: syl.lyric,
              phoneme,
              language: 'en',
              sourceWord: cleanWord,
              onsetOffsetMs: estimateConsonantOffset(syl.phones[0] || syl.lyric),
              isStressed: syl.stressed,
            });
          });
        }
      }
    });

    if (lineTokens.length > 0) {
      result.push({ lineIndex, tokens: lineTokens });
    }
  });

  return result;
}

/**
 * Adapts an existing VocalNote list in-place (preserving user beat timing and MIDI pitches)
 * so every block uses the exact phonetic alphabet, kana/VCV conversion, and duration bounds
 * of the targeted synthesizer & voicebank.
 */
export function adaptNotesForTargetSpec(
  notes: VocalNote[],
  spec: PhoneticTargetSpec
): VocalNote[] {
  const out: VocalNote[] = [];
  let prevJpTailVowel: string | null = null;
  let splitSeq = 0;

  for (const note of notes) {
    if (note.isBreath) {
      prevJpTailVowel = null;
      out.push({
        ...note,
        lyric: 'br',
        phoneme: 'br',
      });
      continue;
    }

    const rawLyric = note.lyric.trim();
    const cleanedWord = rawLyric.replace(/^[a-z-]\s+(?=[\u3040-\u30ff])/i, '');
    const looksJp =
      /[\u3040-\u30ff\u4e00-\u9faf]/.test(cleanedWord) ||
      note.language === 'jp';

    const clampedDur = spec.maxNoteBeats
      ? Math.min(spec.maxNoteBeats, Math.max(spec.minNoteBeats, note.durationBeats))
      : Math.max(spec.minNoteBeats, note.durationBeats);

    if (spec.prefersJapaneseOnly) {
      const moras = looksJp
        ? splitJapaneseWordIntoKanaMoras(cleanedWord)
        : arpabetPhonesToJapaneseKanaMoras(
            getEnglishWordArpabetSyllables(cleanedWord).flatMap((s) => s.phones)
          );
      const safeMoras = moras.length > 0 ? moras : ['あ'];

      if (safeMoras.length === 1) {
        const formatted = formatJapaneseMoraForSpec(
          safeMoras[0],
          spec,
          prevJpTailVowel
        );
        prevJpTailVowel = formatted.tailVowel;
        out.push({
          ...note,
          lyric: formatted.lyric,
          phoneme: formatted.phoneme,
          language: 'jp',
          durationBeats: Number(clampedDur.toFixed(3)),
        });
      } else {
        const subDur = Math.max(
          0.14,
          Number((clampedDur / safeMoras.length).toFixed(3))
        );
        safeMoras.forEach((kana, idx) => {
          const formatted = formatJapaneseMoraForSpec(
            kana,
            spec,
            prevJpTailVowel
          );
          prevJpTailVowel = formatted.tailVowel;
          out.push({
            ...note,
            id: idx === 0 ? note.id : `${note.id}-m${++splitSeq}`,
            lyric: formatted.lyric,
            phoneme: formatted.phoneme,
            language: 'jp',
            startBeat: Number((note.startBeat + idx * subDur).toFixed(3)),
            durationBeats: subDur,
            vibrato:
              idx === safeMoras.length - 1
                ? note.vibrato
                : { ...note.vibrato, depthCents: 0 },
          });
        });
      }
      continue;
    }

    if (looksJp && !spec.prefersEnglishOnly) {
      const moras = splitJapaneseWordIntoKanaMoras(cleanedWord);
      const primary = moras[0] || 'あ';
      const formatted = formatJapaneseMoraForSpec(primary, spec, prevJpTailVowel);
      prevJpTailVowel = formatted.tailVowel;
      out.push({
        ...note,
        lyric: formatted.lyric,
        phoneme: formatted.phoneme,
        language: 'jp',
        durationBeats: Number(clampedDur.toFixed(3)),
      });
      continue;
    }

    // English or English-only voicebank
    prevJpTailVowel = null;
    const targetWord = looksJp
      ? splitJapaneseWordIntoKanaMoras(cleanedWord)
          .map((k) => KANA_TO_ROMAJI[k] || 'a')
          .join('') || 'a'
      : cleanedWord;
    const syls = getEnglishWordArpabetSyllables(targetWord);

    if (syls.length <= 1) {
      const chosen = syls[0] || { lyric: targetWord, phones: ['ax'], stressed: false };
      const phoneme =
        spec.alphabet === 'yamaha-xsampa'
          ? arpabetPhonesToYamahaEnXSampa(chosen.phones, spec)
          : chosen.phones.join(' ');

      out.push({
        ...note,
        lyric: looksJp ? chosen.lyric : cleanedWord || chosen.lyric,
        phoneme,
        language: 'en',
        durationBeats: Number(clampedDur.toFixed(3)),
      });
    } else {
      const rawSub = Number((clampedDur / syls.length).toFixed(3));
      const subDur = Math.max(spec.minNoteBeats, rawSub);
      syls.forEach((syl, idx) => {
        const phoneme =
          spec.alphabet === 'yamaha-xsampa'
            ? arpabetPhonesToYamahaEnXSampa(syl.phones, spec)
            : syl.phones.join(' ');
        out.push({
          ...note,
          id: idx === 0 ? note.id : `${note.id}-m${++splitSeq}`,
          lyric: syl.lyric,
          phoneme,
          language: 'en',
          startBeat: Number((note.startBeat + idx * subDur).toFixed(3)),
          durationBeats: subDur,
          vibrato:
            idx === syls.length - 1
              ? note.vibrato
              : { ...note.vibrato, depthCents: 0 },
        });
      });
    }
  }

  return out;
}
