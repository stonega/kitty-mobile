// Fast non-sensitive preferences store backed by a single JSON file in
// expo-file-system (Paths.document/kitty-prefs.json) with synchronous cold-start
// reads, in-memory caching, and batched atomic async writes.
//
// CRITICAL SECURITY BOUNDARY:
// NEVER store server profiles, auth tokens, Ed25519 keys, or paired credentials
// here. Those MUST remain exclusively in expo-secure-store.

export interface LastRouteHint {
  routeKind: 'lan' | 'remote';
  origin: string;
  updatedAt: number;
}

export interface PrefsFileAdapter {
  readSync(): string | null;
  writeAsync(serialized: string): Promise<void>;
}

interface PrefsEnvelope {
  v: 1;
  values: Record<string, string>;
  migratedKeys: Record<string, true>;
  migratedLegacy?: boolean;
}

const PREFS_FILENAME = 'kitty-prefs.json';
const PREFS_TMP_FILENAME = 'kitty-prefs.json.tmp';
const WEB_STORAGE_KEY = 'kitty_mobile_prefs_v1';

const FORBIDDEN_SECRET_KEYS = new Set([
  'kitty_mobile_server_url',
  'kitty_mobile_server_token',
  'kitty_mobile_server_profiles',
  'kitty_mobile_active_profile_id',
]);

function assertAllowedPrefKey(key: string): void {
  if (FORBIDDEN_SECRET_KEYS.has(key)) {
    throw new Error(`Refusing to store sensitive key "${key}" in prefsStore`);
  }
}

function createEmptyEnvelope(): PrefsEnvelope {
  return { v: 1, values: {}, migratedKeys: {} };
}

function parseEnvelope(raw: string | null): PrefsEnvelope {
  if (!raw) return createEmptyEnvelope();
  try {
    const parsed = JSON.parse(raw) as Partial<PrefsEnvelope> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return createEmptyEnvelope();
    }
    const values: Record<string, string> = {};
    if (parsed.values && typeof parsed.values === 'object' && !Array.isArray(parsed.values)) {
      for (const [k, v] of Object.entries(parsed.values)) {
        if (!FORBIDDEN_SECRET_KEYS.has(k) && typeof v === 'string') {
          values[k] = v;
        }
      }
    }
    const migratedKeys: Record<string, true> = {};
    if (
      parsed.migratedKeys &&
      typeof parsed.migratedKeys === 'object' &&
      !Array.isArray(parsed.migratedKeys)
    ) {
      for (const [k, v] of Object.entries(parsed.migratedKeys)) {
        if (v === true) migratedKeys[k] = true;
      }
    }
    return {
      v: 1,
      values,
      migratedKeys,
      ...(parsed.migratedLegacy === true ? { migratedLegacy: true } : {}),
    };
  } catch {
    return createEmptyEnvelope();
  }
}

function createDefaultAdapter(): PrefsFileAdapter {
  // Web environment
  if (
    typeof window !== 'undefined' &&
    typeof window.localStorage !== 'undefined' &&
    typeof window.localStorage.getItem === 'function'
  ) {
    return {
      readSync() {
        try {
          return window.localStorage.getItem(WEB_STORAGE_KEY);
        } catch {
          return null;
        }
      },
      async writeAsync(serialized: string) {
        try {
          window.localStorage.setItem(WEB_STORAGE_KEY, serialized);
        } catch {
          // Ignore quota/private-mode errors
        }
      },
    };
  }

  // Native React Native / Expo environment
  if (typeof require === 'function') {
    try {
      const fs = require('expo-file-system') as typeof import('expo-file-system');
      if (fs?.File && fs?.Paths?.document) {
        const targetFile = new fs.File(fs.Paths.document, PREFS_FILENAME);
        return {
          readSync() {
            try {
              if (!targetFile.exists) return null;
              return targetFile.textSync();
            } catch {
              return null;
            }
          },
          async writeAsync(serialized: string) {
            const tmpFile = new fs.File(fs.Paths.document, PREFS_TMP_FILENAME);
            try {
              await tmpFile.write(serialized);
              await tmpFile.move(targetFile, { overwrite: true });
            } catch {
              // Fallback to direct write if atomic rename/move fails on a platform
              try {
                if (tmpFile.exists) tmpFile.delete();
              } catch {
                // Ignore temp cleanup errors
              }
              await targetFile.write(serialized);
            }
          },
        };
      }
    } catch {
      // Fall through to in-memory adapter in Node/test environments
    }
  }

  // Node / test fallback
  let memoryRaw: string | null = null;
  return {
    readSync() {
      return memoryRaw;
    },
    async writeAsync(serialized: string) {
      memoryRaw = serialized;
    },
  };
}

export interface PrefsStore {
  hasKey(key: string): boolean;
  isKeyMigrated(key: string): boolean;
  getSync(key: string): string | null;
  getOrMigrate(key: string, readLegacy: () => Promise<string | null>): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  markMigrated(key: string): void;
  setMigratedLegacy(done: boolean): void;
  isMigratedLegacy(): boolean;
  flush(): Promise<void>;
  resetForTest(): void;
}

