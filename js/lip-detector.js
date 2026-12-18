import { FilesetResolver, FaceLandmarker } from '../vendor/mediapipe/vision_bundle.mjs';
import { LipActivityTracker, computeMouthAperture, computeFaceBounds } from './lip-math.js';

export class LipDetector {
  constructor({ intervalMs = 66 } = {}) {
    this.intervalMs = intervalMs;
    this.landmarker = null;
    this.videoEl = null;
    this.timer = null;
    this.running = false;
    this.bounds = null;
    this.tracker = new LipActivityTracker();
  }

  async init() {
    if (this.landmarker) return;
    const wasmPath = new URL('../vendor/mediapipe/wasm', import.meta.url).href;
    const modelPath = new URL('../vendor/mediapipe/face_landmarker.task', import.meta.url).href;
    const fileset = await FilesetResolver.forVisionTasks(wasmPath);

    try {
      this.landmarker = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: modelPath, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numFaces: 1,
        minFaceDetectionConfidence: 0.5,
        minFacePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
    } catch {
      this.landmarker = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: modelPath, delegate: 'CPU' },
        runningMode: 'VIDEO',
        numFaces: 1,
        minFaceDetectionConfidence: 0.5,
        minFacePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
    }
  }

  start(videoEl) {
    this.videoEl = videoEl;
    this.running = true;
    this.scheduleNext();
  }

  scheduleNext() {
    if (!this.running) return;
    this.timer = setTimeout(() => this.tick(), this.intervalMs);
  }

  tick() {
    if (!this.running) return;
    const video = this.videoEl;
    if (video && video.readyState >= 2 && video.videoWidth > 0 && this.landmarker) {
      const now = performance.now();
      try {
        const result = this.landmarker.detectForVideo(video, now);
        const landmarks = result?.faceLandmarks?.[0];
        if (landmarks) {
          const aperture = computeMouthAperture(landmarks);
          this.tracker.push(now, aperture);
          this.bounds = computeFaceBounds(landmarks);
        } else {
          this.bounds = null;
        }
      } catch {
        this.bounds = null;
      }
    }
    this.scheduleNext();
  }

  getState(now = performance.now()) {
    const hasFace = this.tracker.hasFace(now);
    return {
      hasFace,
      isSpeaking: hasFace && this.tracker.isActive(now),
      bounds: hasFace ? this.bounds : null,
    };
  }

  wasSpeakingBetween(startMs, endMs) {
    return this.tracker.wasSpeakingBetween(startMs, endMs);
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.bounds = null;
    this.tracker.reset();
  }
}
