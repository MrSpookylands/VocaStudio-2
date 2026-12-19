import type { MidiGuideNote, MidiGuideTrack, TimeSignature } from '../types/studio';

class ByteReader {
  private view: DataView;
  private offset = 0;

  constructor(buffer: ArrayBuffer) {
    this.view = new DataView(buffer);
  }

  get pos(): number {
    return this.offset;
  }

  set pos(value: number) {
    this.offset = value;
  }

  get remaining(): number {
    return Math.max(0, this.view.byteLength - this.offset);
  }

  readUint8(): number {
    if (this.offset >= this.view.byteLength) return 0;
    return this.view.getUint8(this.offset++);
  }

  readUint16(): number {
    if (this.offset + 2 > this.view.byteLength) {
      this.offset = this.view.byteLength;
      return 0;
    }
    const val = this.view.getUint16(this.offset, false);
    this.offset += 2;
    return val;
  }

  readUint32(): number {
    if (this.offset + 4 > this.view.byteLength) {
      this.offset = this.view.byteLength;
      return 0;
    }
    const val = this.view.getUint32(this.offset, false);
    this.offset += 4;
    return val;
  }

  readString(len: number): string {
    let out = '';
    for (let i = 0; i < len && this.offset < this.view.byteLength; i++) {
      out += String.fromCharCode(this.view.getUint8(this.offset++));
    }
    return out;
  }

  readVarLen(maxOffset?: number): number {
    let value = 0;
    const limit = maxOffset !== undefined ? Math.min(this.view.byteLength, maxOffset) : this.view.byteLength;
    for (let i = 0; i < 4; i++) {
      if (this.offset >= limit) break;
      const byte = this.readUint8();
      value = (value << 7) | (byte & 0x7f);
      if ((byte & 0x80) === 0) break;
    }
    return value;
  }

  skip(bytes: number): void {
    this.offset = Math.min(this.view.byteLength, this.offset + Math.max(0, bytes));
  }
}

