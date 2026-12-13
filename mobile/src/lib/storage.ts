import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import type {
  AppLanguage,
  AppThemePreset,
  HomeLayoutMode,
  ServerConfig,
  ServerProfile,
  SessionDisplayMode,
  TerminalThemeColors,
} from '../types/kitty';

const KEY_URL = 'kitty_mobile_server_url';
const KEY_TOKEN = 'kitty_mobile_server_token';
const KEY_PROFILES = 'kitty_mobile_server_profiles';
const KEY_ACTIVE_PROFILE_ID = 'kitty_mobile_active_profile_id';
const KEY_PINNED_WINDOWS = 'kitty_mobile_pinned_windows';
const KEY_HOME_LAYOUT = 'kitty_mobile_home_layout';
const KEY_SESSION_DISPLAY_MODE = 'kitty_mobile_session_display_mode';
const KEY_APP_THEME_PRESET = 'kitty_mobile_app_theme_preset';
const KEY_APP_LANGUAGE = 'kitty_mobile_app_language';
const KEY_CACHED_KITTY_COLORS = 'kitty_mobile_cached_kitty_colors';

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

function normalizeOptionalUrl(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  const trimmed = normalizeUrl(url);
  return trimmed.length > 0 ? trimmed : undefined;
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
        const profiles: ServerProfile[] = [];
        for (const p of parsed) {
          if (!p || typeof p !== 'object' || typeof p.id !== 'string') continue;
          const localUrl = normalizeOptionalUrl((p as ServerProfile).localUrl);
          const remoteUrl = normalizeOptionalUrl((p as ServerProfile).remoteUrl);
          const primaryUrl = normalizeOptionalUrl((p as ServerProfile).url) ?? remoteUrl ?? localUrl;
          if (!primaryUrl) continue;
          const profile: ServerProfile = {
            id: p.id,
            name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Default',
            url: primaryUrl,
            token: typeof p.token === 'string' ? p.token.trim() : '',
          };
          if (localUrl) profile.localUrl = localUrl;
          if (remoteUrl) profile.remoteUrl = remoteUrl;
          profiles.push(profile);
        }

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
  const normalized: ServerProfile[] = [];
  for (const p of profiles) {
    const localUrl = normalizeOptionalUrl(p.localUrl);
    const remoteUrl = normalizeOptionalUrl(p.remoteUrl);
    const primaryUrl = normalizeOptionalUrl(p.url) ?? remoteUrl ?? localUrl;
    if (!primaryUrl) continue;
    const item: ServerProfile = {
      id: p.id,
      name: p.name.trim() || 'Default',
      url: primaryUrl,
      token: p.token.trim(),
    };
    if (localUrl) item.localUrl = localUrl;
    if (remoteUrl) item.remoteUrl = remoteUrl;
    normalized.push(item);
  }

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
  const cfg: ServerConfig = { url: active.url, token: active.token };
  if (active.localUrl) cfg.localUrl = active.localUrl;
  if (active.remoteUrl) cfg.remoteUrl = active.remoteUrl;
  return cfg;
}

export async function saveServerConfig(cfg: ServerConfig): Promise<void> {
  const localUrl = normalizeOptionalUrl(cfg.localUrl);
  const remoteUrl = normalizeOptionalUrl(cfg.remoteUrl);
  const normalizedUrl = normalizeOptionalUrl(cfg.url) ?? remoteUrl ?? localUrl ?? '';
  const normalizedToken = cfg.token.trim();
  const { profiles, activeId } = await loadServerProfiles();

  if (profiles.length === 0) {
    const created: ServerProfile = {
      id: 'default',
      name: 'Default',
      url: normalizedUrl,
      token: normalizedToken,
      ...(localUrl ? { localUrl } : {}),
      ...(remoteUrl ? { remoteUrl } : {}),
    };
    await saveServerProfiles([created], created.id);
    return;
  }

  const targetId = activeId ?? profiles[0].id;
  const updated = profiles.map((p) =>
    p.id === targetId
      ? {
          ...p,
          url: normalizedUrl,
          token: normalizedToken,
          localUrl,
          remoteUrl,
        }
      : p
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

export async function loadHomeLayout(): Promise<HomeLayoutMode> {
  const raw = await getItem(KEY_HOME_LAYOUT);
  if (raw === 'classic' || raw === 'tabs') {
    return raw;
  }
  return 'tabs';
}

export async function saveHomeLayout(mode: HomeLayoutMode): Promise<void> {
  await setItem(KEY_HOME_LAYOUT, mode);
}

export async function loadSessionDisplayMode(): Promise<SessionDisplayMode> {
  const raw = await getItem(KEY_SESSION_DISPLAY_MODE);
  if (raw === 'grid' || raw === 'list') {
    return raw;
  }
  return 'list';
}

export async function saveSessionDisplayMode(mode: SessionDisplayMode): Promise<void> {
  await setItem(KEY_SESSION_DISPLAY_MODE, mode);
}

export async function loadAppThemePreset(): Promise<AppThemePreset> {
  const raw = await getItem(KEY_APP_THEME_PRESET);
  if (
    raw === 'rack-amber' ||
    raw === 'rack-cyan' ||
    raw === 'rack-phosphor' ||
    raw === 'rack-silver'
  ) {
    return raw;
  }
  return 'rack-cyan';
}

export async function saveAppThemePreset(preset: AppThemePreset): Promise<void> {
  await setItem(KEY_APP_THEME_PRESET, preset);
}

export async function loadAppLanguage(): Promise<AppLanguage> {
  const raw = await getItem(KEY_APP_LANGUAGE);
  if (
    raw === 'auto' ||
    raw === 'zh' ||
    raw === 'en' ||
    raw === 'ja' ||
    raw === 'ko' ||
    raw === 'de' ||
    raw === 'es'
  ) {
    return raw;
  }
  return 'auto';
}

export async function saveAppLanguage(lang: AppLanguage): Promise<void> {
  await setItem(KEY_APP_LANGUAGE, lang);
}

export async function loadCachedKittyColors(): Promise<TerminalThemeColors | null> {
  const raw = await getItem(KEY_CACHED_KITTY_COLORS);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as TerminalThemeColors;
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveCachedKittyColors(colors: TerminalThemeColors): Promise<void> {
  await setItem(KEY_CACHED_KITTY_COLORS, JSON.stringify(colors));
}

const KEY_DEV_DISCOVERY = 'kitty_mobile_dev_discovery';

export async function loadDevDiscovery(): Promise<boolean> {
  return (await getItem(KEY_DEV_DISCOVERY)) !== 'off';
}

export function saveDevDiscovery(enabled: boolean): Promise<void> {
  return setItem(KEY_DEV_DISCOVERY, enabled ? 'on' : 'off');
}
