import type {
  ArrangementProject,
  AutomationLane,
  AutomationPoint,
  EvecTag,
  SynthEngine,
  TransitionStyle,
  TuningRecommendation,
  VocalNote,
  VocalStyle,
  VoicebankProfile,
} from '../types/studio';
import {
  buildFallbackRecommendation,
  SYNTH_PROFILES,
  type SynthLaneTemplate,
} from '../data/synthProfiles';
import { foldPitchToRange } from '../data/voicebanks';
import {
  bakePitchCurveCentsFromNotes,
  hasNonFlatPitchPoints,
  midiToNoteName,
} from './musicTheory';
import { adaptNotesForTargetSpec, getPhoneticTargetSpec } from './phonetics';

type SemanticRole =
  | 'pitch'
  | 'dynamics'
  | 'tension'
  | 'breath'
  | 'formant'
  | 'mouth'
  | 'velocity'
  | 'growl';

const PARAM_SEMANTIC_MAP: Record<string, SemanticRole> = {
  pitchdeviation: 'pitch',
  pitd: 'pitch',
  pitchbend: 'pitch',
  pit: 'pitch',
  loudness: 'dynamics',
  dyn: 'dynamics',
  dynamics: 'dynamics',
  tension: 'tension',
  tenc: 'tension',
  exciter: 'tension',
  articulation: 'tension',
  cle: 'tension',
  clearness: 'tension',
  breathiness: 'breath',
  brec: 'breath',
  air: 'breath',
  bre: 'breath',
  toneshift: 'formant',
  genc: 'formant',
  formant: 'formant',
  character: 'formant',
  gen: 'formant',
  mouthopening: 'mouth',
  ope: 'mouth',
  direction: 'mouth',
  vel: 'velocity',
  gwl: 'growl',
};

function getSemanticRole(paramKey: string): SemanticRole {
  return PARAM_SEMANTIC_MAP[paramKey.toLowerCase()] || 'dynamics';
}

