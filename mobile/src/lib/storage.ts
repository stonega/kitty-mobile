import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { prefsStore, type LastRouteHint } from './prefsStore';
import { secureCollections } from './secureCollections';
import { normalizeServerConfig } from './serverProfiles';
import type {
  AppLanguage,
  AppThemePreset,
  HomeLayoutMode,
  RouteType,
  ServerConfig,
  ServerProfile,
  SessionDisplayMode,
  TerminalThemeColors,
} from '../types/kitty';

// Sensitive keys — strictly kept in expo-secure-store, NEVER written to prefsStore.
const KEY_URL = 'kitty_mobile_server_url';
const KEY_TOKEN = 'kitty_mobile_server_token';
const KEY_PROFILES = 'kitty_mobile_server_profiles';
const KEY_ACTIVE_PROFILE_ID = 'kitty_mobile_active_profile_id';

// Non-sensitive preference keys — stored in prefsStore with one-time lazy migration from legacy SecureStore.
const KEY_PINNED_WINDOWS = 'kitty_mobile_pinned_windows';
const KEY_HOME_LAYOUT = 'kitty_mobile_home_layout';
const KEY_SESSION_DISPLAY_MODE = 'kitty_mobile_session_display_mode';
const KEY_APP_THEME_PRESET = 'kitty_mobile_app_theme_preset';
const KEY_APP_LANGUAGE = 'kitty_mobile_app_language';
const KEY_CACHED_KITTY_COLORS = 'kitty_mobile_cached_kitty_colors';
const KEY_DEV_DISCOVERY = 'kitty_mobile_dev_discovery';
const KEY_PROFILES_INITIALIZED = 'kitty_mobile_profiles_initialized';
const KEY_LAST_ROUTE_HINTS = 'kitty_mobile_last_route_hints';

const collections = secureCollections(SecureStore);
const collectionKeys = new Set([KEY_PROFILES, KEY_PINNED_WINDOWS]);

async function setSecureItem(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') {
    window.localStorage.setItem(key, value);
    return;
  }
  if (collectionKeys.has(key)) return await collections.set(key, value);
  await SecureStore.setItemAsync(key, value);
}

async function readRawSecureItem(key: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(key);
    }
    return null;
  }
  if (collectionKeys.has(key)) return await collections.get(key);
  return SecureStore.getItemAsync(key);
}

async function getSecureItem(key: string): Promise<string | null> {
  try {
    return await readRawSecureItem(key);
  } catch (error) {
    console.warn('Could not read stored item', key, error);
    return null;
  }
}

async function deleteSecureItem(key: string): Promise<void> {
  if (Platform.OS === 'web') {
    window.localStorage.removeItem(key);
    return;
  }
  if (collectionKeys.has(key)) return await collections.set(key, null);
  await SecureStore.deleteItemAsync(key);
}

async function getPrefItem(key: string): Promise<string | null> {
  return prefsStore.getOrMigrate(key, () => readRawSecureItem(key));
}

async function setPrefItem(key: string, value: string): Promise<void> {
  await prefsStore.set(key, value);
}

function normalizeProfile(profile: ServerProfile): ServerProfile | null {
  const config = normalizeServerConfig(profile);
  if (!config.url) return null;
  return {
    id: profile.id,
    name: (typeof profile.name === 'string' && profile.name.trim()) || 'Default',
    ...config,
  };
}

export async function loadServerProfiles(): Promise<{
  profiles: ServerProfile[];
  activeId: string | null;
}> {
  let profilesReadFailed = false;
  const [rawProfiles, savedActiveId] = await Promise.all([
    readRawSecureItem(KEY_PROFILES).catch((error) => {
      profilesReadFailed = true;
      console.warn('Could not read saved server profiles', error);
      return null;
    }),
    getSecureItem(KEY_ACTIVE_PROFILE_ID),
  ]);

  if (rawProfiles !== null) {
    try {
      const parsed = JSON.parse(rawProfiles);
      if (Array.isArray(parsed)) {
        const profiles: ServerProfile[] = [];
        for (const p of parsed) {
          if (!p || typeof p !== 'object' || typeof p.id !== 'string') continue;
          const profile = normalizeProfile(p);
          if (profile) profiles.push(profile);
        }

        const hasActive = savedActiveId && profiles.some((p) => p.id === savedActiveId);
        const activeId = hasActive ? savedActiveId : profiles[0]?.id ?? null;
        if (prefsStore.getSync(KEY_PROFILES_INITIALIZED) !== '1') {
          void prefsStore.set(KEY_PROFILES_INITIALIZED, '1').catch(() => {});
        }
        return { profiles, activeId };
      }
    } catch {
      // Fall through to legacy migration if corrupted
    }
  }

  // Skip legacy v0.1.0 KEY_URL/KEY_TOKEN fallback reads once profiles have already been initialized.
  if (!profilesReadFailed && prefsStore.getSync(KEY_PROFILES_INITIALIZED) === '1') {
    return { profiles: [], activeId: null };
  }

  // Automatically migrate existing v0.1.0 single URL/token keys into a "Default" profile
  const [legacyUrl, legacyToken] = await Promise.all([
    getSecureItem(KEY_URL),
    getSecureItem(KEY_TOKEN),
  ]);
  if (legacyUrl && legacyUrl.trim()) {
    const migrated: ServerProfile = {
      id: 'default',
      name: 'Default',
      ...normalizeServerConfig({ url: legacyUrl, token: legacyToken ?? '' }),
    };
    if (!profilesReadFailed) {
      try {
        await saveServerProfiles([migrated], migrated.id);
      } catch (error) {
        console.warn('Could not persist migrated server profile', error);
      }
    }
    return { profiles: [migrated], activeId: migrated.id };
  }

  if (!profilesReadFailed) {
    void prefsStore.set(KEY_PROFILES_INITIALIZED, '1').catch(() => {});
  }
  return { profiles: [], activeId: null };
}

