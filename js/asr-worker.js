import {
  env,
  WhisperTokenizer,
  WhisperFeatureExtractor,
  WhisperProcessor,
  WhisperForConditionalGeneration,
  AutomaticSpeechRecognitionPipeline,
} from '../vendor/transformers/transformers.web.min.js';

env.allowLocalModels = true;
env.allowRemoteModels = false;
env.localModelPath = new URL('../models/', import.meta.url).href;
env.useBrowserCache = true;
env.useWasmCache = true;
env.backends.onnx.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
env.backends.onnx.wasm.numThreads = 1;

const MODEL_ID = 'whisper-tiny';
const MODEL_DIR = new URL(`../models/${MODEL_ID}/`, import.meta.url);

let transcriber = null;
let activeDevice = null;
let queue = Promise.resolve();

async function fetchJson(name) {
  const response = await fetch(new URL(name, MODEL_DIR));
  if (!response.ok) throw new Error(`No se pudo cargar ${name} (${response.status})`);
  return response.json();
}

async function createTranscriber(device) {
  const progress_callback = (info) => {
    self.postMessage({
      type: 'progress',
      file: info.file || '',
      status: info.status || '',
      progress: typeof info.progress === 'number' ? info.progress : null,
      loaded: info.loaded || 0,
      total: info.total || 0,
    });
  };

  self.postMessage({ type: 'stage', stage: 'config' });
  const [tokenizerJson, tokenizerConfig, preprocessorConfig, modelConfig] = await Promise.all([
    fetchJson('tokenizer.json'),
    fetchJson('tokenizer_config.json'),
    fetchJson('preprocessor_config.json'),
    fetchJson('config.json'),
  ]);

  const tokenizer = new WhisperTokenizer(tokenizerJson, tokenizerConfig);
  const featureExtractor = new WhisperFeatureExtractor(preprocessorConfig);
  const processor = new WhisperProcessor(preprocessorConfig, {
    tokenizer,
    feature_extractor: featureExtractor,
  });

  self.postMessage({ type: 'stage', stage: 'model', device });
  const model = await WhisperForConditionalGeneration.from_pretrained(MODEL_ID, {
    config: modelConfig,
    device,
    dtype: 'q8',
    progress_callback,
  });

  return new AutomaticSpeechRecognitionPipeline({
    task: 'automatic-speech-recognition',
    model,
    processor,
    tokenizer,
  });
}

async function loadModel() {
  if (transcriber) {
    self.postMessage({ type: 'ready', device: activeDevice });
    return;
  }

  const prefersWebGpu = Boolean(self.navigator?.gpu);
  if (prefersWebGpu) {
    try {
      transcriber = await Promise.race([
        createTranscriber('webgpu'),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Tiempo de espera WebGPU agotado')), 12000)),
      ]);
      activeDevice = 'webgpu';
    } catch (error) {
      transcriber = null;
      self.postMessage({ type: 'device-fallback', from: 'webgpu', to: 'wasm', reason: String(error?.message || error) });
    }
  }

  if (!transcriber) {
    transcriber = await createTranscriber('wasm');
    activeDevice = 'wasm';
  }

  self.postMessage({ type: 'ready', device: activeDevice });
}

async function transcribe(id, audio) {
  if (!transcriber) throw new Error('El modelo aún no está cargado.');
  const startedAt = performance.now();
  const result = await transcriber(audio, {
    language: 'es',
    task: 'transcribe',
    return_timestamps: false,
  });
  const text = Array.isArray(result) ? result.map((r) => r.text).join(' ') : result?.text || '';
  self.postMessage({
    type: 'result',
    id,
    text,
    elapsedMs: Math.round(performance.now() - startedAt),
  });
}

self.onmessage = (event) => {
  const message = event.data;
  if (message?.type === 'load') {
    loadModel().catch((error) => {
      self.postMessage({ type: 'error', stage: 'load', message: String(error?.message || error) });
    });
  } else if (message?.type === 'transcribe') {
    const audio = new Float32Array(message.audio);
    queue = queue
      .then(() => transcribe(message.id, audio))
      .catch((error) => {
        self.postMessage({ type: 'error', stage: 'transcribe', id: message.id, message: String(error?.message || error) });
      });
  }
};
