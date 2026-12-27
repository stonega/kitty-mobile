import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInitialTerminalViewState,
  handleLoadError,
  handleProcessTerminated,
  handleReadyMessage,
  handleWatchdogEscalate,
  MAX_ERROR_REMOUNTS,
  MAX_WATCHDOG_REMOUNTS,
} from '../src/lib/terminalViewState.ts';
import { XTERM_HTML } from '../src/lib/xtermHtml.ts';

function bootstrapXterm(options = {}) {
  const script = [...XTERM_HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
  const windowListeners = new Map();
  const documentListeners = new Map();
  const postedMessages = [];

  const window = {
    scrollX: 0,
    scrollTo() {},
    ReactNativeWebView: {
      postMessage(raw) {
        postedMessages.push(JSON.parse(raw));
      },
    },
    addEventListener(event, handler) {
      const list = windowListeners.get(event) ?? [];
      list.push(handler);
      windowListeners.set(event, list);
    },
    dispatch(event, payload) {
      for (const handler of windowListeners.get(event) ?? []) {
        handler(payload);
      }
    },
  };

  const document = {
    visibilityState: 'visible',
    body: { scrollHeight: 0, style: {} },
    documentElement: { style: {} },
    getElementById() {
      return {};
    },
    addEventListener(event, handler) {
      const list = documentListeners.get(event) ?? [];
      list.push(handler);
      documentListeners.set(event, list);
    },
    dispatch(event, payload) {
      for (const handler of documentListeners.get(event) ?? []) {
        handler(payload);
      }
    },
  };

  let term;
  class Terminal {
    cols = 120;
    rows = 40;
    writes = [];
    refreshes = [];
    resizes = [];
    _core = options.invalidCellSize
      ? { _charSizeService: { hasValidSize: false } }
      : { _charSizeService: { hasValidSize: true } };

    open() {
      term = this;
    }
    resize(cols, rows) {
      this.cols = cols;
      this.rows = rows;
      this.resizes.push([cols, rows]);
      if (this._core?._charSizeService) {
        this._core._charSizeService.hasValidSize = true;
      }
    }
    refresh(start, end) {
      this.refreshes.push([start, end]);
    }
    scrollToBottom() {}
    write(data, callback) {
      this.writes.push(data);
      if (callback) callback();
    }
  }

  new Function('window', 'document', 'Terminal', script)(window, document, Terminal);
  return { window, document, term, postedMessages };
}

test('terminalViewState: handleReadyMessage is idempotent for same bootId and increments on new or missing bootId', () => {
  const s0 = createInitialTerminalViewState();
  assert.deepEqual(s0, {
    readyGen: 0,
    webviewKey: 0,
    lastBootId: null,
    watchdogRemounts: 0,
    errorRemounts: 0,
  });

  // Initial ready message
  const s1 = handleReadyMessage(s0, 'boot-1');
  assert.equal(s1.readyGen, 1);
  assert.equal(s1.lastBootId, 'boot-1');
  assert.equal(s1.webviewKey, 0);

  // Duplicate ping from load / onLoadEnd with same bootId is a no-op (same reference)
  const s1Dup = handleReadyMessage(s1, 'boot-1');
  assert.strictEqual(s1Dup, s1);

  // Reloaded document with a new bootId bumps readyGen
  const s2 = handleReadyMessage(s1, 'boot-2');
  assert.equal(s2.readyGen, 2);
  assert.equal(s2.lastBootId, 'boot-2');

  // Missing / null bootId fallback still bumps readyGen
  const s3 = handleReadyMessage(s2, null);
  assert.equal(s3.readyGen, 3);
  assert.equal(s3.lastBootId, null);

  const s4 = handleReadyMessage(s0, undefined);
  assert.equal(s4.readyGen, 1);
  assert.equal(s4.lastBootId, null);
});

test('terminalViewState: handleProcessTerminated resets readiness and bumps webviewKey', () => {
  const ready = handleReadyMessage(createInitialTerminalViewState(), 'boot-1');
  const crashed = handleProcessTerminated(ready);
  assert.deepEqual(crashed, {
    readyGen: 0,
    webviewKey: 1,
    lastBootId: null,
    watchdogRemounts: 0,
    errorRemounts: 0,
  });

  // Re-booting after remount succeeds even if a ready message arrives
  const recovered = handleReadyMessage(crashed, 'boot-2');
  assert.equal(recovered.readyGen, 1);
  assert.equal(recovered.webviewKey, 1);
  assert.equal(recovered.lastBootId, 'boot-2');
});

test('terminalViewState: handleWatchdogEscalate remounts while unready up to cap and ignores ready state', () => {
  const s0 = createInitialTerminalViewState();

  const e1 = handleWatchdogEscalate(s0);
  assert.equal(e1.readyGen, 0);
  assert.equal(e1.webviewKey, 1);
  assert.equal(e1.lastBootId, null);
  assert.equal(e1.watchdogRemounts, 1);

  const e2 = handleWatchdogEscalate(e1);
  assert.equal(e2.webviewKey, 2);
  assert.equal(e2.watchdogRemounts, 2);

  // Bounded at MAX_WATCHDOG_REMOUNTS (default 2)
  assert.equal(MAX_WATCHDOG_REMOUNTS, 2);
  const e3 = handleWatchdogEscalate(e2);
  assert.strictEqual(e3, e2);

  // Becoming ready resets watchdogRemounts and makes future escalation a no-op
  const ready = handleReadyMessage(e2, 'boot-ok');
  assert.equal(ready.readyGen, 1);
  assert.equal(ready.watchdogRemounts, 0);
  assert.strictEqual(handleWatchdogEscalate(ready), ready);
});

test('terminalViewState: handleLoadError caps consecutive remounts and resets once ready succeeds', () => {
  const s0 = createInitialTerminalViewState();
  assert.equal(MAX_ERROR_REMOUNTS, 2);

  const err1 = handleLoadError(s0);
  assert.equal(err1.readyGen, 0);
  assert.equal(err1.webviewKey, 1);
  assert.equal(err1.lastBootId, null);
  assert.equal(err1.errorRemounts, 1);

  const err2 = handleLoadError(err1);
  assert.equal(err2.readyGen, 0);
  assert.equal(err2.webviewKey, 2);
  assert.equal(err2.errorRemounts, 2);

  // Repeated onError after hitting MAX_ERROR_REMOUNTS does not infinite-loop remounts
  const err3 = handleLoadError(err2);
  assert.strictEqual(err3, err2);
  assert.equal(err3.webviewKey, 2);

  // Becoming ready resets errorRemounts so future errors can recover cleanly again
  const ready = handleReadyMessage(err2, 'boot-recovered');
  assert.equal(ready.readyGen, 1);
  assert.equal(ready.errorRemounts, 0);

  const errAfterReady = handleLoadError(ready);
  assert.equal(errAfterReady.readyGen, 0);
  assert.equal(errAfterReady.webviewKey, 3);
  assert.equal(errAfterReady.lastBootId, null);
  assert.equal(errAfterReady.errorRemounts, 1);

  // Process termination still recovers cleanly even when errorRemounts was capped
  const terminated = handleProcessTerminated(err2);
  assert.equal(terminated.webviewKey, 3);
  assert.equal(terminated.errorRemounts, 0);
});

test('XTERM_HTML: posts ready with bootId on startup, load, persisted pageshow, and __kittyPing with distinct bootId per load', () => {
  const doc1 = bootstrapXterm();
  assert.equal(doc1.postedMessages.length, 1);
  assert.equal(doc1.postedMessages[0].type, 'ready');
  assert.equal(typeof doc1.postedMessages[0].bootId, 'string');
  assert.ok(doc1.postedMessages[0].bootId.length > 0);
  const bootId1 = doc1.postedMessages[0].bootId;

  // __kittyPing re-posts the same bootId
  doc1.window.__kittyPing();
  assert.equal(doc1.postedMessages.length, 2);
  assert.deepEqual(doc1.postedMessages[1], { type: 'ready', bootId: bootId1 });

  // load event re-posts the same bootId
  doc1.window.dispatch('load');
  assert.equal(doc1.postedMessages.length, 3);
  assert.deepEqual(doc1.postedMessages[2], { type: 'ready', bootId: bootId1 });

  // persisted pageshow re-posts the same bootId; non-persisted does not re-post
  doc1.window.dispatch('pageshow', { persisted: false });
  assert.equal(doc1.postedMessages.length, 3);
  doc1.window.dispatch('pageshow', { persisted: true });
  assert.equal(doc1.postedMessages.length, 4);
  assert.deepEqual(doc1.postedMessages[3], { type: 'ready', bootId: bootId1 });

  // A fresh document load generates a distinct bootId
  const doc2 = bootstrapXterm();
  assert.equal(doc2.postedMessages.length, 1);
  assert.notEqual(doc2.postedMessages[0].bootId, bootId1);
});

test('XTERM_HTML: force: true bypasses render deduplication and repaints', () => {
  const { window, term } = bootstrapXterm();
  const payload = {
    type: 'render',
    sessionKey: 'sock:1',
    ansi: 'hello world',
    cols: 100,
    rows: 30,
    scrollToBottom: false,
  };

  window.__kittyRender(payload);
  assert.equal(term.writes.length, 1);

  // Duplicate payload without force is deduplicated
  window.__kittyRender(payload);
  assert.equal(term.writes.length, 1);

  // Same payload with force: true bypasses dedup and triggers refresh
  window.__kittyRender({ ...payload, force: true });
  assert.equal(term.writes.length, 2);
  assert.ok(term.refreshes.length >= 1);
});

test('XTERM_HTML: resize, pageshow, and visibilitychange refresh terminal and re-measure invalid cell size', () => {
  const { window, document, term } = bootstrapXterm({ invalidCellSize: true });
  assert.equal(term.refreshes.length, 0);
  assert.equal(term.resizes.length, 0);

  // resize with invalid cell size triggers safe term.resize(cols, rows) and term.refresh
  window.dispatch('resize');
  assert.deepEqual(term.resizes, [[120, 40]]);
  assert.deepEqual(term.refreshes, [[0, 39]]);

  // Subsequent resize with valid cell size only refreshes without extra resize
  window.dispatch('resize');
  assert.equal(term.resizes.length, 1);
  assert.equal(term.refreshes.length, 2);

  // visibilitychange when hidden does not refresh; when visible refreshes
  document.visibilityState = 'hidden';
  document.dispatch('visibilitychange');
  assert.equal(term.refreshes.length, 2);

  document.visibilityState = 'visible';
  document.dispatch('visibilitychange');
  assert.equal(term.refreshes.length, 3);

  // pageshow triggers refresh
  window.dispatch('pageshow', { persisted: false });
  assert.equal(term.refreshes.length, 4);
});
