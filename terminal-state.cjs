'use strict';

const { randomUUID, createHash } = require('node:crypto');
const { Terminal } = require('@xterm/headless');

const DEFAULT_HISTORY_LIMIT = 256 * 1024; // UTF-16 code units, bounded per session.

function isHighSurrogate(code) { return code >= 0xD800 && code <= 0xDBFF; }
function isLowSurrogate(code) { return code >= 0xDC00 && code <= 0xDFFF; }

class TerminalState {
  constructor({ cols, rows, historyLimit = DEFAULT_HISTORY_LIMIT, onUpdate = () => {}, windowsPty } = {}) {
    if (!Number.isInteger(historyLimit) || historyLimit < 2) throw new Error('Invalid history limit');
    this.epoch = randomUUID();
    this.historyLimit = historyLimit;
    this.history = '';
    this.historyStart = 0;
    this.onUpdate = onUpdate;
    this.pending = [];
    this.pendingLength = 0;
    this.busy = false;
    this.waiters = [];
    const options = { cols, rows, scrollback: 2000, allowProposedApi: true };
    if (windowsPty) options.windowsPty = windowsPty;
    this.terminal = new Terminal(options);
  }

  write(data) {
    if (typeof data !== 'string') throw new TypeError('PTY data must be a string');
    this.pending.push({ data });
    this.pendingLength += data.length;
    this.drain();
  }

  resize(cols, rows) {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) return;
    this.pending.push({ cols, rows });
    this.drain();
  }

  drain() {
    if (this.busy) return;
    const item = this.pending.shift();
    if (!item) {
      for (const resolve of this.waiters.splice(0)) resolve();
      return;
    }
    this.busy = true;
    if (Object.hasOwn(item, 'data')) {
      this.terminal.write(item.data, () => {
        this.appendHistory(item.data);
        this.pendingLength -= item.data.length;
        this.onUpdate();
        this.busy = false;
        this.drain();
      });
    } else {
      this.terminal.resize(item.cols, item.rows);
      this.onUpdate();
      this.busy = false;
      this.drain();
    }
  }

  appendHistory(data) {
    this.history += data;
    let trim = this.history.length - this.historyLimit;
    if (trim > 0) {
      // Never retain half of a UTF-16 surrogate pair at the buffer boundary.
      if (isHighSurrogate(this.history.charCodeAt(trim - 1)) && isLowSurrogate(this.history.charCodeAt(trim))) trim++;
      this.history = this.history.slice(trim);
      this.historyStart += trim;
    }
  }

  settled() {
    return (!this.busy && this.pending.length === 0) ? Promise.resolve() : new Promise(resolve => this.waiters.push(resolve));
  }

  // Read the rendered cursor line only when a single screen row can be
  // restored safely. Complex wrapped/alternate screens are left untouched.
  cursorLine() {
    const terminal=this.terminal,buffer=terminal.buffer.active;
    if(this.busy||this.pending.length||buffer.type==='alternate')return null;
    const index=buffer.baseY+buffer.cursorY,line=buffer.getLine(index),next=buffer.getLine(index+1);
    if(!line||line.isWrapped||next?.isWrapped)return null;
    const text=line.translateToString(true),cursor=buffer.cursorX,columns=terminal.cols;
    if(/[\x00-\x1f\x7f-\x9f]/u.test(text)||text.length>4096||!Number.isInteger(cursor)||cursor<0||cursor>=columns)return null;
    return {text,cursor,columns};
  }

  snapshot() {
    const terminal = this.terminal;
    const buffer = terminal.buffer.active;
    const lines = [];
    for (let row = 0; row < terminal.rows; row++) {
      lines.push(buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? '');
    }
    const screen = {
      columns: terminal.cols,
      rows: terminal.rows,
      alternate_buffer: buffer.type === 'alternate',
      text: lines.join('\n'),
    };
    screen.revision = createHash('sha256').update(JSON.stringify(screen)).digest('hex');
    return { version: 1, epoch: this.epoch, screen, history: { start: this.historyStart, text: this.history } };
  }

  dispose() { this.terminal.dispose(); }
}

module.exports = { TerminalState, isHighSurrogate, isLowSurrogate };
