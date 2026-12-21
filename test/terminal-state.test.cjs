'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { TerminalState } = require('../terminal-state.cjs');
const { TerminalReader } = require('../terminal-read.cjs');

async function write(state, ...chunks) {
  for (const chunk of chunks) state.write(chunk);
  await state.settled();
  return state.snapshot();
}

test('overwrites, cursor movements, clears, and repeated real lines have terminal semantics', async () => {
  const state = new TerminalState({cols: 40, rows: 8});
  try {
    let snap = await write(state, '10%\r20%\r100%');
    assert.equal(snap.screen.text.split('\n')[0], '100%');
    snap = await write(state, '\r\x1b[2Kfirst draft\r\nsecond draft', '\x1b[1A\r\x1b[2Kfinal answer\x1b[1B\r\x1b[2K');
    assert.match(snap.screen.text, /final answer/);
    assert.doesNotMatch(snap.screen.text, /first draft|second draft/);
    snap = await write(state, '\r\nconnection failed\r\nconnection failed');
    assert.equal((snap.screen.text.match(/connection failed/g) || []).length, 2);
    assert.equal((snap.history.text.match(/connection failed/g) || []).length, 2);
  } finally { state.dispose(); }
});

test('escape sequences, surrogate pairs, resize and alternate buffer work across chunks', async () => {
  const state = new TerminalState({cols: 20, rows: 4});
  try {
    let snap = await write(state, 'hello\r', '\x1b[', '2K', '中', '\ud83d', '\ude00');
    assert.match(snap.screen.text, /中😀/u);
    assert.doesNotMatch(snap.screen.text, /hello/);
    assert.match(snap.history.text, /中😀/u);
    state.resize(30, 5);
    await state.settled();
    snap = state.snapshot();
    assert.equal(snap.screen.columns, 30);
    assert.equal(snap.screen.rows, 5);
    snap = await write(state, '\x1b[?1049', 'h', 'alternate');
    assert.equal(snap.screen.alternate_buffer, true);
    assert.match(snap.screen.text, /alternate/);
    snap = await write(state, '\x1b[?1049l');
    assert.equal(snap.screen.alternate_buffer, false);
    assert.match(snap.screen.text, /中😀/u);
  } finally { state.dispose(); }
});

test('screen pagination freezes snapshots and unchanged polling sends no duplicate', async () => {
  const state = new TerminalState({cols: 20, rows: 2});
  const reader = new TerminalReader();
  const request = {session:'shared-ps-test12', view:'screen', maxChars: 3};
  try {
    const before = await write(state, 'abcdef😀');
    let response = reader.read({...request, snapshot:before});
    assert.equal(response.content_scope, 'visible_screen');
    assert.equal(response.screen.text, 'abc');
    assert.equal(response.has_more, true);
    assert.equal(response.truncated, true);
    const firstCursor = response.next_cursor;
    const after = await write(state, '\r\x1b[2Kchanged');
    response = reader.read({...request, snapshot:after, cursor:firstCursor});
    assert.equal(response.screen.text, 'def');
    assert.equal(response.gap, false);
    response = reader.read({...request, snapshot:after, cursor:response.next_cursor});
    assert.match(response.screen.text, /^😀/u);
    while (response.has_more) response = reader.read({...request, snapshot:after, cursor:response.next_cursor});
    response = reader.read({...request, snapshot:after, cursor:response.next_cursor, maxChars:65536});
    assert.equal(response.screen.text.split('\n')[0], 'changed');
    response = reader.read({...request, snapshot:after, cursor:response.next_cursor});
    assert.equal(response.changed, false);
    assert.equal(response.content_scope, 'visible_screen');
    assert.equal(response.screen, undefined);
  } finally { state.dispose(); }
});

