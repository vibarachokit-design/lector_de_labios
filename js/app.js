import { AudioVideoCapture } from './audio-capture.js';
import { LipDetector } from './lip-detector.js';
import { AsrClient } from './asr-client.js';
import { SubtitleView } from './subtitle-view.js';
import { cleanTranscription } from './subtitle-text.js';

const STORAGE_KEYS = {
  fontSize: 'subtitulos.fontSize',
  mode: 'subtitulos.mode',
  lipFilter: 'subtitulos.lipFilter',
};

const $ = (id) => document.getElementById(id);

class SubtitleApp {
  constructor() {
    this.videoEl = $('camera-video');
    this.overlayCanvas = $('face-overlay');
    this.statusPill = $('status-pill');
    this.startScreen = $('start-screen');
    this.startBtn = $('btn-start');
    this.progressWrap = $('progress-wrap');
    this.progressBar = $('progress-bar');
    this.progressText = $('progress-text');
    this.switchCameraBtn = $('btn-switch-camera');
    this.modeBtn = $('btn-mode');
    this.lipFilterBtn = $('btn-lip-filter');
    this.pttSection = $('ptt-section');
    this.pttBtn = $('btn-ptt');
    this.noFaceHint = $('no-face-hint');
    this.errorDialog = $('error-dialog');
    this.errorTitle = $('error-title');
    this.errorMessage = $('error-message');
    this.errorRetryBtn = $('btn-error-retry');

    this.mode = localStorage.getItem(STORAGE_KEYS.mode) === 'manual' ? 'manual' : 'auto';
    this.lipFilterEnabled = localStorage.getItem(STORAGE_KEYS.lipFilter) !== 'false';
    this.fontSize = Number(localStorage.getItem(STORAGE_KEYS.fontSize)) || 28;

    this.started = false;
    this.modelReady = false;
    this.inFlight = 0;
    this.speechActive = false;
    this.faceSeenDuringSpeech = false;
    this.lastProgressFile = '';
    this.fileProgress = new Map();
    this.wakeLock = null;

    this.subtitleView = new SubtitleView({
      historyEl: $('subtitle-history'),
      currentEl: $('current-subtitle'),
      emptyEl: $('empty-hint'),
      minusBtn: $('btn-font-minus'),
      plusBtn: $('btn-font-plus'),
      clearBtn: $('btn-clear'),
      initialFontSize: this.fontSize,
      onFontSizeChange: (size) => localStorage.setItem(STORAGE_KEYS.fontSize, String(size)),
    });

    this.lipDetector = new LipDetector();
    this.capture = new AudioVideoCapture({
      videoEl: this.videoEl,
      onSpeechStart: () => this.handleSpeechStart(),
      onSegment: (segment) => this.handleSegment(segment),
      onDiscarded: () => {
        if (!this.speechActive) this.updateStatus();
      },
      onLevel: () => {},
    });

    this.asr = new AsrClient({
      onProgress: (info) => this.handleProgress(info),
      onStage: (stage, device) => this.handleStage(stage, device),
      onReady: (device) => this.handleModelReady(device),
      onResult: (result) => this.handleTranscriptionResult(result),
      onError: (error) => this.handleAsrError(error),
    });

    this.bindUi();
    this.applyModeUi();
    this.applyLipFilterUi();
    this.drawOverlayLoop();
  }

