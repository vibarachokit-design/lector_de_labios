import { appendSubtitle, clampFontSize, cleanTranscription, joinChunkText } from './subtitle-text.js';

export class SubtitleView {
  constructor({
    historyEl,
    currentEl,
    emptyEl,
    minusBtn,
    plusBtn,
    clearBtn,
    initialFontSize = 28,
    onFontSizeChange,
  }) {
    this.historyEl = historyEl;
    this.currentEl = currentEl;
    this.emptyEl = emptyEl;
    this.minusBtn = minusBtn;
    this.plusBtn = plusBtn;
    this.clearBtn = clearBtn;
    this.onFontSizeChange = onFontSizeChange || (() => {});

    this.items = [];
    this.liveText = '';
    this.fontSize = clampFontSize(initialFontSize);
    this.bindEvents();
    this.applyFontSize();
    this.render();
  }

  bindEvents() {
    this.minusBtn?.addEventListener('click', () => this.setFontSize(this.fontSize - 4));
    this.plusBtn?.addEventListener('click', () => this.setFontSize(this.fontSize + 4));
    this.clearBtn?.addEventListener('click', () => this.clear());
  }

  setFontSize(px) {
    this.fontSize = clampFontSize(px);
    this.applyFontSize();
    this.onFontSizeChange(this.fontSize);
  }

  applyFontSize() {
    const size = `${this.fontSize}px`;
    this.historyEl?.style.setProperty('--subtitle-size', size);
    this.currentEl?.style.setProperty('--subtitle-size', size);
    if (this.minusBtn) this.minusBtn.disabled = this.fontSize <= 20;
    if (this.plusBtn) this.plusBtn.disabled = this.fontSize >= 56;
  }

  add(rawText) {
    return this.addChunk(rawText, true);
  }

  addChunk(rawText, isFinal = true) {
    const cleaned = cleanTranscription(rawText);
    let changed = false;

    if (cleaned) {
      this.liveText = joinChunkText(this.liveText, cleaned);
      changed = true;
    }

    if (isFinal && this.liveText) {
      this.items = appendSubtitle(this.items, this.liveText, { maxItems: 40 });
      this.liveText = '';
      changed = true;
    }

    if (changed) this.render();
    return changed;
  }

  clear() {
    this.items = [];
    this.liveText = '';
    this.render();
  }

  render() {
    const hasLive = this.liveText.length > 0;
    if (this.emptyEl) this.emptyEl.hidden = this.items.length > 0 || hasLive;

    if (this.historyEl) {
      const previous = hasLive ? this.items.slice(-4) : this.items.slice(0, -1).slice(-4);
      this.historyEl.replaceChildren(
        ...previous.map((item) => {
          const p = document.createElement('p');
          p.className = 'subtitle-history-item';
          p.textContent = item.text;
          return p;
        }),
      );
    }

    if (this.currentEl) {
      const latest = this.items[this.items.length - 1];
      this.currentEl.textContent = hasLive ? this.liveText : latest ? latest.text : '';
      this.currentEl.classList.toggle('is-live', hasLive);
    }

    this.scrollToBottom();
  }

  scrollToBottom() {
    requestAnimationFrame(() => {
      const container = this.historyEl?.parentElement;
      if (container) container.scrollTop = container.scrollHeight;
    });
  }
}
