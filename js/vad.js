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

export class VadSegmenter {
  constructor({
    sampleRate = 16000,
    frameMs = 30,
    silenceHangoverMs = 600,
    preRollMs = 300,
    minSpeechMs = 250,
    minVoicedMs = 150,
    maxSpeechMs = 15000,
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
    this.minThreshold = minThreshold;
    this.noiseMultiplier = noiseMultiplier;

    this.pending = [];
    this.ring = [];
    this.speechFrames = [];
    this.speaking = false;
    this.manual = false;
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
        this.silenceMs = 0;
        this.voicedMs = this.frameMs;
        this.speechStartMs = this.ring[0].start;
        this.speechFrames = this.ring.map((entry) => entry.frame);
        this.ring = [];
        events.push({ type: 'start', atMs: frameStart });
      }
      return events;
    }

    this.speechFrames.push(frame);
    if (rms >= threshold * 0.75) {
      this.silenceMs = 0;
      this.voicedMs += this.frameMs;
    } else {
      this.silenceMs += this.frameMs;
    }

    const durationMs = frameEnd - this.speechStartMs;
    const shouldEnd = !this.manual && (this.silenceMs >= this.silenceHangoverMs || durationMs >= this.maxSpeechMs);
    if (shouldEnd) {
      const result = this.finishSegment(frameEnd);
      if (result) events.push(result);
    }
    return events;
  }

  beginManual(startMs) {
    if (this.speaking) return [];
    this.speaking = true;
    this.manual = true;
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

    this.speaking = false;
    this.manual = false;
    this.speechFrames = [];
    this.ring = [];
    this.silenceMs = 0;
    this.voicedMs = 0;

    if (durationMs < this.minSpeechMs || voicedMs < this.minVoicedMs) {
      return { type: 'discarded', reason: 'too-short', durationMs, voicedMs };
    }

    const totalLength = frames.reduce((acc, frame) => acc + frame.length, 0);
    const audio = new Float32Array(totalLength);
    let offset = 0;
    for (const frame of frames) {
      audio.set(frame, offset);
      offset += frame.length;
    }

    return { type: 'end', audio, startMs, endMs, durationMs, voicedMs };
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
