import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isScrollbackRequestCurrent,
  resolveScrollbackAnchor,
  resolveScrollbackOutcome,
  SCROLLBACK_MAX_LINES,
  SCROLLBACK_WS_TIMEOUT_MS,
} from '../src/lib/scrollbackState.ts';

test('resolveScrollbackAnchor maps pull, button, and refresh triggers accurately', () => {
  assert.equal(resolveScrollbackAnchor('pull'), 'above-live');
  assert.equal(resolveScrollbackAnchor('button'), 'bottom');
  assert.equal(resolveScrollbackAnchor('refresh'), 'preserve');
  assert.equal(SCROLLBACK_MAX_LINES, 5000);
  assert.equal(SCROLLBACK_WS_TIMEOUT_MS, 1800);
});

test('resolveScrollbackOutcome distinguishes history presence and alternate screen apps', () => {
  assert.equal(resolveScrollbackOutcome({ baseY: 120, inAlternateScreen: false }), 'enter');
  assert.equal(resolveScrollbackOutcome({ baseY: 1, inAlternateScreen: true }), 'enter');
  assert.equal(resolveScrollbackOutcome({ baseY: 0, inAlternateScreen: true }), 'empty-alternate');
  assert.equal(resolveScrollbackOutcome({ baseY: 0, inAlternateScreen: false }), 'empty-normal');
  assert.equal(resolveScrollbackOutcome({ baseY: -1, inAlternateScreen: false }), 'empty-normal');
});

test('isScrollbackRequestCurrent rejects stale request ids and switched sessions', () => {
  assert.equal(isScrollbackRequestCurrent(3, 3, 'p1:sock:1', 'p1:sock:1'), true);
  assert.equal(isScrollbackRequestCurrent(2, 3, 'p1:sock:1', 'p1:sock:1'), false);
  assert.equal(isScrollbackRequestCurrent(3, 3, 'p1:sock:1', 'p1:sock:2'), false);
  assert.equal(isScrollbackRequestCurrent(0, 0, 'p1:sock:1', 'p1:sock:1'), false);
});
