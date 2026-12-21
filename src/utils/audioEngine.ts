import type { AutomationLane, TimeSignature, VocalNote } from '../types/studio';
import {
  evaluateNoteCentsAtRatio,
  getTimeSignatureParts,
  midiToFreq,
} from './musicTheory';

export class VocalPreviewEngine {
  private ctx: AudioContext | null = null;
  private isPlaying = false;
  private ecoMode = false;
  private rafId: number | null = null;
  private schedulerId: number | null = null;
  private activeNodes: Set<AudioNode> = new Set();
  private breathNoiseBuffer: AudioBuffer | null = null;
  private playToken = 0;

  public setEcoMode(enabled: boolean): void {
    this.ecoMode = enabled;
  }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private getBreathBuffer(ctx: AudioContext): AudioBuffer {
    if (this.breathNoiseBuffer && this.breathNoiseBuffer.sampleRate === ctx.sampleRate) {
      return this.breathNoiseBuffer;
    }
    // Single reusable 0.6s white-noise buffer prevents allocation spikes per breath note
    const len = Math.floor(ctx.sampleRate * 0.6);
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * 0.5;
    }
    this.breathNoiseBuffer = buffer;
    return buffer;
  }

  private trackNodes(
    primarySource: OscillatorNode | AudioBufferSourceNode,
    nodes: AudioNode[]
  ): void {
    for (const node of nodes) {
      this.activeNodes.add(node);
    }
    primarySource.onended = () => {
      for (const node of nodes) {
        try {
          node.disconnect();
        } catch {
          // Already disconnected
        }
        this.activeNodes.delete(node);
      }
    };
  }

  public auditionSinglePitch(midiPitch: number): void {
    if (!Number.isFinite(midiPitch)) return;
    const clampedPitch = Math.max(24, Math.min(108, midiPitch));
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(midiToFreq(clampedPitch), now);

    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(920, now);
    filter.Q.setValueAtTime(1.8, now);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.16, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.3);
    osc.onended = () => {
      osc.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
  }

  public stop(): void {
    this.playToken++;
    this.isPlaying = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.schedulerId !== null) {
      window.clearInterval(this.schedulerId);
      this.schedulerId = null;
    }

    for (const node of this.activeNodes) {
      try {
        if ('stop' in node && typeof (node as OscillatorNode).stop === 'function') {
          (node as OscillatorNode).stop();
        }
        node.disconnect();
      } catch {
        // Node already stopped
      }
    }
    this.activeNodes.clear();
  }

  public play(params: {
    notes: VocalNote[];
    lanes: AutomationLane[];
    bpm: number;
    timeSignature?: TimeSignature;
    startBeat: number;
    totalBeats: number;
    loop: boolean;
    metronome: boolean;
    onFrameBeat: (beat: number) => void;
    onEnded: () => void;
  }): void {
    this.stop();
    const myToken = ++this.playToken;
    const ctx = this.ensureContext();
    this.isPlaying = true;

    const beginScheduling = () => {
      if (!this.isPlaying || myToken !== this.playToken) return;

    const secPerBeat = 60 / Math.max(40, params.bpm);
    const startOffsetBeat = Math.max(0, params.startBeat);
    const endBeat = Math.max(4, params.totalBeats);
    const { beatsPerBar } = getTimeSignatureParts(params.timeSignature || '4/4');
    const sortedNotes = [...params.notes].sort((a, b) => a.startBeat - b.startBeat);

    const lookaheadSec = this.ecoMode ? 0.14 : 0.2;
    let passAnchorAudioTime = ctx.currentTime + 0.05;
    let passAnchorBeat = startOffsetBeat;
    let nextNoteIdx = sortedNotes.findIndex(
      (n) => n.startBeat + n.durationBeats > startOffsetBeat
    );
    if (nextNoteIdx === -1) nextNoteIdx = sortedNotes.length;
    let nextClickBeat = Math.ceil(startOffsetBeat);

    const scheduleWindow = () => {
      if (!this.isPlaying || myToken !== this.playToken) return;
      const horizonTime = ctx.currentTime + lookaheadSec;

      while (true) {
        // Advance loop boundary cleanly if next scheduled beat crosses endBeat
        const passEndAudioTime =
          passAnchorAudioTime + (endBeat - passAnchorBeat) * secPerBeat;

        // Schedule notes due inside lookahead window
        while (nextNoteIdx < sortedNotes.length) {
          const note = sortedNotes[nextNoteIdx];
          if (note.startBeat >= endBeat) {
            nextNoteIdx = sortedNotes.length;
            break;
          }
          const clippedStart = Math.max(note.startBeat, passAnchorBeat);
          const noteAudioStart =
            passAnchorAudioTime + (clippedStart - passAnchorBeat) * secPerBeat;
          if (noteAudioStart > horizonTime) break;

          const durSec = Math.max(
            0.05,
            (Math.min(note.startBeat + note.durationBeats, endBeat) - clippedStart) *
              secPerBeat
          );
          if (noteAudioStart >= ctx.currentTime - 0.03) {
            if (note.isBreath) {
              this.scheduleBreath(ctx, Math.max(ctx.currentTime, noteAudioStart), durSec, note.velocity);
            } else {
              this.scheduleVocalNote(ctx, note, Math.max(ctx.currentTime, noteAudioStart), durSec);
            }
          }
          nextNoteIdx++;
        }

        // Schedule metronome clicks due inside lookahead window
        if (params.metronome) {
          while (nextClickBeat < endBeat) {
            const clickTime =
              passAnchorAudioTime + (nextClickBeat - passAnchorBeat) * secPerBeat;
            if (clickTime > horizonTime) break;
            if (clickTime >= ctx.currentTime - 0.02) {
              this.scheduleMetronomeClick(
                ctx,
                Math.max(ctx.currentTime, clickTime),
                nextClickBeat % beatsPerBar === 0
              );
            }
            nextClickBeat += 1;
          }
        }

        if (params.loop && horizonTime >= passEndAudioTime) {
          passAnchorAudioTime = passEndAudioTime;
          passAnchorBeat = 0;
          nextNoteIdx = 0;
          nextClickBeat = 0;
          continue;
        }
        break;
      }
    };

    scheduleWindow();
    this.schedulerId = window.setInterval(scheduleWindow, this.ecoMode ? 45 : 32);

    const tick = () => {
      if (!this.isPlaying || myToken !== this.playToken) return;
      const elapsedSec = ctx.currentTime - passAnchorAudioTime;
      const beatInPass = passAnchorBeat + elapsedSec / secPerBeat;

      if (!params.loop && beatInPass >= endBeat) {
        this.stop();
        params.onFrameBeat(0);
        params.onEnded();
        return;
      }

      if (elapsedSec >= 0) {
        const displayBeat = params.loop
          ? ((beatInPass % endBeat) + endBeat) % endBeat
          : Math.min(endBeat, beatInPass);
        params.onFrameBeat(displayBeat);
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
    };

    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(beginScheduling)
        .catch(() => beginScheduling());
    } else {
      beginScheduling();
    }
  }

  private scheduleVocalNote(
    ctx: AudioContext,
    note: VocalNote,
    tStart: number,
    durSec: number
  ): void {
    // Ultra-lightweight 3-node voice in Eco mode vs rich 6-node dual-formant voice in Standard mode
    const steps = this.ecoMode ? 12 : 24;
    const curve1 = new Float32Array(steps);
    for (let i = 0; i < steps; i++) {
      const ratio = i / (steps - 1);
      const cents = evaluateNoteCentsAtRatio(note, ratio);
      curve1[i] = midiToFreq(note.midiPitch, cents);
    }

    const env = ctx.createGain();
    const peakGain = 0.14 * (Math.max(30, note.velocity) / 100);
    const attack = Math.min(0.045, durSec * 0.25);
    const release = Math.min(0.08, durSec * 0.3);

    env.gain.setValueAtTime(0.0001, tStart);
    env.gain.linearRampToValueAtTime(peakGain, tStart + attack);
    env.gain.setValueAtTime(
      peakGain * 0.88,
      Math.max(tStart + attack, tStart + durSec - release)
    );
    env.gain.exponentialRampToValueAtTime(0.0001, tStart + durSec);

    if (this.ecoMode) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueCurveAtTime(curve1, tStart, durSec);

      const formant = ctx.createBiquadFilter();
      formant.type = 'bandpass';
      formant.frequency.setValueAtTime(note.language === 'jp' ? 920 : 840, tStart);
      formant.Q.setValueAtTime(1.6, tStart);

      osc.connect(formant);
      formant.connect(env);
      env.connect(ctx.destination);

      osc.start(tStart);
      osc.stop(tStart + durSec + 0.02);
      this.trackNodes(osc, [osc, formant, env]);
      return;
    }

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc2.type = 'triangle';

    const curve2 = new Float32Array(steps);
    for (let i = 0; i < steps; i++) {
      curve2[i] = curve1[i] * 1.002;
    }
    osc1.frequency.setValueCurveAtTime(curve1, tStart, durSec);
    osc2.frequency.setValueCurveAtTime(curve2, tStart, durSec);

    const f1 = ctx.createBiquadFilter();
    f1.type = 'bandpass';
    f1.frequency.setValueAtTime(note.language === 'jp' ? 780 : 720, tStart);
    f1.Q.setValueAtTime(2.6, tStart);

    const f2 = ctx.createBiquadFilter();
    f2.type = 'bandpass';
    f2.frequency.setValueAtTime(note.language === 'jp' ? 1320 : 1180, tStart);
    f2.Q.setValueAtTime(3.2, tStart);

    const warmth = ctx.createBiquadFilter();
    warmth.type = 'lowpass';
    warmth.frequency.setValueAtTime(3200, tStart);

    osc1.connect(f1);
    osc1.connect(f2);
    osc2.connect(warmth);
    f1.connect(env);
    f2.connect(env);
    warmth.connect(env);
    env.connect(ctx.destination);

    osc1.start(tStart);
    osc2.start(tStart);
    osc1.stop(tStart + durSec + 0.02);
    osc2.stop(tStart + durSec + 0.02);

    this.trackNodes(osc1, [osc1, osc2, f1, f2, warmth, env]);
  }

  private scheduleBreath(
    ctx: AudioContext,
    tStart: number,
    durSec: number,
    velocity: number
  ): void {
    const noise = ctx.createBufferSource();
    noise.buffer = this.getBreathBuffer(ctx);
    noise.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1750, tStart);
    filter.Q.setValueAtTime(1.2, tStart);

    const env = ctx.createGain();
    const amp = 0.06 * (Math.max(30, velocity) / 100);
    env.gain.setValueAtTime(0.0001, tStart);
    env.gain.linearRampToValueAtTime(amp, tStart + durSec * 0.35);
    env.gain.exponentialRampToValueAtTime(0.0001, tStart + durSec);

    noise.connect(filter);
    filter.connect(env);
    env.connect(ctx.destination);

    noise.start(tStart);
    noise.stop(tStart + durSec + 0.01);
    this.trackNodes(noise, [noise, filter, env]);
  }

  private scheduleMetronomeClick(
    ctx: AudioContext,
    tStart: number,
    accent: boolean
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(accent ? 1320 : 880, tStart);

    gain.gain.setValueAtTime(0.0001, tStart);
    gain.gain.linearRampToValueAtTime(accent ? 0.14 : 0.08, tStart + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, tStart + 0.05);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(tStart);
    osc.stop(tStart + 0.06);
    this.trackNodes(osc, [osc, gain]);
  }
}
