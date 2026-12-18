export function resampleLinear(input, fromRate, toRate = 16000) {
  if (fromRate === toRate) return new Float32Array(input);
  if (input.length === 0) return new Float32Array(0);
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const output = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[idx] ?? 0;
    const b = input[idx + 1] ?? a;
    output[i] = a + (b - a) * frac;
  }
  return output;
}

export function computeRms(samples) {
  if (!samples || samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i] * samples[i];
  }
  return Math.sqrt(sum / samples.length);
}

function concatFrames(frames) {
  const totalLength = frames.reduce((acc, frame) => acc + frame.length, 0);
  const audio = new Float32Array(totalLength);
  let offset = 0;
  for (const frame of frames) {
    audio.set(frame, offset);
    offset += frame.length;
  }
  return audio;
}

export class VadSegmenter {
  constructor({
    sampleRate = 16000,
    frameMs = 30,
    silenceHangoverMs = 450,
    preRollMs = 300,
    minSpeechMs = 250,
    minVoicedMs = 150,
    maxSpeechMs = 15000,
    chunkMs = 5000,
    hardChunkMs = 7000,
    chunkOverlapMs = 240,
    minThreshold = 0.012,
    noiseMultiplier = 2.8,
  } = {}) {
    this.sampleRate = sampleRate;
    this.frameSize = Math.round((sampleRate * frameMs) / 1000);
    this.frameMs = frameMs;
    this.silenceHangoverMs = silenceHangoverMs;
    this.preRollFrames = Math.max(1, Math.ceil(preRollMs / frameMs));
    this.minSpeechMs = minSpeechMs;
    this.minVoicedMs = minVoicedMs;
    this.maxSpeechMs = maxSpeechMs;
    this.chunkMs = chunkMs;
    this.hardChunkMs = hardChunkMs;
    this.chunkOverlapFrames = Math.max(0, Math.round(chunkOverlapMs / frameMs));
    this.minThreshold = minThreshold;
    this.noiseMultiplier = noiseMultiplier;

    this.pending = [];
    this.ring = [];
    this.speechFrames = [];
    this.speaking = false;
    this.manual = false;
    this.hasEmittedPartial = false;
    this.noiseFloor = 0.005;
    this.silenceMs = 0;
    this.voicedMs = 0;
    this.speechStartMs = 0;
    this.currentFrameStartMs = 0;
  }

  getThreshold() {
    return Math.max(this.minThreshold, this.noiseFloor * this.noiseMultiplier);
  }

  push(samples, startMs) {
    if (!samples || samples.length === 0) return [];
    if (this.pending.length === 0) this.currentFrameStartMs = startMs;
    for (let i = 0; i < samples.length; i++) this.pending.push(samples[i]);

    const events = [];
    while (this.pending.length >= this.frameSize) {
      const frame = new Float32Array(this.pending.splice(0, this.frameSize));
      const frameStart = this.currentFrameStartMs;
      const frameEnd = frameStart + this.frameMs;
      this.currentFrameStartMs = frameEnd;
      events.push(...this.processFrame(frame, frameStart, frameEnd));
    }
    return events;
  }