export async function saveServerProfiles(
  profiles: ServerProfile[],
  activeId: string | null
): Promise<void> {
  const normalized: ServerProfile[] = [];
  for (const p of profiles) {
    const profile = normalizeProfile(p);
    if (profile) normalized.push(profile);
  }

  const resolvedActiveId =
    activeId && normalized.some((p) => p.id === activeId)
      ? activeId
      : normalized[0]?.id ?? null;

  const active = normalized.find((p) => p.id === resolvedActiveId) ?? null;

  await Promise.all([
    setSecureItem(KEY_PROFILES, JSON.stringify(normalized)),
    resolvedActiveId
      ? setSecureItem(KEY_ACTIVE_PROFILE_ID, resolvedActiveId)
      : deleteSecureItem(KEY_ACTIVE_PROFILE_ID),
    active ? setSecureItem(KEY_URL, active.url) : deleteSecureItem(KEY_URL),
    active ? setSecureItem(KEY_TOKEN, active.token) : deleteSecureItem(KEY_TOKEN),
  ]);
  void prefsStore.set(KEY_PROFILES_INITIALIZED, '1').catch(() => {});
}

export async function loadServerConfig(): Promise<ServerConfig | null> {
  const { profiles, activeId } = await loadServerProfiles();
  const active = profiles.find((p) => p.id === activeId) ?? profiles[0] ?? null;
  if (!active) return null;
  return normalizeServerConfig(active);
}

export async function saveServerConfig(cfg: ServerConfig): Promise<void> {
  const config = normalizeServerConfig(cfg);
  const { profiles, activeId } = await loadServerProfiles();

  if (profiles.length === 0) {
    const created: ServerProfile = { id: 'default', name: 'Default', ...config };
    await saveServerProfiles([created], created.id);
    return;
  }

  const targetId = activeId ?? profiles[0].id;
  const updated = profiles.map((p) => p.id === targetId ? { ...p, ...config } : p);
  await saveServerProfiles(updated, targetId);
}

