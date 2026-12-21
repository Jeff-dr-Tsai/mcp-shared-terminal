'use strict';

const { isHighSurrogate, isLowSurrogate } = require('./terminal-state.cjs');
const CURSOR_RE = /^[A-Za-z0-9_-]+$/;

function makeCursor(payload) { return Buffer.from(JSON.stringify({ version: 1, ...payload })).toString('base64url'); }
function parseCursor(cursor) {
  if (typeof cursor !== 'string' || cursor.length > 2048 || !CURSOR_RE.test(cursor)) throw new Error('Invalid cursor');
  try {
    const data = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!data || data.version !== 1 || typeof data.session !== 'string' || typeof data.epoch !== 'string' ||
        !['screen', 'history'].includes(data.view) || !Number.isSafeInteger(data.offset) || data.offset < 0) throw new Error();
    if (data.view === 'screen' && (typeof data.revision !== 'string' || !/^[a-f0-9]{64}$/.test(data.revision) ||
        typeof data.done !== 'boolean')) throw new Error();
    return data;
  } catch { throw new Error('Invalid cursor'); }
}

function sliceCodePoints(text, offset, count) {
  if (offset < text.length && offset > 0 && isHighSurrogate(text.charCodeAt(offset - 1)) && isLowSurrogate(text.charCodeAt(offset))) {
    throw new Error('Cursor splits a Unicode character');
  }
  let end = offset;
  let remaining = count;
  while (end < text.length && remaining > 0) {
    const unit = text.charCodeAt(end);
    // A high surrogate at the end may be completed by the next PTY chunk.
    if (isHighSurrogate(unit) && end + 1 === text.length) break;
    end += isHighSurrogate(unit) && isLowSurrogate(text.charCodeAt(end + 1)) ? 2 : 1;
    remaining--;
  }
  return { text: text.slice(offset, end), end };
}

class TerminalReader {
  constructor({ maxSnapshots = 16, snapshotTtlMs = 120000, clock = Date.now } = {}) {
    this.maxSnapshots = maxSnapshots;
    this.snapshotTtlMs = snapshotTtlMs;
    this.clock = clock;
    this.snapshots = new Map();
  }

  remember(session, snapshot) {
    const key = `${session}:${snapshot.epoch}:${snapshot.screen.revision}`;
    const now = this.clock();
    for (const [entry, value] of this.snapshots) if (now - value.time > this.snapshotTtlMs) this.snapshots.delete(entry);
    this.snapshots.delete(key);
    this.snapshots.set(key, { screen: snapshot.screen, time: now });
    while (this.snapshots.size > this.maxSnapshots) this.snapshots.delete(this.snapshots.keys().next().value);
    return key;
  }

  read({ session, snapshot, view, cursor, maxChars = 12000 }) {
    if (!snapshot || snapshot.version !== 1 || typeof snapshot.epoch !== 'string' ||
        typeof snapshot.screen?.text !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot.screen?.revision || '') ||
        !Number.isSafeInteger(snapshot.history?.start) || snapshot.history.start < 0 || typeof snapshot.history?.text !== 'string') {
      throw new Error('Invalid terminal snapshot');
    }
    if (!['screen', 'history'].includes(view)) throw new Error('Invalid view');
    if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > 65536) throw new Error('Invalid max_chars');
    let previous = cursor ? parseCursor(cursor) : null;
    let gap = false;
    let gapReason = null;
    if (previous && (previous.session !== session || previous.epoch !== snapshot.epoch || previous.view !== view)) {
      gap = true;
      gapReason = 'cursor_session_epoch_or_view_mismatch';
      previous = null;
    }
    const common = { session_id: session, epoch: snapshot.epoch, view,
      content_scope: view === 'screen' ? 'visible_screen' : 'raw_pty_history',
      activity_hint: 'unknown', activity_basis: 'unavailable' };

    if (view === 'history') {
      const start = snapshot.history.start;
      const content = snapshot.history.text;
      let offset = previous?.offset ?? start;
      const end = start + content.length;
      let omitted = 0;
      if (!previous && start > 0 && !gap) { omitted = start; gap = true; gapReason = 'history_evicted'; }
      if (offset < start) { omitted = start - offset; offset = start; gap = true; gapReason = 'history_evicted'; }
      if (offset > end) { offset = start; gap = true; gapReason = 'cursor_out_of_range'; }
      const available = isHighSurrogate(content.charCodeAt(content.length - 1)) ? content.slice(0, -1) : content;
      let page;
      try { page = sliceCodePoints(available, offset - start, maxChars); }
      catch { offset = start; gap = true; gapReason = 'cursor_splits_character'; page = sliceCodePoints(available, 0, maxChars); }
      const nextOffset = start + page.end;
      const hasMore = page.end < available.length;
      return { ...common, changed: page.text.length > 0, gap, gap_reason: gapReason, omitted_utf16_units: omitted,
        truncated: hasMore, has_more: hasMore, from_offset: offset, to_offset: nextOffset,
        history_format: 'raw_pty_stream', text: page.text,
        next_cursor: makeCursor({ session, epoch: snapshot.epoch, view, offset: nextOffset }) };
    }

    this.remember(session, snapshot);
    const current = snapshot.screen;
    if (previous?.done && previous.revision === current.revision && previous.offset === current.text.length) {
      return { ...common, changed: false, gap, gap_reason: gapReason, truncated: false, has_more: false,
        next_cursor: makeCursor({ session, epoch: snapshot.epoch, view, revision: current.revision, offset: current.text.length, done: true }) };
    }

    let screen = current;
    let offset = 0;
    if (previous && !previous.done) {
      const key = `${session}:${snapshot.epoch}:${previous.revision}`;
      const saved = this.snapshots.get(key);
      if (saved && previous.offset <= saved.screen.text.length) { screen = saved.screen; offset = previous.offset; }
      else { gap = true; gapReason = 'screen_snapshot_expired'; }
    }
    let page;
    try { page = sliceCodePoints(screen.text, offset, maxChars); }
    catch { gap = true; gapReason = 'cursor_splits_character'; offset = 0; page = sliceCodePoints(screen.text, 0, maxChars); }
    const hasMore = page.end < screen.text.length;
    return { ...common, changed: true, gap, gap_reason: gapReason, truncated: hasMore, has_more: hasMore,
      screen: { columns: screen.columns, rows: screen.rows, alternate_buffer: screen.alternate_buffer, text: page.text },
      next_cursor: makeCursor({ session, epoch: snapshot.epoch, view, revision: screen.revision, offset: page.end, done: !hasMore }) };
  }
}

module.exports = { TerminalReader };
