import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import type { ServerConfig, ServerProfile } from '../types/kitty';

const KEY_URL = 'kitty_mobile_server_url';
const KEY_TOKEN = 'kitty_mobile_server_token';
const KEY_PROFILES = 'kitty_mobile_server_profiles';
const KEY_ACTIVE_PROFILE_ID = 'kitty_mobile_active_profile_id';
const KEY_PINNED_WINDOWS = 'kitty_mobile_pinned_windows';

async function setItem(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') {
    window.localStorage.setItem(key, value);
    return;
  }
  await SecureStore.setItemAsync(key, value);
}

async function getItem(key: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    return window.localStorage.getItem(key);
  }
  return SecureStore.getItemAsync(key);
}

async function deleteItem(key: string): Promise<void> {
  if (Platform.OS === 'web') {
    window.localStorage.removeItem(key);
    return;
  }
  await SecureStore.deleteItemAsync(key);
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export async function loadServerProfiles(): Promise<{
  profiles: ServerProfile[];
  activeId: string | null;
}> {
  const [rawProfiles, savedActiveId] = await Promise.all([
    getItem(KEY_PROFILES),
    getItem(KEY_ACTIVE_PROFILE_ID),
  ]);

  if (rawProfiles !== null) {
    try {
      const parsed = JSON.parse(rawProfiles);
      if (Array.isArray(parsed)) {
        const profiles: ServerProfile[] = parsed
          .filter(
            (p): p is ServerProfile =>
              p &&
              typeof p === 'object' &&
              typeof p.id === 'string' &&
              typeof p.url === 'string' &&
              p.url.trim().length > 0
          )
          .map((p) => ({
            id: p.id,
            name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Default',
            url: normalizeUrl(p.url),
            token: typeof p.token === 'string' ? p.token.trim() : '',
          }));

        const hasActive = savedActiveId && profiles.some((p) => p.id === savedActiveId);
        const activeId = hasActive ? savedActiveId : profiles[0]?.id ?? null;
        return { profiles, activeId };
      }
    } catch {
      // Fall through to legacy migration if corrupted
    }
  }

  // Automatically migrate existing v0.1.0 single URL/token keys into a "Default" profile
  const [legacyUrl, legacyToken] = await Promise.all([getItem(KEY_URL), getItem(KEY_TOKEN)]);
  if (legacyUrl && legacyUrl.trim()) {
    const migrated: ServerProfile = {
      id: 'default',
      name: 'Default',
      url: normalizeUrl(legacyUrl),
      token: (legacyToken ?? '').trim(),
    };
    await saveServerProfiles([migrated], migrated.id);
    return { profiles: [migrated], activeId: migrated.id };
  }

  return { profiles: [], activeId: null };
}

export async function saveServerProfiles(
  profiles: ServerProfile[],
  activeId: string | null
): Promise<void> {
  const normalized: ServerProfile[] = profiles
    .filter((p) => p.url.trim().length > 0)
    .map((p) => ({
      id: p.id,
      name: p.name.trim() || 'Default',
      url: normalizeUrl(p.url),
      token: p.token.trim(),
    }));

  const resolvedActiveId =
    activeId && normalized.some((p) => p.id === activeId)
      ? activeId
      : normalized[0]?.id ?? null;

  const active = normalized.find((p) => p.id === resolvedActiveId) ?? null;

  await Promise.all([
    setItem(KEY_PROFILES, JSON.stringify(normalized)),
    resolvedActiveId
      ? setItem(KEY_ACTIVE_PROFILE_ID, resolvedActiveId)
      : deleteItem(KEY_ACTIVE_PROFILE_ID),
    active ? setItem(KEY_URL, active.url) : deleteItem(KEY_URL),
    active ? setItem(KEY_TOKEN, active.token) : deleteItem(KEY_TOKEN),
  ]);
}

export async function loadServerConfig(): Promise<ServerConfig | null> {
  const { profiles, activeId } = await loadServerProfiles();
  const active = profiles.find((p) => p.id === activeId) ?? profiles[0] ?? null;
  if (!active) return null;
  return { url: active.url, token: active.token };
}

export async function saveServerConfig(cfg: ServerConfig): Promise<void> {
  const normalizedUrl = normalizeUrl(cfg.url);
  const normalizedToken = cfg.token.trim();
  const { profiles, activeId } = await loadServerProfiles();

  if (profiles.length === 0) {
    const created: ServerProfile = {
      id: 'default',
      name: 'Default',
      url: normalizedUrl,
      token: normalizedToken,
    };
    await saveServerProfiles([created], created.id);
    return;
  }

  const targetId = activeId ?? profiles[0].id;
  const updated = profiles.map((p) =>
    p.id === targetId ? { ...p, url: normalizedUrl, token: normalizedToken } : p
  );
  await saveServerProfiles(updated, targetId);
}

export async function loadPinnedWindows(): Promise<string[]> {
  const raw = await getItem(KEY_PINNED_WINDOWS);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && item.trim().length > 0 && !seen.has(item)) {
        seen.add(item);
        result.push(item);
      }
    }
    return result;
  } catch {
    return [];
  }
}

export async function savePinnedWindows(keys: string[]): Promise<void> {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const key of keys) {
    if (typeof key === 'string' && key.trim().length > 0 && !seen.has(key)) {
      seen.add(key);
      normalized.push(key);
    }
  }
  await setItem(KEY_PINNED_WINDOWS, JSON.stringify(normalized));
}
