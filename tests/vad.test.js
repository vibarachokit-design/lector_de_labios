import test from 'node:test';
import assert from 'node:assert/strict';
import { resampleLinear, computeRms, VadSegmenter } from '../js/vad.js';

function tone(durationMs, amplitude = 0.1, sampleRate = 16000, freq = 220) {
  const count = Math.round((sampleRate * durationMs) / 1000);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  }
  return out;
}

function silence(durationMs, sampleRate = 16000) {
  return new Float32Array(Math.round((sampleRate * durationMs) / 1000));
}

test('resampleLinear convierte 48 kHz a 16 kHz manteniendo la duración', () => {
  const input = tone(100, 0.1, 48000);
  const output = resampleLinear(input, 48000, 16000);
  assert.ok(Math.abs(output.length - 1600) <= 1);
});

test('computeRms calcula la energía de una señal', () => {
  assert.equal(computeRms(new Float32Array([0, 0, 0])), 0);
  assert.equal(computeRms(new Float32Array([0.5, -0.5])), 0.5);
});

test('VadSegmenter detecta inicio y fin de frase incluyendo buffer previo', () => {
  const vad = new VadSegmenter({ silenceHangoverMs: 300, minSpeechMs: 200, minVoicedMs: 100 });
  const events = [];

  events.push(...vad.push(silence(300), 0));
  events.push(...vad.push(tone(400, 0.1), 300));
  events.push(...vad.push(silence(350), 700));

  const start = events.find((e) => e.type === 'start');
  const end = events.find((e) => e.type === 'end');

  assert.ok(start, 'debe emitir start');
  assert.ok(end, 'debe emitir end');
  assert.ok(end.startMs < 400, 'debe incluir el pre-roll previo al habla');
  assert.ok(end.audio.length >= 16000 * 0.6);
  assert.ok(end.voicedMs >= 350);
});

test('VadSegmenter descarta ruidos muy cortos', () => {
  const vad = new VadSegmenter({ silenceHangoverMs: 200, minSpeechMs: 250, minVoicedMs: 150 });
  const events = [];
  events.push(...vad.push(silence(210), 0));
  events.push(...vad.push(tone(60, 0.2), 210));
  events.push(...vad.push(silence(300), 270));

  assert.equal(events.some((e) => e.type === 'end'), false);
  assert.equal(events.some((e) => e.type === 'discarded'), true);
});

test('VadSegmenter emite bloques parciales progresivos en frases largas sin perder continuidad', () => {
  const vad = new VadSegmenter({ chunkMs: 1500, hardChunkMs: 2200, silenceHangoverMs: 300, minVoicedMs: 100 });
  const events = [];
  let cursor = 0;
  const push = (samples) => {
    events.push(...vad.push(samples, cursor));
    cursor += (samples.length / 16000) * 1000;
  };

  push(silence(100));
  for (let i = 0; i < 3; i++) {
    push(tone(1800, 0.1));
    push(silence(60));
  }
  push(silence(400));

  const ends = events.filter((e) => e.type === 'end');
  const partials = ends.filter((e) => e.partial);
  const finals = ends.filter((e) => !e.partial);

  assert.ok(partials.length >= 1, 'debe emitir al menos un bloque parcial mientras habla');
  assert.equal(finals.length, 1, 'debe emitir un bloque final al terminar la frase');
  assert.ok(partials[0].durationMs >= 1800 && partials[0].durationMs <= 2100);
  assert.ok(finals[0].startMs < partials[partials.length - 1].endMs, 'el bloque siguiente conserva superposición de contexto');
  assert.ok(vad.speaking === false);
});

test('VadSegmenter soporta modo manual (mantener presionado)', () => {
  const vad = new VadSegmenter({ silenceHangoverMs: 600, minSpeechMs: 200, minVoicedMs: 100 });
  vad.push(silence(100), 0);
  vad.beginManual(100);
  vad.push(tone(300, 0.1), 100);
  vad.push(silence(500), 400);
  const events = vad.endManual(900);

  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'end');
  assert.ok(events[0].durationMs >= 700);
});
