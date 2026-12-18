import { VadSegmenter, resampleLinear, computeRms } from './vad.js';

export function describeMediaError(error, isSecureContext = true) {
  if (!isSecureContext) {
    return {
      code: 'insecure-context',
      title: 'Conexión no segura (HTTP)',
      message: 'El navegador solo permite usar la cámara y el micrófono en sitios HTTPS o en localhost. Abre la app mediante una dirección HTTPS.',
    };
  }
  switch (error?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return {
        code: 'permission-denied',
        title: 'Permisos de cámara o micrófono denegados',
        message: 'Toca el ícono de candado en la barra de direcciones de Chrome, entra a Permisos y permite Cámara y Micrófono. Luego pulsa Reintentar.',
      };
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return {
        code: 'no-device',
        title: 'No se encontró cámara o micrófono',
        message: 'Verifica que el dispositivo tenga una cámara y un micrófono funcionando.',
      };
    case 'NotReadableError':
    case 'TrackStartError':
      return {
        code: 'device-busy',
        title: 'Cámara o micrófono en uso',
        message: 'Cierra otras aplicaciones que estén usando la cámara o el micrófono (como Meet, Zoom o la app de Cámara) y vuelve a intentarlo.',
      };
    default:
      return {
        code: 'unknown',
        title: 'No se pudo iniciar la cámara',
        message: error?.message || 'Ocurrió un error inesperado al acceder a los dispositivos.',
      };
  }
}

export class AudioVideoCapture {
  constructor({
    videoEl,
    onSpeechStart,
    onSegment,
    onDiscarded,
    onSpeechEnd,
    onLevel,
  } = {}) {
    this.videoEl = videoEl;
    this.onSpeechStart = onSpeechStart || (() => {});
    this.onSegment = onSegment || (() => {});
    this.onDiscarded = onDiscarded || (() => {});
    this.onSpeechEnd = onSpeechEnd || (() => {});
    this.onLevel = onLevel || (() => {});

    this.stream = null;
    this.audioContext = null;
    this.workletNode = null;
    this.sourceNode = null;
    this.muteNode = null;
    this.facingMode = 'environment';
    this.vad = new VadSegmenter();
    this.lastChunkAt = 0;
  }

  async start(facingMode = this.facingMode) {
    if (!window.isSecureContext) {
      throw describeMediaError(null, false);
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      throw describeMediaError({ name: 'NotFoundError' });
    }

    await this.stopStreamOnly();
    this.facingMode = facingMode;

    const constraints = {
      video: {
        facingMode: { ideal: facingMode },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    };

    try {
      this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      if (error?.name === 'OverconstrainedError') {
        this.stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      } else {
        throw describeMediaError(error, true);
      }
    }

    if (this.videoEl) {
      this.videoEl.srcObject = this.stream;
      await this.videoEl.play().catch(() => {});
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.audioContext = new AudioCtx();
    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume().catch(() => {});
    }

    const workletUrl = new URL('../worklets/pcm-processor.js', import.meta.url);
    await this.audioContext.audioWorklet.addModule(workletUrl);

    const audioTrack = this.stream.getAudioTracks()[0];
    if (!audioTrack) {
      throw describeMediaError({ name: 'NotFoundError' });
    }

    this.sourceNode = this.audioContext.createMediaStreamSource(new MediaStream([audioTrack]));
    this.workletNode = new AudioWorkletNode(this.audioContext, 'pcm-processor');
    this.muteNode = this.audioContext.createGain();
    this.muteNode.gain.value = 0;

    this.sourceNode.connect(this.workletNode);
    this.workletNode.connect(this.muteNode);
    this.muteNode.connect(this.audioContext.destination);

    this.vad.reset();
    this.lastChunkAt = 0;
    this.workletNode.port.onmessage = (event) => this.handlePcmChunk(event.data);
  }

  handlePcmChunk(chunk) {
    if (!this.audioContext) return;
    const now = performance.now();
    const resampled = resampleLinear(chunk, this.audioContext.sampleRate, 16000);
    const durationMs = (resampled.length / 16000) * 1000;
    let chunkStart = now - durationMs;
    if (this.lastChunkAt > 0 && chunkStart < this.lastChunkAt - 100) {
      chunkStart = this.lastChunkAt;
    }
    this.lastChunkAt = chunkStart + durationMs;

    this.onLevel(computeRms(resampled));
    const events = this.vad.push(resampled, chunkStart);
    this.dispatchEvents(events);
  }

  dispatchEvents(events) {
    for (const event of events) {
      if (event.type === 'start') {
        this.onSpeechStart(event);
      } else if (event.type === 'end') {
        this.onSegment(event);
      } else if (event.type === 'discarded') {
        this.onDiscarded(event);
      }
    }
  }

  beginManual() {
    if (this.speakingManually) return;
    this.speakingManually = true;
    this.dispatchEvents(this.vad.beginManual(performance.now()));
  }

  endManual() {
    if (!this.speakingManually) return;
    this.speakingManually = false;
    const endMs = performance.now();
    const events = this.vad.endManual(endMs);
    this.dispatchEvents(events);
    this.onSpeechEnd(endMs);
  }

  async switchCamera() {
    const next = this.facingMode === 'environment' ? 'user' : 'environment';
    await this.start(next);
    return next;
  }

  async stopStreamOnly() {
    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.muteNode) {
      this.muteNode.disconnect();
      this.muteNode = null;
    }
    if (this.audioContext) {
      await this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
    this.vad.reset();
    this.speakingManually = false;
  }

  async stop() {
    await this.stopStreamOnly();
  }
}
