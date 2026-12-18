import { appendSubtitle, clampFontSize, cleanTranscription } from './subtitle-text.js';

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
    const cleaned = cleanTranscription(rawText);
    if (!cleaned) return false;
    this.items = appendSubtitle(this.items, cleaned, { maxItems: 40 });
    this.render();
    return true;
  }

  clear() {
    this.items = [];
    this.render();
  }

  render() {
    if (this.emptyEl) this.emptyEl.hidden = this.items.length > 0;

    if (this.historyEl) {
      const previous = this.items.slice(0, -1).slice(-4);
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
      this.currentEl.textContent = latest ? latest.text : '';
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