test('screen snapshot eviction and mismatched cursors explicitly resynchronize', async () => {
  let now = 0;
  const reader = new TerminalReader({maxSnapshots: 1, snapshotTtlMs: 10, clock:()=>now});
  const state = new TerminalState({cols: 20, rows: 2});
  try {
    const first = await write(state, 'first');
    const page = reader.read({session:'one', snapshot:first, view:'screen', maxChars:2});
    const next = await write(state, '\r\x1b[2Ksecond');
    now = 100;
    const expired = reader.read({session:'one', snapshot:next, view:'screen', cursor:page.next_cursor, maxChars:2});
    assert.equal(expired.gap, true);
    assert.equal(expired.gap_reason, 'screen_snapshot_expired');
    assert.equal(expired.screen.text, 'se');
    const mismatch = reader.read({session:'two', snapshot:next, view:'screen', cursor:page.next_cursor});
    assert.equal(mismatch.gap, true);
    assert.equal(mismatch.gap_reason, 'cursor_session_epoch_or_view_mismatch');
    assert.throws(() => reader.read({session:'one', snapshot:next, view:'screen', cursor:'bad!'}), /Invalid cursor/);
  } finally { state.dispose(); }
});

test('a complete visible-screen page does not include output scrolled off screen', async () => {
  const state = new TerminalState({cols:30,rows:4});
  try {
    const snapshot = await write(state,Array.from({length:20},(_,i)=>`line-${String(i).padStart(2,'0')}`).join('\r\n'));
    const page = new TerminalReader().read({session:'one',snapshot,view:'screen',maxChars:65536});
    assert.equal(page.content_scope,'visible_screen');
    assert.equal(page.has_more,false);
    assert.doesNotMatch(page.screen.text,/line-00/);
    assert.match(page.screen.text,/line-19/);
  } finally { state.dispose(); }
});

test('history cursors are independent, preserve repeated lines and disclose evictions', async () => {
  const state = new TerminalState({cols: 30, rows: 4, historyLimit: 40});
  const reader = new TerminalReader();
  const request = {session:'one', view:'history', maxChars: 5};
  try {
    const snap = await write(state, 'same\r\nsame\r\n😀');
    const a = reader.read({...request, snapshot:snap});
    assert.equal(a.content_scope, 'raw_pty_history');
    const b = reader.read({...request, snapshot:snap});
    assert.equal(a.text, b.text);
    assert.equal(a.next_cursor, b.next_cursor);
    let cursor = a.next_cursor;
    let collected = a.text;
    while (true) {
      const page = reader.read({...request, snapshot:snap, cursor});
      collected += page.text;
      cursor = page.next_cursor;
      if (!page.has_more) break;
    }
    assert.equal(collected, 'same\r\nsame\r\n😀');
    const empty = reader.read({...request, snapshot:snap, cursor});
    assert.equal(empty.changed, false);
    const evicted = await write(state, 'x'.repeat(80));
    const lost = reader.read({...request, snapshot:evicted, cursor});
    assert.equal(lost.gap, true);
    assert.equal(lost.gap_reason, 'history_evicted');
    assert.ok(lost.omitted_utf16_units > 0);
    const fresh = reader.read({...request, snapshot:evicted});
    assert.equal(fresh.gap, true);
    assert.ok(fresh.omitted_utf16_units > 0);
  } finally { state.dispose(); }
});

test('history waits for a trailing high surrogate before delivering it', async () => {
  const state = new TerminalState({cols: 20, rows: 2});
  const reader = new TerminalReader();
  try {
    const first = await write(state, 'x\ud83d');
    const page = reader.read({session:'one', snapshot:first, view:'history', maxChars:1});
    assert.equal(page.text, 'x');
    const interim = reader.read({session:'one', snapshot:first, view:'history', cursor:page.next_cursor});
    assert.equal(interim.text, '');
    const second = await write(state, '\ude00');
    const complete = reader.read({session:'one', snapshot:second, view:'history', cursor:interim.next_cursor, maxChars:1});
    assert.equal(complete.text, '😀');
  } finally { state.dispose(); }
});