export function createPrefsStore(adapter?: PrefsFileAdapter): PrefsStore {
  let resolvedAdapter: PrefsFileAdapter | null = adapter ?? null;
  let state: PrefsEnvelope | null = null;
  let dirty = false;
  let flushScheduled = false;
  let flushPromise: Promise<void> | null = null;
  let writeChain: Promise<void> = Promise.resolve();
  const inFlightMigrations = new Map<string, Promise<string | null>>();

  function getAdapter(): PrefsFileAdapter {
    if (!resolvedAdapter) {
      resolvedAdapter = createDefaultAdapter();
    }
    return resolvedAdapter;
  }

  function ensureLoaded(): PrefsEnvelope {
    if (!state) {
      state = parseEnvelope(getAdapter().readSync());
    }
    return state;
  }

  function scheduleFlush(): Promise<void> {
    dirty = true;
    if (flushPromise) return flushPromise;
    flushPromise = new Promise<void>((resolve) => {
      const run = () => {
        flushScheduled = false;
        const currentPromise = flushPromise;
        flushPromise = null;
        if (!dirty || !state) {
          resolve();
          return;
        }
        dirty = false;
        const serialized = JSON.stringify(state);
        writeChain = writeChain
          .catch(() => {})
          .then(() => getAdapter().writeAsync(serialized))
          .catch((error) => {
            console.warn('Could not persist preferences store', error);
          });
        void writeChain.then(() => {
          if (currentPromise) resolve();
        });
      };
      if (!flushScheduled) {
        flushScheduled = true;
        if (typeof queueMicrotask === 'function') {
          queueMicrotask(run);
        } else {
          void Promise.resolve().then(run);
        }
      }
    });
    return flushPromise;
  }

  return {
    hasKey(key: string): boolean {
      assertAllowedPrefKey(key);
      const env = ensureLoaded();
      return Object.prototype.hasOwnProperty.call(env.values, key);
    },

    isKeyMigrated(key: string): boolean {
      assertAllowedPrefKey(key);
      const env = ensureLoaded();
      return (
        env.migratedLegacy === true ||
        env.migratedKeys[key] === true ||
        Object.prototype.hasOwnProperty.call(env.values, key)
      );
    },

    getSync(key: string): string | null {
      assertAllowedPrefKey(key);
      const env = ensureLoaded();
      return Object.prototype.hasOwnProperty.call(env.values, key) ? env.values[key] : null;
    },

    async getOrMigrate(
      key: string,
      readLegacy: () => Promise<string | null>
    ): Promise<string | null> {
      assertAllowedPrefKey(key);
      const env = ensureLoaded();
      if (Object.prototype.hasOwnProperty.call(env.values, key)) {
        return env.values[key];
      }
      if (env.migratedLegacy === true || env.migratedKeys[key] === true) {
        return null;
      }
      const existing = inFlightMigrations.get(key);
      if (existing) return existing;

      const migration = (async () => {
        let legacyValue: string | null;
        try {
          legacyValue = await readLegacy();
        } catch {
          // Only a successful null read means the legacy key is absent.
          return ensureLoaded().values[key] ?? null;
        }
        const current = ensureLoaded();
        // A concurrent set or delete takes precedence over the legacy snapshot.
        if (current.migratedKeys[key] === true || current.migratedLegacy) {
          return current.values[key] ?? null;
        }
        current.migratedKeys[key] = true;
        if (legacyValue !== null) current.values[key] = legacyValue;
        void scheduleFlush();
        return legacyValue;
      })();

      inFlightMigrations.set(key, migration);
      try {
        return await migration;
      } finally {
        inFlightMigrations.delete(key);
      }
    },

    async set(key: string, value: string): Promise<void> {
      assertAllowedPrefKey(key);
      const env = ensureLoaded();
      const unchanged =
        env.values[key] === value && env.migratedKeys[key] === true;
      if (unchanged) return;
      env.values[key] = value;
      env.migratedKeys[key] = true;
      await scheduleFlush();
    },

    async delete(key: string): Promise<void> {
      assertAllowedPrefKey(key);
      const env = ensureLoaded();
      const hadKey = Object.prototype.hasOwnProperty.call(env.values, key);
      const wasMigrated = env.migratedKeys[key] === true;
      if (!hadKey && wasMigrated) return;
      delete env.values[key];
      env.migratedKeys[key] = true;
      await scheduleFlush();
    },

    markMigrated(key: string): void {
      assertAllowedPrefKey(key);
      const env = ensureLoaded();
      if (env.migratedKeys[key] === true) return;
      env.migratedKeys[key] = true;
      void scheduleFlush();
    },

    setMigratedLegacy(done: boolean): void {
      const env = ensureLoaded();
      if (Boolean(env.migratedLegacy) === done) return;
      if (done) env.migratedLegacy = true;
      else delete env.migratedLegacy;
      void scheduleFlush();
    },

    isMigratedLegacy(): boolean {
      return ensureLoaded().migratedLegacy === true;
    },

    async flush(): Promise<void> {
      if (flushPromise) {
        await flushPromise;
      }
      await writeChain;
    },

    resetForTest(): void {
      state = null;
      dirty = false;
      flushScheduled = false;
      flushPromise = null;
      inFlightMigrations.clear();
    },
  };
}

export const prefsStore = createPrefsStore();
