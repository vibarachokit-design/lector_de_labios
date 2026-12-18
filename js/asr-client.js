export class AsrClient {
  constructor({ onProgress, onStage, onReady, onResult, onError } = {}) {
    this.onProgress = onProgress || (() => {});
    this.onStage = onStage || (() => {});
    this.onReady = onReady || (() => {});
    this.onResult = onResult || (() => {});
    this.onError = onError || (() => {});
    this.worker = null;
    this.pending = new Map();
    this.requestId = 0;
    this.ready = false;
    this.modelId = null;
    this.device = null;
  }

  init() {
    if (this.worker) return;
    this.worker = new Worker(new URL('./asr-worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = (event) => this.handleMessage(event.data);
    this.worker.onerror = (event) => {
      this.onError({ stage: 'worker', message: event.message || 'Error en el motor de transcripción.' });
    };
  }

  handleMessage(message) {
    switch (message.type) {
      case 'progress':
        if (!this.modelId || message.modelId === this.modelId) this.onProgress(message);
        break;
      case 'stage':
        if (!this.modelId || message.modelId === this.modelId) this.onStage(message.stage, message.device);
        break;
      case 'device-fallback':
        break;
      case 'ready':
        this.ready = true;
        this.modelId = message.modelId;
        this.device = message.device;
        this.onReady(message.device, message.modelId);
        break;
      case 'result': {
        const pending = this.pending.get(message.id);
        this.pending.delete(message.id);
        this.onResult({ ...message, meta: pending?.meta || null });
        break;
      }
      case 'error':
        if (message.id != null) {
          const pending = this.pending.get(message.id);
          this.pending.delete(message.id);
          this.onError({ ...message, meta: pending?.meta || null });
        } else {
          this.onError(message);
        }
        break;
      default:
        break;
    }
  }

  load(modelId = 'whisper-tiny') {
    if (this.worker && this.modelId === modelId && this.ready) {
      this.onReady(this.device, this.modelId);
      return;
    }
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
      this.pending.clear();
    }
    this.ready = false;
    this.modelId = modelId;
    this.init();
    this.worker.postMessage({ type: 'load', modelId });
  }

  transcribe(audio, meta = null) {
    this.init();
    const id = ++this.requestId;
    this.pending.set(id, { meta });
    const buffer = audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength);
    this.worker.postMessage({ type: 'transcribe', id, audio: buffer }, [buffer]);
    return id;
  }

  terminate() {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pending.clear();
    this.ready = false;
    this.modelId = null;
    this.device = null;
  }
}
