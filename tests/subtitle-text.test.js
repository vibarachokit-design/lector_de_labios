import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanTranscription, clampFontSize, appendSubtitle, joinChunkText } from '../js/subtitle-text.js';

test('cleanTranscription normaliza espacios y conserva frases válidas en español', () => {
  assert.equal(cleanTranscription('  Hola,   ¿cómo estás?  '), 'Hola, ¿cómo estás?');
  assert.equal(cleanTranscription('Gracias.'), 'Gracias.');
});

test('cleanTranscription elimina alucinaciones comunes de silencio y ruido', () => {
  assert.equal(cleanTranscription(''), '');
  assert.equal(cleanTranscription('...'), '');
  assert.equal(cleanTranscription('♪ ♪'), '');
  assert.equal(cleanTranscription('Gracias por ver el video.'), '');
  assert.equal(cleanTranscription('Suscríbete al canal'), '');
  assert.equal(cleanTranscription('[Música]'), '');
  assert.equal(cleanTranscription('(Aplausos)'), '');
});

test('joinChunkText une bloques eliminando palabras repetidas en el corte', () => {
  assert.equal(
    joinChunkText('Transmiten mediante la picadura de la', 'de la hembra del mosquito.'),
    'Transmiten mediante la picadura de la hembra del mosquito.',
  );
  assert.equal(
    joinChunkText('Hola, ¿cómo', 'Cómo estás?'),
    'Hola, ¿cómo estás?',
  );
  assert.equal(joinChunkText('', 'Primera parte'), 'Primera parte');
  assert.equal(joinChunkText('Frase completa.', ''), 'Frase completa.');
});

test('clampFontSize limita el tamaño de letra entre 20 y 56 px', () => {
  assert.equal(clampFontSize(10), 20);
  assert.equal(clampFontSize(32), 32);
  assert.equal(clampFontSize(100), 56);
  assert.equal(clampFontSize(NaN), 28);
});

test('appendSubtitle agrega frases limpias y respeta el máximo del historial', () => {
  let history = [];
  history = appendSubtitle(history, 'Primera frase', { maxItems: 2, now: 1 });
  history = appendSubtitle(history, '', { maxItems: 2, now: 2 });
  history = appendSubtitle(history, 'Segunda frase', { maxItems: 2, now: 3 });
  history = appendSubtitle(history, 'Tercera frase', { maxItems: 2, now: 4 });

  assert.equal(history.length, 2);
  assert.equal(history[0].text, 'Segunda frase');
  assert.equal(history[1].text, 'Tercera frase');
});
