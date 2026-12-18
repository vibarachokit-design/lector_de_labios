export const LANDMARKS = Object.freeze({
  UPPER_INNER_LIP: 13,
  LOWER_INNER_LIP: 14,
  FOREHEAD: 10,
  CHIN: 152,
});

export function distance2D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function computeMouthAperture(landmarks) {
  if (!Array.isArray(landmarks) || landmarks.length <= LANDMARKS.CHIN) return 0;
  const faceHeight = distance2D(landmarks[LANDMARKS.FOREHEAD], landmarks[LANDMARKS.CHIN]);
  if (!Number.isFinite(faceHeight) || faceHeight <= 0) return 0;
  const lipGap = distance2D(landmarks[LANDMARKS.UPPER_INNER_LIP], landmarks[LANDMARKS.LOWER_INNER_LIP]);
  return lipGap / faceHeight;
}

export function computeFaceBounds(landmarks, padding = 0.18) {
  if (!Array.isArray(landmarks) || landmarks.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of landmarks) {
    if (point.x < minX) minX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.x > maxX) maxX = point.x;
    if (point.y > maxY) maxY = point.y;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  const width = (maxX - minX) * (1 + padding * 2);
  const height = (maxY - minY) * (1 + padding * 2);
  return {
    x: Math.max(0, minX - (maxX - minX) * padding),
    y: Math.max(0, minY - (maxY - minY) * padding),
    width: Math.min(1, width),
    height: Math.min(1, height),
  };
}

export class LipActivityTracker {
  constructor({
    openThreshold = 0.03,
    minRange = 0.015,
    windowMs = 15000,
    activeHoldMs = 450,
    paddingMs = 250,
  } = {}) {
    this.openThreshold = openThreshold;
    this.minRange = minRange;
    this.windowMs = windowMs;
    this.activeHoldMs = activeHoldMs;
    this.paddingMs = paddingMs;
    this.samples = [];
    this.lastSeenAt = -Infinity;
    this.lastOpenAt = -Infinity;
  }

  push(timestamp, aperture) {
    if (!Number.isFinite(aperture) || aperture <= 0) return;
    this.lastSeenAt = timestamp;
    if (aperture >= this.openThreshold) this.lastOpenAt = timestamp;
    this.samples.push({ t: timestamp, aperture });
    const cutoff = timestamp - this.windowMs;
    while (this.samples.length > 0 && this.samples[0].t < cutoff) {
      this.samples.shift();
    }
  }

  hasFace(now) {
    return now - this.lastSeenAt <= this.activeHoldMs;
  }

  isActive(now) {
    return now - this.lastOpenAt <= this.activeHoldMs;
  }

  wasSpeakingBetween(startMs, endMs) {
    const from = startMs - this.paddingMs;
    const to = endMs + this.paddingMs;
    const segment = this.samples.filter((s) => s.t >= from && s.t <= to);
    if (segment.length < 2) return false;

    let openCount = 0;
    let transitions = 0;
    let min = Infinity;
    let max = -Infinity;
    let prevOpen = null;

    for (const sample of segment) {
      const open = sample.aperture >= this.openThreshold;
      if (open) openCount += 1;
      if (prevOpen !== null && open !== prevOpen) transitions += 1;
      prevOpen = open;
      if (sample.aperture < min) min = sample.aperture;
      if (sample.aperture > max) max = sample.aperture;
    }

    return openCount >= 2 && (transitions >= 1 || max - min >= this.minRange);
  }

  reset() {
    this.samples = [];
    this.lastSeenAt = -Infinity;
    this.lastOpenAt = -Infinity;
  }
}