export function findEquivalentLaneKey(
  prevLaneKey: string,
  nextLanes: AutomationLane[]
): string {
  if (nextLanes.length === 0) return '';
  const direct = nextLanes.find(
    (l) => l.paramKey.toLowerCase() === prevLaneKey.toLowerCase()
  );
  if (direct) return direct.paramKey;

  const targetRole = getSemanticRole(prevLaneKey);
  const roleMatch = nextLanes.find(
    (l) => getSemanticRole(l.paramKey) === targetRole
  );
  return roleMatch ? roleMatch.paramKey : nextLanes[0].paramKey;
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function convertLanePoints(
  srcLane: AutomationLane,
  dstTmpl: SynthLaneTemplate
): AutomationPoint[] {
  const srcUpSpan = Math.max(1e-6, srcLane.max - srcLane.defaultValue);
  const srcDownSpan = Math.max(1e-6, srcLane.defaultValue - srcLane.min);
  const dstUpSpan = dstTmpl.max - dstTmpl.defaultValue;
  const dstDownSpan = dstTmpl.defaultValue - dstTmpl.min;

  const srcKey = srcLane.paramKey.toLowerCase();
  const dstKey = dstTmpl.paramKey.toLowerCase();
  const srcRole = getSemanticRole(srcLane.paramKey);
  const dstRole = getSemanticRole(dstTmpl.paramKey);
  const isSrc14Bit = srcKey === 'pitchbend' || srcKey === 'pit';
  const isDst14Bit = dstKey === 'pitchbend' || dstKey === 'pit';

  return [...srcLane.points]
    .sort((a, b) => a.beat - b.beat)
    .map((pt) => {
      // Pitch lanes convert in exact physical units (cents <-> cents 1:1; cents <-> 14-bit @ PBS=4st=400c)
      if (srcRole === 'pitch' && dstRole === 'pitch') {
        const cents = isSrc14Bit ? (pt.value / 8191) * 400 : pt.value;
        const mappedVal = clamp(
          isDst14Bit ? (cents / 400) * 8191 : cents,
          dstTmpl.min,
          dstTmpl.max
        );
        return {
          beat: Number(Math.max(0, pt.beat).toFixed(3)),
          value: Number(mappedVal.toFixed(1)),
        };
      }

      const delta = pt.value - srcLane.defaultValue;
      let normalized = 0;
      if (delta > 0) {
        normalized = delta / srcUpSpan;
      } else if (delta < 0) {
        normalized = delta / srcDownSpan;
      }
      let mappedVal =
        normalized >= 0
          ? dstTmpl.defaultValue + normalized * dstUpSpan
          : dstTmpl.defaultValue + normalized * dstDownSpan;

      mappedVal = clamp(mappedVal, dstTmpl.min, dstTmpl.max);
      return {
        beat: Number(Math.max(0, pt.beat).toFixed(2)),
        value: Number(mappedVal.toFixed(1)),
      };
    });
}

function synthesizeLaneFromNotes(
  dstTmpl: SynthLaneTemplate,
  notes: VocalNote[],
  voicebank: VoicebankProfile,
  vocalStyle: VocalStyle,
  totalBeats: number
): AutomationPoint[] {
  const role = getSemanticRole(dstTmpl.paramKey);
  const endBeat = Math.max(8, Math.ceil(totalBeats));
  const sung = notes.filter((n) => !n.isBreath);

  if (sung.length === 0) {
    return [
      { beat: 0, value: dstTmpl.defaultValue },
      { beat: endBeat, value: dstTmpl.defaultValue },
    ];
  }

  const pts: AutomationPoint[] = [{ beat: 0, value: dstTmpl.defaultValue }];
  const step = Math.max(1, Math.floor(sung.length / 8));

  for (let i = 0; i < sung.length; i += step) {
    const n = sung[i];
    const ratio = (n.midiPitch - voicebank.minMidi) / Math.max(1, voicebank.maxMidi - voicebank.minMidi);
    let val = dstTmpl.defaultValue;

    if (role === 'growl') {
      const wantsGrowl =
        vocalStyle === 'crisp-rock' || voicebank.id === 'v4-flower';
      val =
        wantsGrowl && ratio > 0.68 && n.durationBeats >= 0.6
          ? Math.round(clamp(22 + ratio * 24, dstTmpl.min, dstTmpl.max))
          : 0;
    } else if (role === 'velocity') {
      const velBias = (n.velocity - 82) * 0.45;
      const styleOffset =
        vocalStyle === 'crisp-rock' || vocalStyle === 'rhythmic-rap'
          ? 8
          : vocalStyle === 'intimate-ballad'
          ? -8
          : 0;
      val = Math.round(
        clamp(dstTmpl.defaultValue + velBias + styleOffset, dstTmpl.min, dstTmpl.max)
      );
    } else {
      const swing = (ratio - 0.5) * (dstTmpl.max - dstTmpl.min) * 0.14;
      val = Math.round(
        clamp(dstTmpl.defaultValue + swing, dstTmpl.min, dstTmpl.max)
      );
    }

    pts.push({
      beat: Number(Math.max(0.1, n.startBeat).toFixed(2)),
      value: val,
    });
  }

  pts.push({ beat: endBeat, value: dstTmpl.defaultValue });
  return pts;
}

function pickCalibratedEvec(
  note: VocalNote,
  voicebank: VoicebankProfile,
  vocalStyle: VocalStyle
): EvecTag {
  if (note.isBreath) return 'Whisper';
  const rangeSpan = Math.max(1, voicebank.maxMidi - voicebank.minMidi);
  const posInRange = (note.midiPitch - voicebank.minMidi) / rangeSpan;

  if (vocalStyle === 'intimate-ballad' || voicebank.id === 'ou-momo' || voicebank.id === 'piapro-luka-v4x') {
    if (note.durationBeats >= 1.25 && posInRange > 0.6) return 'Soft';
    return posInRange < 0.35 ? 'Whisper' : 'Soft';
  }
  if (vocalStyle === 'crisp-rock' || voicebank.id === 'v4-flower' || voicebank.id === 'piapro-rin-v4x') {
    if (note.durationBeats <= 0.35) return 'Crisp Attack';
    return posInRange > 0.52 ? 'Power' : 'Normal';
  }
  if (posInRange > 0.72 && note.velocity >= 86) return 'Power';
  if (note.durationBeats <= 0.32 && note.onsetOffsetMs <= -25) return 'Crisp Attack';
  if (posInRange < 0.28) return 'Soft';
  return 'Normal';
}

function pickTransitionStyle(
  note: VocalNote,
  engine: SynthEngine,
  vocalStyle: VocalStyle
): TransitionStyle {
  if (note.isBreath) return 'crisp';
  if (vocalStyle === 'rhythmic-rap' || engine === 'vocaloid-4') {
    return note.durationBeats <= 0.4 ? 'crisp' : 'scoop';
  }
  if (vocalStyle === 'ethereal-ambient') {
    return note.durationBeats >= 1.0 ? 'glissando' : 'legato';
  }
  if (vocalStyle === 'crisp-rock' && note.velocity >= 90) {
    return 'overshoot';
  }
  return note.transitionStyle || 'legato';
}

export function recalibrateProjectForTarget(
  project: ArrangementProject,
  voicebank: VoicebankProfile,
  options: { skipPhoneticAdapt?: boolean; preserveUserPitch?: boolean } = {}
): {
  notes: VocalNote[];
  lanes: AutomationLane[];
  recommendation: TuningRecommendation;
  foldedCount: number;
} {
  const profile = SYNTH_PROFILES[project.engine];
  const spec = getPhoneticTargetSpec(
    project.engine,
    voicebank,
    project.openUtauMode || 'continuous'
  );
  const adaptedNotes = options.skipPhoneticAdapt
    ? project.notes
    : adaptNotesForTargetSpec(project.notes, spec);

  const totalBeats = adaptedNotes.reduce(
    (acc, n) => Math.max(acc, n.startBeat + n.durationBeats),
    8
  );

  let foldedCount = 0;
  const calibratedNotes: VocalNote[] = adaptedNotes.map((n) => {
    if (n.isBreath) {
      return {
        ...n,
        midiPitch: options.preserveUserPitch
          ? Math.max(40, Math.min(88, Math.round(n.midiPitch)))
          : foldPitchToRange(n.midiPitch, voicebank.minMidi, voicebank.maxMidi),
      };
    }

    const foldedPitch = options.preserveUserPitch
      ? Math.max(40, Math.min(88, Math.round(n.midiPitch)))
      : foldPitchToRange(
          n.midiPitch,
          voicebank.minMidi,
          voicebank.maxMidi
        );
    if (foldedPitch !== n.midiPitch) {
      foldedCount++;
    }

    const vibScale =
      project.engine === 'synthesizer-v' || project.engine === 'vocaloid-7'
        ? 0.85
        : voicebank.id === 'v5-kaori' || voicebank.id === 'piapro-luka-v4x'
        ? 1.15
        : voicebank.id === 'ou-defoko'
        ? 0.75
        : 1.0;

    const isCopiedPitch = Boolean(
      n.expressionHint &&
        (n.expressionHint.includes('Exact Audio Pitch') ||
          n.expressionHint.includes('Motif-Adapted') ||
          n.expressionHint.includes('Song Pitch Copy'))
    );
    const nextVibDepth = isCopiedPitch
      ? Math.round(clamp(n.vibrato.depthCents, 0, 75))
      : Math.round(
          clamp(
            (n.vibrato.depthCents || (n.durationBeats >= 1.0 ? 28 : 0)) * vibScale,
            0,
            75
          )
        );

    const evecTag = pickCalibratedEvec(n, voicebank, project.vocalStyle);
    const transitionStyle = pickTransitionStyle(
      n,
      project.engine,
      project.vocalStyle
    );

    const copiedTag = n.expressionHint?.includes('Motif-Adapted')
      ? ' · Motif-Adapted'
      : n.expressionHint?.includes('Exact Audio Pitch')
      ? ' · Exact Audio Pitch'
      : isCopiedPitch
      ? ' · Song Pitch Copy'
      : '';
    const copiedSuffix = copiedTag
      ? `${copiedTag}${n.expressionHint?.includes('LRC') ? ' · LRC' : ''}`
      : '';

    return {
      ...n,
      midiPitch: foldedPitch,
      evecTag,
      transitionStyle,
      vibrato: {
        ...n.vibrato,
        depthCents: nextVibDepth,
      },
      expressionHint: `${voicebank.exportVoiceName} · ${evecTag} (${transitionStyle})${copiedSuffix}`,
    };
  });

  const calibratedLanes: AutomationLane[] = profile.lanes.map((dstTmpl) => {
    const exact = project.lanes.find(
      (l) => l.paramKey.toLowerCase() === dstTmpl.paramKey.toLowerCase()
    );
    const role = getSemanticRole(dstTmpl.paramKey);
    const semanticSource =
      exact ||
      project.lanes.find((l) => getSemanticRole(l.paramKey) === role);

    let points =
      semanticSource && semanticSource.points.length >= 2
        ? convertLanePoints(semanticSource, dstTmpl)
        : synthesizeLaneFromNotes(
            dstTmpl,
            calibratedNotes,
            voicebank,
            project.vocalStyle,
            totalBeats
          );

    // If a pitch lane is completely flat while notes carry real pitchPoints, bake them in.
    if (
      role === 'pitch' &&
      hasNonFlatPitchPoints(calibratedNotes) &&
      points.every((pt) => Math.abs(pt.value - dstTmpl.defaultValue) < 1)
    ) {
      const isDst14Bit =
        dstTmpl.paramKey.toLowerCase() === 'pitchbend' ||
        dstTmpl.paramKey.toLowerCase() === 'pit';
      points = bakePitchCurveCentsFromNotes(calibratedNotes, 600).map((bp) => ({
        beat: Number(Math.max(0, bp.beat).toFixed(3)),
        value: Number(
          clamp(
            isDst14Bit ? (bp.cents / 400) * 8191 : bp.cents,
            dstTmpl.min,
            dstTmpl.max
          ).toFixed(1)
        ),
      }));
    }

    return {
      id: `${project.engine}-${dstTmpl.paramKey}`,
      paramKey: dstTmpl.paramKey,
      label: dstTmpl.label,
      unit: dstTmpl.unit,
      min: dstTmpl.min,
      max: dstTmpl.max,
      defaultValue: dstTmpl.defaultValue,
      description: dstTmpl.description,
      points,
    };
  });

  const baseRec = buildFallbackRecommendation(
    project.engine,
    project.vocalStyle,
    project.openUtauMode || 'continuous'
  );

  const rangeStr = `${midiToNoteName(voicebank.minMidi)}–${midiToNoteName(
    voicebank.maxMidi
  )}`;
  const tempoWindow = `${voicebank.recommendedBpmMin}–${voicebank.recommendedBpmMax} BPM`;

  const archetypeLabel = voicebank.name.includes(voicebank.developer)
    ? voicebank.name
    : `${voicebank.name} (${voicebank.developer})`;

  const recommendation: TuningRecommendation = {
    engine: project.engine,
    voicebankArchetype: archetypeLabel,
    summary: `${voicebank.promptGuidance} ${baseRec.summary}`,
    globalSettings: [
      {
        parameter: `${voicebank.exportVoiceName} Sweet Spot`,
        code: spec.displayLabel,
        recommendedValue: `${rangeStr} · ${tempoWindow}`,
        range: voicebank.officialModes.slice(0, 3).join(' / '),
        rationale: voicebank.parameterFocus,
      },
      ...baseRec.globalSettings.slice(0, 4),
    ],
    phrasingTips: [
      voicebank.promptGuidance,
      ...baseRec.phrasingTips.slice(0, 2),
    ],
  };

  return {
    notes: calibratedNotes,
    lanes: calibratedLanes,
    recommendation,
    foldedCount,
  };
}
