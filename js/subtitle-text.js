const EXACT_HALLUCINATIONS = new Set([
  'gracias por ver el video',
  'gracias por ver este video',
  'gracias por ver',
  '¡gracias por ver!',
  'suscríbete al canal',
  'suscribete al canal',
  'subtítulos por',
  'amen',
  'amén',
  'música',
  '[música]',
  '(música)',
  '[aplausos]',
  '(aplausos)',
  '[ruido]',
  '(ruido)',
]);

export function cleanTranscription(rawText) {
  if (typeof rawText !== 'string') return '';
  const cleaned = rawText.replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0) return '';
  if (/^[.…·\s]+$/.test(cleaned)) return '';
  if (/^[♪\s]+$/.test(cleaned)) return '';
  if (/^(subt[ií]tulos (por|realizados)|transcripci[oó]n de)/i.test(cleaned)) return '';

  const normalized = cleaned.toLowerCase().replace(/[.!¡]+$/g, '').trim();
  if (EXACT_HALLUCINATIONS.has(cleaned.toLowerCase()) || EXACT_HALLUCINATIONS.has(normalized)) return '';
  if (/^\[.*\]$/.test(cleaned) || /^\(.*\)$/.test(cleaned)) return '';
  return cleaned;
}

function normalizeWord(word) {
  return word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

export function joinChunkText(previous, next) {
  const a = (previous || '').trim();
  const b = (next || '').trim();
  if (!a) return b;
  if (!b) return a;

  const wordsA = a.split(' ');
  const wordsB = b.split(' ');
  const maxOverlap = Math.min(4, wordsA.length, wordsB.length);

  for (let size = maxOverlap; size >= 1; size--) {
    const tailA = wordsA.slice(-size).map(normalizeWord).join(' ');
    const headB = wordsB.slice(0, size).map(normalizeWord).join(' ');
    if (tailA && tailA === headB) {
      return [...wordsA, ...wordsB.slice(size)].join(' ');
    }
  }
  return `${a} ${b}`;
}

export function clampFontSize(px, min = 20, max = 56) {
  const value = Number(px);
  if (!Number.isFinite(value)) return 28;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function appendSubtitle(history, text, { maxItems = 50, now = Date.now() } = {}) {
  const cleaned = cleanTranscription(text);
  if (!cleaned) return history;
  const next = [...history, { id: `${now}-${history.length}`, text: cleaned, at: now }];
  return next.length > maxItems ? next.slice(next.length - maxItems) : next;
}
