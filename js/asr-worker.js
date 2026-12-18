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
env.backends.onnx.wasm.numThreads = self.crossOriginIsolated
  ? Math.min(4, Math.max(1, (self.navigator?.hardwareConcurrency || 2) - 1))
  : 1;

const SUPPORTED_MODELS = new Set(['whisper-tiny', 'whisper-base']);

let transcriber = null;
let activeDevice = null;
let activeModel = null;
let queue = Promise.resolve();

async function fetchJson(baseUrl, name) {
  const response = await fetch(new URL(name, baseUrl));
  if (!response.ok) throw new Error(`No se pudo cargar ${name} (${response.status})`);
  return response.json();
}

async function createTranscriber(modelId, device) {
  const modelDir = new URL(`../models/${modelId}/`, import.meta.url);
  const progress_callback = (info) => {
    self.postMessage({
      type: 'progress',
      modelId,
      file: info.file || '',
      status: info.status || '',
      progress: typeof info.progress === 'number' ? info.progress : null,
      loaded: info.loaded || 0,
      total: info.total || 0,
    });
  };

  self.postMessage({ type: 'stage', stage: 'config', modelId });
  const [tokenizerJson, tokenizerConfig, preprocessorConfig, modelConfig] = await Promise.all([
    fetchJson(modelDir, 'tokenizer.json'),
    fetchJson(modelDir, 'tokenizer_config.json'),
    fetchJson(modelDir, 'preprocessor_config.json'),
    fetchJson(modelDir, 'config.json'),
  ]);

  const tokenizer = new WhisperTokenizer(tokenizerJson, tokenizerConfig);
  const featureExtractor = new WhisperFeatureExtractor(preprocessorConfig);
  const processor = new WhisperProcessor(preprocessorConfig, {
    tokenizer,
    feature_extractor: featureExtractor,
  });

  self.postMessage({ type: 'stage', stage: 'model', modelId, device });
  const model = await WhisperForConditionalGeneration.from_pretrained(modelId, {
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

async function loadModel(requestedModel) {
  const modelId = SUPPORTED_MODELS.has(requestedModel) ? requestedModel : 'whisper-tiny';
  if (transcriber && activeModel === modelId) {
    self.postMessage({ type: 'ready', device: activeDevice, modelId });
    return;
  }

  transcriber = null;
  activeModel = null;

  const prefersWebGpu = Boolean(self.navigator?.gpu);
  if (prefersWebGpu) {
    try {
      transcriber = await Promise.race([
        createTranscriber(modelId, 'webgpu'),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Tiempo de espera WebGPU agotado')), 12000)),
      ]);
      activeDevice = 'webgpu';
    } catch (error) {
      transcriber = null;
      self.postMessage({ type: 'device-fallback', modelId, from: 'webgpu', to: 'wasm', reason: String(error?.message || error) });
    }
  }

  if (!transcriber) {
    transcriber = await createTranscriber(modelId, 'wasm');
    activeDevice = 'wasm';
  }

  activeModel = modelId;
  self.postMessage({ type: 'ready', device: activeDevice, modelId });
}

async function transcribe(id, audio) {
  if (!transcriber) throw new Error('El modelo aún no está cargado.');
  const startedAt = performance.now();
  const result = await transcriber(audio, {
    language: 'es',
    task: 'transcribe',
    return_timestamps: false,
    chunk_length_s: 10,
    stride_length_s: 1,
  });
  const text = Array.isArray(result) ? result.map((r) => r.text).join(' ') : result?.text || '';
  self.postMessage({
    type: 'result',
    id,
    modelId: activeModel,
    device: activeDevice,
    text,
    elapsedMs: Math.round(performance.now() - startedAt),
  });
}

self.onmessage = (event) => {
  const message = event.data;
  if (message?.type === 'load') {
    queue = queue
      .then(() => loadModel(message.modelId))
      .catch((error) => {
        self.postMessage({ type: 'error', stage: 'load', modelId: message.modelId, message: String(error?.message || error) });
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
