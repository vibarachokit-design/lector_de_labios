import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8091;
const DEBUG_PORT = 9333;
const CHROME_PATH = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.task': 'application/octet-stream',
  '.png': 'image/png',
};

function assert(condition, message) {
  if (!condition) throw new Error(`Falló la verificación: ${message}`);
  console.log(`  OK: ${message}`);
}

async function waitFor(fn, timeoutMs = 60000, intervalMs = 300) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Tiempo de espera agotado (${timeoutMs} ms)`);
}

function prepareSpeechWav(tempDir) {
  const cached = path.join(tempDir, 'speech.wav');
  if (fs.existsSync(cached)) return cached;
  const oggUrl = 'https://upload.wikimedia.org/wikipedia/commons/7/7b/Spanish_Spoken_Wikipedia_-_Dengue_-_Transmisi%C3%B3n.ogg';
  const oggPath = path.join(tempDir, 'speech.ogg');
  execFileSync('curl', ['-sL', '--fail', oggUrl, '-o', oggPath]);
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', oggPath, '-t', '14', '-af', 'apad=pad_dur=4', '-ar', '16000', '-ac', '1', cached]);
  return cached;
}

function prepareFaceImage(tempDir) {
  const facePath = path.join(tempDir, 'face.jpg');
  if (!fs.existsSync(facePath)) {
    const url = 'https://upload.wikimedia.org/wikipedia/commons/c/c2/Portrait_of_a_young_woman.jpg';
    execFileSync('curl', ['-sL', '--fail', url, '-o', facePath]);
  }
  return facePath;
}

function startServer(wavPath, facePath) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/__test__/speech.wav') {
      res.writeHead(200, { 'Content-Type': 'audio/wav' });
      fs.createReadStream(wavPath).pipe(res);
      return;
    }
    if (url.pathname === '/__test__/face.jpg') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      fs.createReadStream(facePath).pipe(res);
      return;
    }
    let pathname = decodeURIComponent(url.pathname);
    if (pathname.endsWith('/')) pathname += 'index.html';
    const filePath = path.resolve(ROOT, `.${pathname}`);
    if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    });
    fs.createReadStream(filePath).pipe(res);
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  const events = [];

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method) {
      events.push(msg);
    }
  });

  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  return {
    ready,
    events,
    send(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    close() {
      ws.close();
    },
  };
}

async function main() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subtitulos-e2e-'));
  let server;
  let chrome;
  let cdp;

  try {
    console.log('1. Preparando audio de voz en español...');
    const wavPath = prepareSpeechWav(tempDir);
    const facePath = prepareFaceImage(tempDir);
    server = await startServer(wavPath, facePath);

    console.log('2. Abriendo Chrome con cámara y micrófono simulados...');
    const profileDir = path.join(tempDir, 'chrome-profile');
    chrome = spawn(CHROME_PATH, [
      '--headless=new',
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${wavPath}`,
      '--autoplay-policy=no-user-gesture-required',
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ], { stdio: 'ignore' });

    const target = await waitFor(async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
        const list = await res.json();
        return list.find((t) => t.type === 'page');
      } catch {
        return null;
      }
    }, 20000);

    cdp = connectCdp(target.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');

    console.log('3. Cargando la aplicación...');
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
    await waitFor(async () => {
      const { result } = await cdp.send('Runtime.evaluate', { expression: 'Boolean(window.__subtitleApp)', returnByValue: true });
      return result.value;
    }, 15000);

    const hasCamera = await cdp.send('Runtime.evaluate', {
      expression: 'window.__subtitleApp.capture.start().then(() => true).catch((e) => String(e.code || e.message))',
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    assert(hasCamera.result.value === true, `cámara y micrófono iniciados (${hasCamera.result.value})`);

    await cdp.send('Runtime.evaluate', {
      expression: `document.getElementById('start-screen').hidden = true; window.__subtitleApp.started = true;`,
    });

    console.log('4. Cargando MediaPipe Face Landmarker...');
    const lipReady = await cdp.send('Runtime.evaluate', {
      expression: `window.__subtitleApp.lipDetector.init().then(() => Boolean(window.__subtitleApp.lipDetector.landmarker)).catch((e) => String(e))`,
      awaitPromise: true,
      returnByValue: true,
    });
    assert(lipReady.result.value === true, `MediaPipe Face Landmarker inicializado (${lipReady.result.value})`);

    const faceDetection = await cdp.send('Runtime.evaluate', {
      expression: `(async () => {
        const img = new Image();
        img.src = '/__test__/face.jpg';
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext('2d').drawImage(img, 0, 0);
        const res = window.__subtitleApp.lipDetector.landmarker.detectForVideo(canvas, performance.now());
        const landmarks = res?.faceLandmarks?.[0];
        if (!landmarks) return { detected: false };
        const { computeMouthAperture, computeFaceBounds } = await import('/js/lip-math.js');
        return {
          detected: true,
          points: landmarks.length,
          aperture: computeMouthAperture(landmarks),
          bounds: computeFaceBounds(landmarks),
        };
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    const faceValue = faceDetection.result.value;
    assert(faceValue?.detected && faceValue.points >= 478, `rostro humano detectado con ${faceValue?.points} puntos (apertura labial: ${faceValue?.aperture?.toFixed(4)})`);

    console.log('5. Cargando modelo Whisper local (puede tardar unos segundos)...');
    await cdp.send('Runtime.evaluate', {
      expression: `
        window.__asrLogs = [];
        const prevProgress = window.__subtitleApp.asr.onProgress;
        const prevError = window.__subtitleApp.asr.onError;
        window.__subtitleApp.asr.onProgress = (i) => {
          window.__asrLogs.push({ t: Date.now(), file: i.file, status: i.status, progress: i.progress });
          prevProgress(i);
        };
        window.__subtitleApp.asr.onError = (e) => {
          window.__asrLogs.push({ t: Date.now(), error: e });
          prevError(e);
        };
        window.__subtitleApp.loadSelectedModel();
      `,
    });
    let device;
    try {
      device = await waitFor(async () => {
        if (cdp.events.some((e) => e.method === 'Runtime.exceptionThrown')) {
          const err = cdp.events.find((e) => e.method === 'Runtime.exceptionThrown');
          throw new Error(`Excepción en página: ${JSON.stringify(err.params.exceptionDetails)}`);
        }
        const { result } = await cdp.send('Runtime.evaluate', {
          expression: `window.__subtitleApp.modelReady ? window.__subtitleApp.statusPill.title : false`,
          returnByValue: true,
        });
        return result.value;
      }, 45000);
    } catch (err) {
      const { result } = await cdp.send('Runtime.evaluate', { expression: 'window.__asrLogs.slice(-12)', returnByValue: true });
      console.error('   Registro del worker:', JSON.stringify(result.value, null, 2));
      const targets = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
      console.error('   Targets:', targets.map((t) => `${t.type}: ${t.url}`).join(', '));
      throw err;
    }
    assert(Boolean(device) && device.includes('whisper-base'), `modelo Whisper Base listo por defecto (${device})`);

    console.log('6. Transcribiendo audio real en español a través del VAD y Whisper...');
    const transcription = await cdp.send('Runtime.evaluate', {
      expression: `(async () => {
        const res = await fetch('/__test__/speech.wav');
        const buf = await res.arrayBuffer();
        const ctx = new OfflineAudioContext(1, 16000, 16000);
        const decoded = await ctx.decodeAudioData(buf);
        const samples = decoded.getChannelData(0);
        const events = window.__subtitleApp.capture.vad.push(samples, performance.now());
        const segments = events.filter((e) => e.type === 'end' && !e.empty && e.audio.length > 0);
        if (segments.length === 0) return { error: 'VAD no generó segmentos' };
        const texts = [];
        for (const seg of segments.slice(0, 2)) {
          const text = await new Promise((resolve, reject) => {
            const prevResult = window.__subtitleApp.asr.onResult;
            const prevError = window.__subtitleApp.asr.onError;
            window.__subtitleApp.asr.onResult = (r) => { window.__subtitleApp.asr.onResult = prevResult; resolve(r.text); };
            window.__subtitleApp.asr.onError = (e) => { window.__subtitleApp.asr.onError = prevError; reject(new Error(e.message)); };
            window.__subtitleApp.asr.transcribe(seg.audio);
          });
          texts.push(text);
        }
        return { segments: segments.length, texts };
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    const txValue = transcription.result.value;
    console.log('   Transcripción:', JSON.stringify(txValue?.texts));
    assert(txValue && txValue.texts?.length > 0 && txValue.texts.join(' ').trim().length > 10, 'Whisper transcribió voz en español');

    console.log('7. Verificando captura en vivo desde el micrófono (AudioWorklet → VAD → Whisper → UI)...');
    await cdp.send('Runtime.evaluate', {
      expression: `
        window.__subtitleApp.subtitleView.clear();
        window.__subtitleApp.lipFilterEnabled = false;
        window.__subtitleApp.applyLipFilterUi();
      `,
    });
    const liveText = await waitFor(async () => {
      const { result } = await cdp.send('Runtime.evaluate', {
        expression: `[window.__subtitleApp.subtitleView.items.map((i) => i.text).join(' '), window.__subtitleApp.subtitleView.liveText].filter(Boolean).join(' ')`,
        returnByValue: true,
      });
      return result.value && result.value.trim().length > 5 ? result.value : null;
    }, 45000);
    assert(Boolean(liveText), `subtítulo generado en vivo desde el micrófono con Whisper Base: "${liveText}"`);

    console.log('7b. Cambiando de modelo a Whisper Tiny desde el botón de la interfaz...');
    await cdp.send('Runtime.evaluate', {
      expression: `document.getElementById('btn-model').click()`,
      userGesture: true,
    });
    const switched = await waitFor(async () => {
      const { result } = await cdp.send('Runtime.evaluate', {
        expression: `window.__subtitleApp.modelReady && window.__subtitleApp.asr.modelId === 'whisper-tiny' ? document.getElementById('engine-badge').textContent : false`,
        returnByValue: true,
      });
      return result.value;
    }, 45000);
    assert(switched.includes('Tiny'), `cambio dinámico a Whisper Tiny (${switched})`);

    await cdp.send('Runtime.evaluate', {
      expression: `document.getElementById('btn-model').click()`,
      userGesture: true,
    });
    await waitFor(async () => {
      const { result } = await cdp.send('Runtime.evaluate', {
        expression: `window.__subtitleApp.modelReady && window.__subtitleApp.asr.modelId === 'whisper-base'`,
        returnByValue: true,
      });
      return result.value;
    }, 45000);
    assert(true, 'regreso a Whisper Base para prueba offline');

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 412,
      height: 915,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await new Promise((r) => setTimeout(r, 400));
    const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const screenshotPath = path.join(tempDir, 'app-screenshot-mobile.png');
    fs.writeFileSync(screenshotPath, Buffer.from(screenshot.data, 'base64'));
    console.log(`   Captura móvil guardada en: ${screenshotPath}`);

    const pageErrors = cdp.events.filter((e) =>
      e.method === 'Runtime.exceptionThrown' ||
      (e.method === 'Log.entryAdded' && e.params.entry.level === 'error' && !e.params.entry.url?.includes('favicon')),
    );
    if (pageErrors.length > 0) {
      console.error('   Errores de página:', JSON.stringify(pageErrors.map((e) => e.params), null, 2));
    }
    assert(pageErrors.length === 0, `sin errores de JavaScript en la página (${pageErrors.length})`);

    console.log('8. Verificando funcionamiento offline (Service Worker + caché)...');
    await cdp.send('Runtime.evaluate', {
      expression: `navigator.serviceWorker.ready.then(() => new Promise((r) => setTimeout(r, 1000)))`,
      awaitPromise: true,
    });
    await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await cdp.send('Page.reload');
    const offlineReady = await waitFor(async () => {
      const { result } = await cdp.send('Runtime.evaluate', {
        expression: `Boolean(window.__subtitleApp)`,
        returnByValue: true,
      }).catch(() => ({ result: { value: false } }));
      return result.value;
    }, 15000);
    assert(offlineReady, 'la app carga sin conexión a internet');

    const offlineModel = await cdp.send('Runtime.evaluate', {
      expression: `new Promise((resolve) => {
        const prev = window.__subtitleApp.asr.onReady;
        window.__subtitleApp.asr.onReady = (d) => { window.__subtitleApp.asr.onReady = prev; resolve(d); };
        window.__subtitleApp.asr.load();
      })`,
      awaitPromise: true,
      returnByValue: true,
    });
    assert(Boolean(offlineModel.result.value), `modelo Whisper carga desde caché sin internet (${offlineModel.result.value})`);

    console.log('\nTodas las verificaciones extremo a extremo pasaron correctamente.');
  } finally {
    cdp?.close();
    if (chrome) chrome.kill();
    if (server) server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