export function parseStandardMidiFile(
  buffer: ArrayBuffer,
  fileName: string
): MidiGuideTrack {
  const reader = new ByteReader(buffer);
  const headerId = reader.readString(4);
  if (headerId !== 'MThd') {
    throw new Error('Invalid MIDI file: missing MThd header.');
  }

  const headerLength = reader.readUint32();
  reader.skip(2);
  const trackCount = reader.readUint16();
  const division = reader.readUint16();

  if (headerLength > 6) {
    reader.skip(headerLength - 6);
  }

  if ((division & 0x8000) !== 0) {
    throw new Error('SMPTE timecode MIDI files are not supported. Use PPQ ticks.');
  }
  const ppq = Math.max(24, division || 480);

  let detectedBpm: number | undefined;
  let detectedTimeSig: TimeSignature | undefined;
  const trackCandidates: Array<{ notes: MidiGuideNote[]; isDrumOnly: boolean }> = [];

  for (let t = 0; t < trackCount && reader.remaining >= 8; t++) {
    const chunkId = reader.readString(4);
    const chunkLen = reader.readUint32();
    const trackEnd = Math.min(buffer.byteLength, reader.pos + chunkLen);

    if (chunkId !== 'MTrk') {
      reader.pos = trackEnd;
      continue;
    }

    let tick = 0;
    let runningStatus = 0;
    const activeNotes = new Map<
      string,
      { startTick: number; velocity: number; channel: number; pitch: number }
    >();
    const rawNotes: Array<{
      startTick: number;
      endTick: number;
      pitch: number;
      velocity: number;
      channel: number;
    }> = [];

    while (reader.pos < trackEnd) {
      const delta = reader.readVarLen(trackEnd);
      tick += delta;
      if (reader.pos >= trackEnd) break;

      let statusByte = reader.readUint8();
      if (statusByte < 0x80) {
        // Running status
        reader.pos -= 1;
        statusByte = runningStatus;
      } else if (statusByte < 0xf0) {
        runningStatus = statusByte;
      }

      if (statusByte === 0xff) {
        // Meta event
        const metaType = reader.readUint8();
        const metaLen = reader.readVarLen(trackEnd);
        if (metaType === 0x51 && metaLen === 3 && !detectedBpm) {
          const b0 = reader.readUint8();
          const b1 = reader.readUint8();
          const b2 = reader.readUint8();
          const mpqn = (b0 << 16) | (b1 << 8) | b2;
          if (mpqn > 0) {
            const rawBpm = 60000000 / mpqn;
            const rounded = Math.round(rawBpm * 10) / 10;
            detectedBpm =
              Math.abs(rounded - Math.round(rounded)) < 0.06
                ? Math.round(rounded)
                : rounded;
          }
        } else if (metaType === 0x58 && metaLen >= 2 && !detectedTimeSig) {
          const numer = reader.readUint8();
          const denomPow = reader.readUint8();
          const denom = Math.pow(2, denomPow);
          if (metaLen > 2) reader.skip(metaLen - 2);
          if (numer === 3 && denom === 4) {
            detectedTimeSig = '3/4';
          } else if (numer === 6 && denom === 8) {
            detectedTimeSig = '6/8';
          } else if (numer === 4 && denom === 4) {
            detectedTimeSig = '4/4';
          }
        } else {
          reader.skip(metaLen);
        }
        if (metaType === 0x2f) {
          reader.pos = trackEnd;
          break;
        }
      } else if (statusByte === 0xf0 || statusByte === 0xf7) {
        const syxLen = reader.readVarLen(trackEnd);
        reader.skip(syxLen);
      } else {
        const eventType = statusByte & 0xf0;
        const channel = statusByte & 0x0f;

        if (eventType === 0xc0 || eventType === 0xd0) {
          reader.skip(1);
        } else {
          const data1 = reader.readUint8();
          const data2 = reader.readUint8();

          if (eventType === 0x90 && data2 > 0) {
            const key = `${channel}:${data1}`;
            const prev = activeNotes.get(key);
            if (prev) {
              rawNotes.push({
                startTick: prev.startTick,
                endTick: Math.max(prev.startTick + 12, tick),
                pitch: prev.pitch,
                velocity: prev.velocity,
                channel: prev.channel,
              });
            }
            activeNotes.set(key, {
              startTick: tick,
              velocity: data2,
              channel,
              pitch: data1,
            });
          } else if (eventType === 0x80 || (eventType === 0x90 && data2 === 0)) {
            const key = `${channel}:${data1}`;
            const active = activeNotes.get(key);
            if (active) {
              activeNotes.delete(key);
              rawNotes.push({
                startTick: active.startTick,
                endTick: Math.max(active.startTick + 12, tick),
                pitch: active.pitch,
                velocity: active.velocity,
                channel: active.channel,
              });
            }
          }
        }
      }
    }

    for (const active of activeNotes.values()) {
      rawNotes.push({
        startTick: active.startTick,
        endTick: Math.max(active.startTick + 12, tick),
        pitch: active.pitch,
        velocity: active.velocity,
        channel: active.channel,
      });
    }
    activeNotes.clear();
    reader.pos = trackEnd;

    if (rawNotes.length > 0) {
      const nonDrum = rawNotes.filter((n) => n.channel !== 9);
      const isDrumOnly = nonDrum.length === 0;
      const source = nonDrum.length > 0 ? nonDrum : rawNotes;

      // Collapse chords into top-line monophonic melody and resolve overlaps cleanly
      const sorted = [...source].sort(
        (a, b) => a.startTick - b.startTick || b.pitch - a.pitch
      );
      const mono: MidiGuideNote[] = [];
      for (const item of sorted) {
        const startBeat = Number((item.startTick / ppq).toFixed(3));
        const durBeat = Number(
          Math.max(0.15, (item.endTick - item.startTick) / ppq).toFixed(3)
        );
        const prev = mono[mono.length - 1];
        if (prev && Math.abs(prev.startBeat - startBeat) < 0.04) {
          // Keep higher pitch in simultaneous chord hits
          if (item.pitch > prev.midiPitch) {
            prev.midiPitch = item.pitch;
            prev.durationBeats = durBeat;
            prev.velocity = item.velocity;
          }
          continue;
        }
        if (prev && prev.startBeat + prev.durationBeats > startBeat) {
          prev.durationBeats = Number(
            Math.max(0.12, startBeat - prev.startBeat).toFixed(3)
          );
        }
        mono.push({
          startBeat,
          durationBeats: durBeat,
          midiPitch: item.pitch,
          velocity: item.velocity,
        });
      }

      trackCandidates.push({ notes: mono, isDrumOnly });
    }
  }

  const melodicTracks = trackCandidates.filter((t) => !t.isDrumOnly);
  const pool = melodicTracks.length > 0 ? melodicTracks : trackCandidates;
  pool.sort((a, b) => b.notes.length - a.notes.length);

  if (pool.length === 0 || pool[0].notes.length === 0) {
    throw new Error('No playable MIDI notes were found inside this file.');
  }

  return {
    fileName,
    bpm: detectedBpm ? Math.min(220, Math.max(50, detectedBpm)) : undefined,
    timeSignature: detectedTimeSig,
    notes: pool[0].notes,
  };
}
