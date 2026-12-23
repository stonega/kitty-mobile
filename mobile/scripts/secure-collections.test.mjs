import assert from 'node:assert/strict';
import test from 'node:test';
import { secureCollections } from '../src/lib/secureCollections.ts';

function keychain() {
  const data = new Map();
  return {
    data,
    async getItemAsync(key) { return data.get(key) ?? null; },
    async deleteItemAsync(key) { data.delete(key); },
    async setItemAsync(key, value) {
      if (Buffer.byteLength(value) > 2048) throw new Error('too large');
      assert.equal(value, Buffer.from(value).toString());
      data.set(key, value);
    },
  };
}

const large = JSON.stringify(Array.from({ length: 40 }, (_, id) => ({
  id, text: '多行指令🐈\n'.repeat(18),
})));

test('large encrypted collections survive restart, shrink and clear', async () => {
  const store = keychain();
  const first = secureCollections(store);
  await store.setItemAsync('history', '[]');
  assert.equal(await first.get('history'), '[]');
  await assert.rejects(store.setItemAsync('history', large), /too large/);
  await first.set('history', large);
  const restarted = secureCollections(store);
  assert.equal(await restarted.get('history'), large);
  await restarted.set('history', '[]');
  assert.deepEqual([...store.data], [['history', '[]']]);
  await restarted.set('history', large);
  await restarted.set('history', null);
  assert.equal(store.data.size, 0);
});

test('interrupted writes preserve the current version and queued reads see complete values', async () => {
  const store = keychain();
  const collections = secureCollections(store);
  await collections.set('profiles', large);
  const write = store.setItemAsync;
  store.setItemAsync = async (key, value) => {
    if (key.endsWith('.1')) throw Error('interrupted');
    await write(key, value);
  };
  await assert.rejects(collections.set('profiles', large + ' '), /interrupted/);
  assert.equal(await collections.get('profiles'), large);
  store.setItemAsync = write;
  const next = large + '  ';
  const [, loaded] = await Promise.all([collections.set('profiles', next), collections.get('profiles')]);
  assert.equal(loaded, next);
});

test('missing chunk rejects with incomplete collection error and recovers on subsequent write', async () => {
  const store = keychain();
  const collections = secureCollections(store);
  await collections.set('profiles', large);
  const manifestValue = store.data.get('profiles');
  assert.match(manifestValue, /^chunks:[ab]:\d+$/);
  const slot = manifestValue.split(':')[1];
  store.data.delete(`profiles.${slot}.1`);
  await assert.rejects(collections.get('profiles'), /Incomplete saved collection/);

  await collections.set('profiles', '[{"id":"recovered"}]');
  assert.equal(await collections.get('profiles'), '[{"id":"recovered"}]');
});
