const MARKERS = { '[Q]': 'meaning', '[A]': 'target', '[Z]': 'translation', '[C]': 'code' };

const PREFIXES = Object.keys(MARKERS);

// One instance per question. Only an incomplete line prefix is held back.
// A missing or unrecognised marker falls back to ordinary text on that line.
class BilingualStream {
  prefix = '';
  kind = null;
  first = false;
  kinds = [];

  push(delta, emit) {
    const lines = delta.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (i) { this.kind = null; this.prefix = ''; }
      let text = lines[i].replace(/\r$/, '');
      if (!this.kind) {
        text = (this.prefix + text).trimStart();
        const marker = text.slice(0, 3);
        if (text.length < 3 && PREFIXES.some(key => key.startsWith(text))) {
          this.prefix = text;
          if (i === lines.length - 1) continue;
        }
        this.kind = MARKERS[marker] || 'plain';
        if (this.kind !== 'plain') text = text.slice(3);
        if ((this.kind === 'meaning' && this.kinds.length) ||
            (this.kind === 'translation' && this.kinds.at(-1) !== 'target')) this.kind = 'plain';
        this.first = true;
      }
      if (this.first && this.kind !== 'code') text = text.trimStart();
      if (!text) continue;
      const lineKind = this.first ? this.kind : undefined;
      if (this.first) {
        if (this.kinds.length) text = '\n' + text;
        this.kinds.push(this.kind);
        this.first = false;
      }
      emit(text, lineKind);
    }
  }
}

module.exports = { BilingualStream };
