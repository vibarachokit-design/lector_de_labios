import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LANDMARKS,
  computeMouthAperture,
  computeFaceBounds,
  LipActivityTracker,
} from '../js/lip-math.js';

function makeLandmarks(lipGap = 0.01, faceHeight = 0.4) {
  const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  points[LANDMARKS.FOREHEAD] = { x: 0.5, y: 0.2, z: 0 };
  points[LANDMARKS.CHIN] = { x: 0.5, y: 0.2 + faceHeight, z: 0 };
  points[LANDMARKS.UPPER_INNER_LIP] = { x: 0.5, y: 0.45, z: 0 };
  points[LANDMARKS.LOWER_INNER_LIP] = { x: 0.5, y: 0.45 + lipGap, z: 0 };
  return points;
}

test('computeMouthAperture normaliza la apertura por la altura del rostro', () => {
  assert.ok(Math.abs(computeMouthAperture(makeLandmarks(0.02, 0.4)) - 0.05) < 1e-9);
  assert.ok(Math.abs(computeMouthAperture(makeLandmarks(0.04, 0.8)) - 0.05) < 1e-9);
});

test('computeMouthAperture devuelve 0 si faltan puntos o el rostro es inválido', () => {
  assert.equal(computeMouthAperture([]), 0);
  assert.equal(computeMouthAperture(null), 0);
  const degenerate = makeLandmarks(0.02, 0);
  degenerate[LANDMARKS.CHIN] = { ...degenerate[LANDMARKS.FOREHEAD] };
  assert.equal(computeMouthAperture(degenerate), 0);
});

test('computeFaceBounds devuelve un rectángulo normalizado dentro de [0, 1]', () => {
  const bounds = computeFaceBounds(makeLandmarks());
  assert.ok(bounds.x >= 0 && bounds.y >= 0);
  assert.ok(bounds.x + bounds.width <= 1);
  assert.ok(bounds.y + bounds.height <= 1);
});

test('LipActivityTracker detecta articulación de labios durante una frase', () => {
  const tracker = new LipActivityTracker({ openThreshold: 0.03, minRange: 0.015 });
  const sequence = [0.005, 0.01, 0.06, 0.09, 0.02, 0.08, 0.05, 0.005, 0.01];
  sequence.forEach((aperture, i) => tracker.push(1000 + i * 60, aperture));

  assert.equal(tracker.hasFace(1500), true);
  assert.equal(tracker.wasSpeakingBetween(980, 1520), true);
  assert.equal(tracker.wasSpeakingBetween(3000, 4000), false);
});

test('LipActivityTracker rechaza boca quieta o apenas entreabierta con ruido de fondo', () => {
  const tracker = new LipActivityTracker({ openThreshold: 0.03, minRange: 0.015 });
  for (let i = 0; i < 12; i++) {
    tracker.push(1000 + i * 50, 0.036 + (i % 2) * 0.002);
  }
  assert.equal(tracker.wasSpeakingBetween(1000, 1550), false);
});

test('LipActivityTracker rechaza una sola apertura estática sin transiciones', () => {
  const tracker = new LipActivityTracker({ openThreshold: 0.03, minRange: 0.015 });
  for (let i = 0; i < 10; i++) {
    tracker.push(1000 + i * 50, 0.08);
  }
  assert.equal(tracker.wasSpeakingBetween(1000, 1450), false);
});
