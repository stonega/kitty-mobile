import assert from 'node:assert/strict';
import test from 'node:test';
import { createPrefsStore } from '../src/lib/prefsStore.ts';
import {
  getStartupReport,
  markStartup,
  resetStartupMetrics,
} from '../src/lib/startupMetrics.ts';

function memoryAdapter(initial = null) {
  let raw = initial;
  let reads = 0;
  let writes = 0;
  return {
    get raw() {
      return raw;
    },
    get reads() {
      return reads;
    },
    get writes() {
      return writes;
    },
    readSync() {
      reads += 1;
      return raw;
    },
    async writeAsync(serialized) {
      writes += 1;
      raw = serialized;
    },
  };
}

test('prefsStore reads synchronously on cold start and batches writes in one tick', async () => {
  const disk = memoryAdapter();
  const store = createPrefsStore(disk);

  await Promise.all([
    store.set('kitty_mobile_home_layout', 'classic'),
    store.set('kitty_mobile_app_theme_preset', 'rack-amber'),
    store.set('kitty_mobile_app_language', 'en'),
  ]);
  await store.flush();

  assert.equal(disk.writes, 1);

  // Cold restart reads everything synchronously in 1 file read.
  const cold = createPrefsStore(disk);
  assert.equal(cold.getSync('kitty_mobile_home_layout'), 'classic');
  assert.equal(cold.getSync('kitty_mobile_app_theme_preset'), 'rack-amber');
  assert.equal(cold.getSync('kitty_mobile_app_language'), 'en');
  assert.equal(disk.reads, 2); // 1 initial read + 1 cold-start read
});

test('prefsStore performs one-time lazy migration from legacy storage and never re-reads legacy', async () => {
  const disk = memoryAdapter();
  const legacy = new Map([
    ['kitty_mobile_home_layout', 'classic'],
    ['kitty_mobile_keep_awake', '1'],
  ]);
  let legacyReads = 0;
  const readLegacy = async (key) => {
    legacyReads += 1;
    return legacy.get(key) ?? null;
  };

  const firstBoot = createPrefsStore(disk);
  assert.equal(
    await firstBoot.getOrMigrate('kitty_mobile_home_layout', () => readLegacy('kitty_mobile_home_layout')),
    'classic'
  );
  assert.equal(
    await firstBoot.getOrMigrate('kitty_mobile_missing_key', () => readLegacy('kitty_mobile_missing_key')),
    null
  );
  assert.equal(legacyReads, 2);
  await firstBoot.flush();

  // Second boot: both migrated value and migrated null never hit legacy storage again.
  const secondBoot = createPrefsStore(disk);
  assert.equal(secondBoot.isKeyMigrated('kitty_mobile_home_layout'), true);
  assert.equal(secondBoot.isKeyMigrated('kitty_mobile_missing_key'), true);
  assert.equal(
    await secondBoot.getOrMigrate('kitty_mobile_home_layout', () => readLegacy('kitty_mobile_home_layout')),
    'classic'
  );
  assert.equal(
    await secondBoot.getOrMigrate('kitty_mobile_missing_key', () => readLegacy('kitty_mobile_missing_key')),
    null
  );
  assert.equal(legacyReads, 2);
});

test('prefsStore enforces security boundary by rejecting server secret keys', async () => {
  const disk = memoryAdapter(
    JSON.stringify({
      v: 1,
      values: {
        kitty_mobile_server_token: 'leaked',
        kitty_mobile_home_layout: 'tabs',
      },
      migratedKeys: {},
    })
  );
  const store = createPrefsStore(disk);

  assert.equal(store.getSync('kitty_mobile_home_layout'), 'tabs');
  assert.throws(() => store.getSync('kitty_mobile_server_token'), /sensitive key/);
  await assert.rejects(() => store.set('kitty_mobile_server_profiles', '[]'), /sensitive key/);
  await assert.rejects(() => store.set('kitty_mobile_server_url', 'http://x'), /sensitive key/);
  await assert.rejects(() => store.set('kitty_mobile_active_profile_id', 'p1'), /sensitive key/);
});

test('startupMetrics records idempotent marks and computes deltas from jsStart', () => {
  resetStartupMetrics();
  const first = markStartup('criticalHydrated');
  const second = markStartup('criticalHydrated');
  assert.equal(first, second);
  markStartup('firstRender');
  const report = getStartupReport();
  assert.equal(typeof report.deltasMs.jsStart, 'number');
  assert.equal(report.deltasMs.jsStart, 0);
  assert.equal(typeof report.deltasMs.criticalHydrated, 'number');
  assert.equal(typeof report.deltasMs.firstRender, 'number');
  assert.ok(report.deltasMs.firstRender >= report.deltasMs.criticalHydrated);
});

test('a failed legacy read stays retryable in memory and across cold starts', async () => {
  const disk = memoryAdapter();
  const store = createPrefsStore(disk);
  const key = 'kitty_mobile_command_history';
  let reads = 0;
  const unavailable = async () => {
    reads++;
    throw new Error('Keychain locked');
  };
  const read = () => store.getOrMigrate(key, unavailable);
  assert.deepEqual(await Promise.all([read(), read()]), [null, null]);
  assert.equal(reads, 1);
  assert.equal(store.isKeyMigrated(key), false);
  await store.flush();
  assert.equal(disk.writes, 0);

  assert.equal(await read(), null);
  assert.equal(reads, 2);
  await store.set('kitty_mobile_app_language', 'en');
  const restarted = createPrefsStore(disk);
  assert.equal(restarted.isKeyMigrated(key), false);
  assert.equal(await restarted.getOrMigrate(key, async () => '["ls"]'), '["ls"]');
  await restarted.flush();
  assert.equal(createPrefsStore(disk).getSync(key), '["ls"]');
});

test('late legacy reads cannot undo a preference edit or reset', async () => {
  for (const value of ['edited', null]) {
    const store = createPrefsStore(memoryAdapter());
    const key = 'kitty_mobile_shortcuts';
    const pending = Promise.withResolvers();
    const migrating = store.getOrMigrate(key, () => pending.promise);
    if (value === null) await store.delete(key);
    else await store.set(key, value);
    pending.resolve('old');
    assert.equal(await migrating, value);
    assert.equal(store.getSync(key), value);
  }
});
