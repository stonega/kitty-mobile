import assert from 'node:assert/strict';
import test from 'node:test';
import { switchWhenLanOpens } from '../src/lib/terminalLan.ts';

function socket() {
  return {
    readyState: WebSocket.OPEN,
    close() { this.readyState = WebSocket.CLOSED; },
  };
}

test('terminal keeps its current route until LAN opens, then retires the remote socket', () => {
  const remote = socket();
  const lan = socket();
  const active = { current: remote };
  let switches = 0;
  const cancel = switchWhenLanOpens(active, lan, () => {
    assert.equal(active.current, lan);
    assert.equal(remote.readyState, WebSocket.CLOSED);
    switches++;
  });
  assert.equal(active.current, remote);
  assert.equal(remote.readyState, WebSocket.OPEN);
  assert.equal(switches, 0);
  lan.onopen();
  cancel();
  assert.equal(switches, 1);
  assert.equal(active.current, lan);
  assert.equal(lan.readyState, WebSocket.OPEN);
});

test('timed out, cancelled and superseded LAN sockets cannot replace an active terminal', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const scenario of ['timeout', 'cancel', 'superseded']) {
    const remote = socket();
    const lan = socket();
    const active = { current: remote };
    const cancel = switchWhenLanOpens(active, lan, assert.fail);
    if (scenario === 'timeout') t.mock.timers.tick(4000);
    if (scenario === 'cancel') cancel();
    if (scenario === 'superseded') active.current = socket();
    const expected = active.current;
    lan.onopen();
    assert.equal(active.current, expected);
    assert.equal(expected.readyState, WebSocket.OPEN);
    assert.equal(lan.readyState, WebSocket.CLOSED);
  }
});
