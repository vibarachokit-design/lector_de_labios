const CACHE_NAME = 'subtitulos-shell-v2';

const SHELL_ASSETS = [
  './',
  './index.html',
  './style.css',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './js/app.js',
  './js/asr-client.js',
  './js/asr-worker.js',
  './js/audio-capture.js',
  './js/lip-detector.js',
  './js/lip-math.js',
  './js/subtitle-text.js',
  './js/subtitle-view.js',
  './js/vad.js',
  './worklets/pcm-processor.js',
  './vendor/transformers/transformers.web.min.js',
  './vendor/ort/ort.webgpu.min.mjs',
  './vendor/mediapipe/vision_bundle.mjs',
  './vendor/mediapipe/face_landmarker.task',
  './models/whisper-tiny/config.json',
  './models/whisper-tiny/generation_config.json',
  './models/whisper-tiny/preprocessor_config.json',
  './models/whisper-tiny/tokenizer_config.json',
  './models/whisper-tiny/tokenizer.json',
  './models/whisper-tiny/vocab.json',
  './models/whisper-tiny/merges.txt',
  './models/whisper-tiny/normalizer.json',
  './models/whisper-tiny/added_tokens.json',
  './models/whisper-tiny/special_tokens_map.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME && key.startsWith('subtitulos-')).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok && response.type === 'basic') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      });
    }),
  );
});