  bindUi() {
    this.startBtn.addEventListener('click', () => this.start());
    this.errorRetryBtn.addEventListener('click', () => {
      this.errorDialog.close();
      this.start();
    });
    this.switchCameraBtn.addEventListener('click', async () => {
      try {
        this.switchCameraBtn.disabled = true;
        await this.capture.switchCamera();
      } catch (error) {
        this.showError(error);
      } finally {
        this.switchCameraBtn.disabled = false;
      }
    });

    this.modeBtn.addEventListener('click', () => {
      this.mode = this.mode === 'auto' ? 'manual' : 'auto';
      localStorage.setItem(STORAGE_KEYS.mode, this.mode);
      this.applyModeUi();
    });

    this.lipFilterBtn.addEventListener('click', () => {
      this.lipFilterEnabled = !this.lipFilterEnabled;
      localStorage.setItem(STORAGE_KEYS.lipFilter, String(this.lipFilterEnabled));
      this.applyLipFilterUi();
    });

    const stopPtt = (event) => {
      event.preventDefault();
      this.pttBtn.classList.remove('is-pressed');
      this.capture.endManual();
    };
    this.pttBtn.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this.pttBtn.setPointerCapture(event.pointerId);
      this.pttBtn.classList.add('is-pressed');
      this.capture.beginManual();
    });
    this.pttBtn.addEventListener('pointerup', stopPtt);
    this.pttBtn.addEventListener('pointercancel', stopPtt);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.started) this.requestWakeLock();
    });

    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register(new URL('../sw.js', import.meta.url)).catch(() => {});
      });
    }
  }

  async start() {
    this.startBtn.disabled = true;
    this.progressWrap.hidden = false;
    this.setProgressText('Solicitando permisos de cámara y micrófono…', 2);

    try {
      await this.capture.start();
    } catch (error) {
      this.startBtn.disabled = false;
      this.progressWrap.hidden = true;
      this.showError(error);
      return;
    }

    this.started = true;
    this.startScreen.hidden = true;
    this.requestWakeLock();
    this.updateStatus('Cargando detector de rostro…');

    try {
      await this.lipDetector.init();
      this.lipDetector.start(this.videoEl);
    } catch {
      this.lipFilterEnabled = false;
      this.applyLipFilterUi();
    }

    if (!this.modelReady) {
      this.setProgressText('Descargando modelo de voz español (solo la primera vez)…', 5);
      this.asr.load();
    } else {
      this.updateStatus();
    }
  }

  handleProgress(info) {
    if (info.file) {
      this.fileProgress.set(info.file, info.progress ?? 0);
      this.lastProgressFile = info.file;
    }
    let total = 0;
    for (const value of this.fileProgress.values()) total += value;
    const avg = this.fileProgress.size > 0 ? Math.round(total / this.fileProgress.size) : 0;
    const shortName = this.lastProgressFile.split('/').pop() || 'modelo';
    this.setProgressText(`Preparando modelo offline (${shortName})… ${avg}%`, avg);
  }

  handleStage(stage, device) {
    if (stage === 'config') {
      this.setProgressText('Cargando configuración del modelo…', 3);
    } else if (stage === 'model') {
      this.setProgressText(`Inicializando Whisper (${device === 'webgpu' ? 'WebGPU' : 'WASM'})…`, 5);
    }
  }

  handleModelReady(device) {
    this.modelReady = true;
    this.startBtn.disabled = false;
    this.progressWrap.hidden = true;
    this.updateStatus();
    if (device) this.statusPill.title = `Motor: ${device === 'webgpu' ? 'WebGPU' : 'WASM (CPU)'}`;
  }

  handleSpeechStart() {
    this.speechActive = true;
    this.faceSeenDuringSpeech = this.lipDetector.getState().hasFace;
    this.updateStatus();
  }

  handleSegment(segment) {
    const now = performance.now();
    const faceNow = this.lipDetector.getState(now).hasFace;
    const hadFace = this.faceSeenDuringSpeech || faceNow;
    const lipsMoved = this.lipDetector.wasSpeakingBetween(segment.startMs, segment.endMs);

    this.speechActive = false;

    if (this.lipFilterEnabled && this.lipDetector.landmarker) {
      if (hadFace && !lipsMoved) {
        this.flashStatus('Sonido ignorado (sin movimiento de labios)');
        return;
      }
      if (!hadFace && !lipsMoved) {
        this.flashStatus('Acerca el rostro de quien habla a la cámara');
        return;
      }
    }

    this.inFlight += 1;
    this.updateStatus();
    this.asr.transcribe(segment.audio, {
      startMs: segment.startMs,
      endMs: segment.endMs,
      durationMs: segment.durationMs,
      voicedMs: segment.voicedMs,
    });
  }

  handleTranscriptionResult(result) {
    this.inFlight = Math.max(0, this.inFlight - 1);
    const text = cleanTranscription(result.text);
    const meta = result.meta;

    const likelyHallucination = meta && meta.voicedMs < 220 && text.split(' ').length > 7;
    if (text && !likelyHallucination) {
      const added = this.subtitleView.add(text);
      if (added && 'vibrate' in navigator && navigator.userActivation?.hasBeenActive) {
        try {
          navigator.vibrate(25);
        } catch {}
      }
    }
    this.updateStatus();
  }

  handleAsrError(error) {
    this.inFlight = Math.max(0, this.inFlight - 1);
    if (error.stage === 'load') {
      this.started = false;
      this.startScreen.hidden = false;
      this.startBtn.disabled = false;
      this.showError({
        title: 'No se pudo cargar el modelo de voz',
        message: `Revisa que los archivos del modelo estén disponibles e inténtalo de nuevo. (${error.message})`,
      });
    } else {
      this.flashStatus('No se pudo transcribir esa frase. Intenta de nuevo.');
    }
  }

  applyModeUi() {
    const isManual = this.mode === 'manual';
    this.modeBtn.textContent = isManual ? 'Modo: Botón' : 'Modo: Automático';
    this.modeBtn.setAttribute('aria-pressed', String(isManual));
    this.pttSection.hidden = !isManual;
  }

  applyLipFilterUi() {
    this.lipFilterBtn.textContent = this.lipFilterEnabled ? 'Filtro de labios: Sí' : 'Filtro de labios: No';
    this.lipFilterBtn.setAttribute('aria-pressed', String(this.lipFilterEnabled));
  }

  updateStatus(forcedText) {
    if (forcedText) {
      this.statusPill.textContent = forcedText;
      return;
    }
    if (!this.started) {
      this.statusPill.textContent = 'Listo para iniciar';
    } else if (!this.modelReady) {
      this.statusPill.textContent = 'Cargando modelo…';
    } else if (this.mode === 'manual') {
      this.statusPill.textContent = this.speechActive ? 'Grabando…' : 'Mantén presionado al hablar';
    } else if (this.speechActive) {
      this.statusPill.textContent = 'Escuchando…';
    } else if (this.inFlight > 0) {
      this.statusPill.textContent = 'Procesando…';
    } else {
      this.statusPill.textContent = 'Escuchando…';
    }
  }

  flashStatus(text) {
    this.updateStatus(text);
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => this.updateStatus(), 2200);
  }

  setProgressText(text, percent) {
    this.progressText.textContent = text;
    this.progressBar.style.width = `${Math.min(100, Math.max(0, percent))}%`;
  }

  showError(error) {
    this.errorTitle.textContent = error.title || 'Ocurrió un problema';
    this.errorMessage.textContent = error.message || String(error);
    if (!this.errorDialog.open) this.errorDialog.showModal();
  }

  async requestWakeLock() {
    try {
      if ('wakeLock' in navigator) {
        this.wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch {
      this.wakeLock = null;
    }
  }

  drawOverlayLoop() {
    const canvas = this.overlayCanvas;
    const video = this.videoEl;
    const ctx = canvas.getContext('2d');

    const render = () => {
      const width = video.clientWidth;
      const height = video.clientHeight;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      ctx.clearRect(0, 0, width, height);

      const now = performance.now();
      const state = this.lipDetector.getState(now);
      const showNoFace = this.started && this.modelReady && this.lipFilterEnabled && !state.hasFace;
      this.noFaceHint.hidden = !showNoFace;

      if (state.bounds && width > 0 && height > 0) {
        const videoRatio = video.videoWidth / video.videoHeight || 1;
        const boxRatio = width / height;
        let renderW = width;
        let renderH = height;
        let offsetX = 0;
        let offsetY = 0;
        if (videoRatio > boxRatio) {
          renderH = width / videoRatio;
          offsetY = (height - renderH) / 2;
        } else {
          renderW = height * videoRatio;
          offsetX = (width - renderW) / 2;
        }

        const isFront = this.capture.facingMode === 'user';
        const b = state.bounds;
        const normX = isFront ? 1 - (b.x + b.width) : b.x;
        const x = offsetX + normX * renderW;
        const y = offsetY + b.y * renderH;
        const w = b.width * renderW;
        const h = b.height * renderH;

        ctx.strokeStyle = state.isSpeaking ? '#ffd60a' : 'rgba(255, 255, 255, 0.55)';
        ctx.lineWidth = state.isSpeaking ? 4 : 2;
        ctx.shadowColor = state.isSpeaking ? 'rgba(255, 214, 10, 0.6)' : 'transparent';
        ctx.shadowBlur = state.isSpeaking ? 12 : 0;
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, 16);
        ctx.stroke();
        ctx.shadowBlur = 0;
      }

      requestAnimationFrame(render);
    };
    requestAnimationFrame(render);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__subtitleApp = new SubtitleApp();
});