function parsePinnedWindows(raw: string | null): string[] {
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

export function getPinnedWindowsSync(): string[] {
  return parsePinnedWindows(prefsStore.getSync(KEY_PINNED_WINDOWS));
}

export async function loadPinnedWindows(): Promise<string[]> {
  return parsePinnedWindows(await getPrefItem(KEY_PINNED_WINDOWS));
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
  await setPrefItem(KEY_PINNED_WINDOWS, JSON.stringify(normalized));
}

function parseHomeLayout(raw: string | null): HomeLayoutMode {
  return raw === 'classic' || raw === 'tabs' ? raw : 'tabs';
}

export function getHomeLayoutSync(): HomeLayoutMode {
  return parseHomeLayout(prefsStore.getSync(KEY_HOME_LAYOUT));
}

export async function loadHomeLayout(): Promise<HomeLayoutMode> {
  return parseHomeLayout(await getPrefItem(KEY_HOME_LAYOUT));
}

export async function saveHomeLayout(mode: HomeLayoutMode): Promise<void> {
  await setPrefItem(KEY_HOME_LAYOUT, mode);
}

function parseSessionDisplayMode(raw: string | null): SessionDisplayMode {
  return raw === 'grid' || raw === 'list' ? raw : 'list';
}

export function getSessionDisplayModeSync(): SessionDisplayMode {
  return parseSessionDisplayMode(prefsStore.getSync(KEY_SESSION_DISPLAY_MODE));
}

export async function loadSessionDisplayMode(): Promise<SessionDisplayMode> {
  return parseSessionDisplayMode(await getPrefItem(KEY_SESSION_DISPLAY_MODE));
}

export async function saveSessionDisplayMode(mode: SessionDisplayMode): Promise<void> {
  await setPrefItem(KEY_SESSION_DISPLAY_MODE, mode);
}

function parseAppThemePreset(raw: string | null): AppThemePreset {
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

export function getAppThemePresetSync(): AppThemePreset {
  return parseAppThemePreset(prefsStore.getSync(KEY_APP_THEME_PRESET));
}

export async function loadAppThemePreset(): Promise<AppThemePreset> {
  return parseAppThemePreset(await getPrefItem(KEY_APP_THEME_PRESET));
}

export async function saveAppThemePreset(preset: AppThemePreset): Promise<void> {
  await setPrefItem(KEY_APP_THEME_PRESET, preset);
}

function parseAppLanguage(raw: string | null): AppLanguage {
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

export function getAppLanguageSync(): AppLanguage {
  return parseAppLanguage(prefsStore.getSync(KEY_APP_LANGUAGE));
}

export async function loadAppLanguage(): Promise<AppLanguage> {
  return parseAppLanguage(await getPrefItem(KEY_APP_LANGUAGE));
}

export async function saveAppLanguage(lang: AppLanguage): Promise<void> {
  await setPrefItem(KEY_APP_LANGUAGE, lang);
}

function parseCachedKittyColors(raw: string | null): TerminalThemeColors | null {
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

export function getCachedKittyColorsSync(): TerminalThemeColors | null {
  return parseCachedKittyColors(prefsStore.getSync(KEY_CACHED_KITTY_COLORS));
}

export async function loadCachedKittyColors(): Promise<TerminalThemeColors | null> {
  return parseCachedKittyColors(await getPrefItem(KEY_CACHED_KITTY_COLORS));
}

export async function saveCachedKittyColors(colors: TerminalThemeColors): Promise<void> {
  await setPrefItem(KEY_CACHED_KITTY_COLORS, JSON.stringify(colors));
}

export function getDevDiscoverySync(): boolean | undefined {
  if (!prefsStore.isKeyMigrated(KEY_DEV_DISCOVERY)) return undefined;
  return prefsStore.getSync(KEY_DEV_DISCOVERY) !== 'off';
}

export async function loadDevDiscovery(): Promise<boolean> {
  return (await getPrefItem(KEY_DEV_DISCOVERY)) !== 'off';
}

export function saveDevDiscovery(enabled: boolean): Promise<void> {
  return setPrefItem(KEY_DEV_DISCOVERY, enabled ? 'on' : 'off');
}

function readAllRouteHints(): Record<string, LastRouteHint> {
  const raw = prefsStore.getSync(KEY_LAST_ROUTE_HINTS);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, LastRouteHint> = {};
    for (const [id, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const candidate = entry as Partial<LastRouteHint>;
      if (
        (candidate.routeKind === 'lan' || candidate.routeKind === 'remote') &&
        typeof candidate.origin === 'string' &&
        candidate.origin.length > 0 &&
        typeof candidate.updatedAt === 'number'
      ) {
        result[id] = {
          routeKind: candidate.routeKind,
          origin: candidate.origin,
          updatedAt: candidate.updatedAt,
        };
      }
    }
    return result;
  } catch {
    return {};
  }
}

function extractSafeOrigin(url: string): string | null {
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getLastRouteHint(profileId: string | null | undefined): LastRouteHint | null {
  if (!profileId) return null;
  const hints = readAllRouteHints();
  return hints[profileId] ?? null;
}

export function saveLastRouteHint(
  profileId: string | null | undefined,
  routeKind: RouteType,
  url: string
): void {
  if (!profileId || !url) return;
  const origin = extractSafeOrigin(url);
  if (!origin) return;
  const hints = readAllRouteHints();
  const prev = hints[profileId];
  if (prev && prev.routeKind === routeKind && prev.origin === origin) return;
  hints[profileId] = {
    routeKind,
    origin,
    updatedAt: Date.now(),
  };
  void prefsStore.set(KEY_LAST_ROUTE_HINTS, JSON.stringify(hints)).catch(() => {});
}

export function deleteLastRouteHint(profileId: string | null | undefined): void {
  if (!profileId) return;
  const hints = readAllRouteHints();
  if (!Object.prototype.hasOwnProperty.call(hints, profileId)) return;
  delete hints[profileId];
  void prefsStore.set(KEY_LAST_ROUTE_HINTS, JSON.stringify(hints)).catch(() => {});
}