  processFrame(frame, frameStart, frameEnd) {
    const events = [];
    const rms = computeRms(frame);
    const threshold = this.getThreshold();

    if (!this.speaking) {
      this.ring.push({ frame, start: frameStart, end: frameEnd });
      if (this.ring.length > this.preRollFrames) this.ring.shift();

      if (rms < threshold * 1.5) {
        this.noiseFloor = Math.min(0.08, this.noiseFloor * 0.92 + rms * 0.08);
      }

      if (rms >= threshold) {
        this.speaking = true;
        this.manual = false;
        this.hasEmittedPartial = false;
        this.silenceMs = 0;
        this.voicedMs = this.frameMs;
        this.speechStartMs = this.ring[0].start;
        this.speechFrames = this.ring.map((entry) => entry.frame);
        this.ring = [];
        events.push({ type: 'start', atMs: frameStart });
      }
      return events;
    }

    const isVoiced = rms >= threshold * 0.75;
    const durationMs = frameEnd - this.speechStartMs;
    const canSplit = this.chunkMs > 0 && durationMs >= this.chunkMs && this.voicedMs >= this.minVoicedMs;

    if (canSplit && rms < threshold * 1.1 && this.silenceMs < this.silenceHangoverMs) {
      const result = this.emitChunk(frameStart, true);
      if (result) events.push(result);
      this.speechFrames.push(frame);
      this.silenceMs = this.frameMs;
      return events;
    }

    this.speechFrames.push(frame);
    if (isVoiced) {
      this.silenceMs = 0;
      this.voicedMs += this.frameMs;
    } else {
      this.silenceMs += this.frameMs;
    }

    const updatedDurationMs = frameEnd - this.speechStartMs;
    const hitHardChunk = canSplit && updatedDurationMs >= this.hardChunkMs && this.silenceMs < this.silenceHangoverMs;
    if (hitHardChunk) {
      const result = this.emitChunk(frameEnd, true);
      if (result) events.push(result);
      return events;
    }

    const shouldEnd = !this.manual && (this.silenceMs >= this.silenceHangoverMs || updatedDurationMs >= this.maxSpeechMs);
    if (shouldEnd) {
      const result = this.finishSegment(frameEnd);
      if (result) events.push(result);
    }
    return events;
  }

  emitChunk(endMs, partial) {
    const frames = this.speechFrames;
    const startMs = this.speechStartMs;
    const voicedMs = this.voicedMs;
    const durationMs = Math.max(0, endMs - startMs);
    if (frames.length === 0 || durationMs <= 0) return null;

    if (partial) this.hasEmittedPartial = true;
    const overlap = partial ? frames.slice(-this.chunkOverlapFrames) : [];
    const overlapMs = overlap.length * this.frameMs;

    this.speechFrames = overlap;
    this.speechStartMs = endMs - overlapMs;
    this.voicedMs = 0;

    return {
      type: 'end',
      audio: concatFrames(frames),
      startMs,
      endMs,
      durationMs,
      voicedMs,
      partial,
    };
  }

  beginManual(startMs) {
    if (this.speaking) return [];
    this.speaking = true;
    this.manual = true;
    this.hasEmittedPartial = false;
    this.silenceMs = 0;
    this.voicedMs = this.frameMs;
    this.speechStartMs = this.ring.length > 0 ? this.ring[0].start : startMs;
    this.speechFrames = this.ring.map((entry) => entry.frame);
    this.ring = [];
    return [{ type: 'start', atMs: startMs }];
  }

  endManual(endMs) {
    if (!this.speaking) return [];
    const result = this.finishSegment(endMs);
    return result ? [result] : [];
  }

  finishSegment(endMs) {
    const frames = this.speechFrames;
    const startMs = this.speechStartMs;
    const voicedMs = this.voicedMs;
    const durationMs = Math.max(0, endMs - startMs);
    const hadPartial = this.hasEmittedPartial;

    this.speaking = false;
    this.manual = false;
    this.hasEmittedPartial = false;
    this.speechFrames = [];
    this.ring = [];
    this.silenceMs = 0;
    this.voicedMs = 0;

    if (durationMs < this.minSpeechMs || voicedMs < this.minVoicedMs) {
      if (hadPartial) {
        return {
          type: 'end',
          audio: new Float32Array(0),
          startMs,
          endMs,
          durationMs,
          voicedMs,
          partial: false,
          empty: true,
        };
      }
      return { type: 'discarded', reason: 'too-short', durationMs, voicedMs };
    }

    return {
      type: 'end',
      audio: concatFrames(frames),
      startMs,
      endMs,
      durationMs,
      voicedMs,
      partial: false,
    };
  }

  reset() {
    this.pending = [];
    this.ring = [];
    this.speechFrames = [];
    this.speaking = false;
    this.manual = false;
    this.silenceMs = 0;
    this.voicedMs = 0;
  }
}
