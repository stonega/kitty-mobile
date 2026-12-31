import { logStartupSummary, markStartup } from './src/lib/startupMetrics';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, BackHandler, Platform, StyleSheet } from 'react-native';
import * as Font from 'expo-font';
import * as Haptics from 'expo-haptics';
import * as SplashScreen from 'expo-splash-screen';
import Ionicons from '@expo/vector-icons/Ionicons';
import { DevProvider } from './src/components/DevPreviews';
import { FeedbackHost } from './src/components/FeedbackHost';
import { RackAlertBanner } from './src/components/RackAlertBanner';
import { dismissActiveFeedback, showToast } from './src/lib/feedback';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { fetchServerTheme, fetchSessions, resolveBestEndpoint, type ResolvedEndpoint } from './src/lib/api';
import {
  detectCompletedWindows,
  getWindowTrackingKey,
  type CompletionAlert,
} from './src/lib/completionMonitor';
import { flattenSessionWindows } from './src/lib/siblingSwitch';
import { notificationProfile, type NotificationTarget } from './src/lib/notificationTarget';
import { refreshPairedProfiles, syncedProfile } from './src/lib/deviceRoutes';
import { draftKey, promptDrafts } from './src/lib/promptDrafts';
import { AppThemeContext, getPresetPalette } from './src/lib/appTheme';
import {
  formatTranslation,
  I18nContext,
  resolveLanguage,
  setGlobalResolvedLanguage,
  type TranslationKey,
} from './src/lib/i18n';
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  getKeepAwakeSync,
  getNotificationsEnabledSync,
  getShortcutsSync,
  getTerminalFontSizeSync,
  getTerminalThemeSync,
  getVoiceFirstSync,
  loadKeepAwake,
  loadNotificationsEnabled,
  loadShortcuts,
  loadTerminalFontSize,
  loadTerminalTheme,
  loadVoiceFirst,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  resetShortcuts,
  saveKeepAwake,
  saveNotificationsEnabled,
  saveShortcuts,
  saveTerminalFontSize,
  saveTerminalTheme,
  saveVoiceFirst,
  type TerminalThemeId,
} from './src/lib/promptStore';
import { cloneDefaultShortcuts, type ShortcutItem } from './src/lib/shortcuts';
import {
  deleteLastRouteHint,
  getAppLanguageSync,
  getAppThemePresetSync,
  getCachedKittyColorsSync,
  getHomeLayoutSync,
  getLastRouteHint,
  getSessionDisplayModeSync,
  loadAppLanguage,
  loadAppThemePreset,
  loadCachedKittyColors,
  loadHomeLayout,
  loadServerProfiles,
  loadSessionDisplayMode,
  saveAppLanguage,
  saveAppThemePreset,
  saveCachedKittyColors,
  saveHomeLayout,
  saveLastRouteHint,
  saveServerProfiles,
  saveSessionDisplayMode,
} from './src/lib/storage';
import { SessionsScreen } from './src/screens/SessionsScreen';
import type {
  AppLanguage,
  AppThemePreset,
  HomeLayoutMode,
  KittyInstance,
  RouteType,
  SelectedWindow,
  ServerConfig,
  ServerProfile,
  SessionDisplayMode,
  TerminalThemeColors,
} from './src/types/kitty';

SplashScreen.preventAutoHideAsync().catch(() => {});
try {
  SplashScreen.setOptions({ duration: 120, fade: true });
} catch {
  // Ignore on platforms where splash options are unavailable
}

const RECENT_RESOLVE_SKIP_MS = 15_000;

let cachedTerminalScreen: typeof import('./src/screens/TerminalScreen').TerminalScreen | null = null;
function getTerminalScreen() {
  if (!cachedTerminalScreen) {
    cachedTerminalScreen = (
      require('./src/screens/TerminalScreen') as typeof import('./src/screens/TerminalScreen')
    ).TerminalScreen;
  }
  return cachedTerminalScreen;
}

let cachedSettingsScreen: typeof import('./src/screens/SettingsScreen').SettingsScreen | null = null;
function getSettingsScreen() {
  if (!cachedSettingsScreen) {
    cachedSettingsScreen = (
      require('./src/screens/SettingsScreen') as typeof import('./src/screens/SettingsScreen')
    ).SettingsScreen;
  }
  return cachedSettingsScreen;
}

let cachedShortcutsScreen: typeof import('./src/screens/ShortcutsScreen').ShortcutsScreen | null = null;
function getShortcutsScreen() {
  if (!cachedShortcutsScreen) {
    cachedShortcutsScreen = (
      require('./src/screens/ShortcutsScreen') as typeof import('./src/screens/ShortcutsScreen')
    ).ShortcutsScreen;
  }
  return cachedShortcutsScreen;
}

let cachedNotifications: typeof import('./src/lib/notifications') | null = null;
function getNotifications() {
  if (!cachedNotifications) {
    cachedNotifications = require('./src/lib/notifications') as typeof import('./src/lib/notifications');
  }
  return cachedNotifications;
}

type Route = 'sessions' | 'terminal' | 'settings' | 'shortcuts';

export default function App() {
  const [profiles, setProfiles] = useState<ServerProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);
  const [activeRoute, setActiveRoute] = useState<RouteType | null>(null);
  const [activeLatencyMs, setActiveLatencyMs] = useState<number | null>(null);
  const [resolvingRoute, setResolvingRoute] = useState(false);
  const [homeLayout, setHomeLayout] = useState<HomeLayoutMode>(() => getHomeLayoutSync());
  const [displayMode, setDisplayMode] = useState<SessionDisplayMode>(() => getSessionDisplayModeSync());
  const [appThemePreset, setAppThemePreset] = useState<AppThemePreset>(() => getAppThemePresetSync());
  const [appLanguage, setAppLanguage] = useState<AppLanguage>(() => getAppLanguageSync());
  const [terminalTheme, setTerminalTheme] = useState<TerminalThemeId>(() => getTerminalThemeSync());
  const [terminalFontSize, setTerminalFontSize] = useState<number>(() => getTerminalFontSizeSync());
  const [keepAwake, setKeepAwake] = useState<boolean>(() => getKeepAwakeSync());
  const [voiceFirst, setVoiceFirst] = useState<boolean>(() => getVoiceFirstSync());
  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean>(() => getNotificationsEnabledSync());
  const [shortcuts, setShortcuts] = useState<ShortcutItem[]>(() => getShortcutsSync());
  const [kittyColors, setKittyColors] = useState<TerminalThemeColors | null>(() => getCachedKittyColorsSync());
  const [loaded, setLoaded] = useState(false);
  const [route, setRoute] = useState<Route>('sessions');
  const [shortcutsReturnTo, setShortcutsReturnTo] = useState<'settings' | 'terminal'>('settings');
  const [editingProfile, setEditingProfile] = useState(false);
  const [tap, setTap] = useState<NotificationTarget | null>(null);
  const [selected, setSelected] = useState<SelectedWindow | null>(null);
  const [sessionWindows, setSessionWindows] = useState<SelectedWindow[]>([]);
  const [pendingInitialCommand, setPendingInitialCommand] = useState<{
    key: string;
    command: string;
  } | null>(null);
  const [selectedOsWindowKey, setSelectedOsWindowKey] = useState<string | null>(null);
  const [completionAlert, setCompletionAlert] = useState<(CompletionAlert & { profileId: string }) | null>(null);
  const lastBackPressRef = useRef<number>(0);
  const resolveSeqRef = useRef(0);
  const lastResolvedAtRef = useRef<Map<string, number>>(new Map());
  const terminalLan = useRef<((result: ResolvedEndpoint) => void) | null>(null);
  const profileWrite = useRef<Promise<void> | null>(null);
  const profilesRef = useRef<ServerProfile[]>([]);
  const lastColorsJsonRef = useRef<string>(kittyColors ? JSON.stringify(kittyColors) : '');
  const prevRunningRef = useRef<Map<string, boolean> | null>(null);
  const completionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeProfileIdRef = useRef<string | null>(null);
  const activeWindowKeyRef = useRef<string | null>(null);
  const notificationsEnabledRef = useRef<boolean>(notificationsEnabled);
  const configRef = useRef<ServerConfig | null>(null);
  const splashHiddenRef = useRef(false);
  const promptedNotificationsRef = useRef(false);

  // A manual save or profile switch may arrive while a signed snapshot is
  // being persisted. Finish those writes in order, with the user's edit last.
  const persistProfiles = useCallback(async (next: ServerProfile[], activeId: string | null) => {
    const pending = profileWrite.current ?? Promise.resolve();
    const write = pending.catch(() => {}).then(() => saveServerProfiles(next, activeId));
    profileWrite.current = write;
    try {
      await write;
    } finally {
      if (profileWrite.current === write) profileWrite.current = null;
    }
  }, []);

  const resolveForProfile = useCallback(async (profile: ServerProfile | null) => {
    const seq = ++resolveSeqRef.current;
    if (!profile) {
      setResolvingRoute(false);
      setResolvedUrl(null);
      setActiveRoute(null);
      setActiveLatencyMs(null);
      return null;
    }
    setResolvingRoute(true);
    const lastRouteHint = getLastRouteHint(profile.id);
    const res = await resolveBestEndpoint(profile, { lastRouteHint }).catch(() => null);
    if (seq === resolveSeqRef.current) {
      setResolvingRoute(false);
      setResolvedUrl(res?.url ?? null);
      setActiveRoute(res?.route ?? null);
      setActiveLatencyMs(res?.latencyMs ?? null);
      lastResolvedAtRef.current.set(profile.id, Date.now());
      if (res?.url) {
        saveLastRouteHint(profile.id, res.route, res.url);
        markStartup('endpointResolved');
        logStartupSummary();
      }
      if (res?.verified && profile.deviceId) {
        const updated = syncedProfile(profile, res.verified);
        if (updated !== profile) {
          const currentProfiles = profilesRef.current;
          const idx = currentProfiles.findIndex((item) => item.id === profile.id);
          if (idx >= 0) {
            const nextProfiles = currentProfiles.map((item) =>
              item.id === profile.id ? updated : item
            );
            profilesRef.current = nextProfiles;
            setProfiles(nextProfiles);
            void persistProfiles(nextProfiles, activeProfileIdRef.current ?? profile.id).catch(() => {});
          }
        }
      }
    }
    return res;
  }, [persistProfiles]);

  const handleRouteResolved = useCallback(
    (url: string, nextRoute: RouteType, latencyMs?: number | null) => {
      setResolvingRoute(false);
      setResolvedUrl(url);
      setActiveRoute(nextRoute);
      if (latencyMs !== undefined) {
        setActiveLatencyMs(latencyMs);
      }
      const profileId = activeProfileIdRef.current;
      if (profileId) {
        lastResolvedAtRef.current.set(profileId, Date.now());
        if (url) saveLastRouteHint(profileId, nextRoute, url);
      }
    },
    []
  );

  const resolvedLanguage = useMemo(() => resolveLanguage(appLanguage), [appLanguage]);

  useEffect(() => {
    setGlobalResolvedLanguage(resolvedLanguage);
  }, [resolvedLanguage]);

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      formatTranslation(resolvedLanguage, key, params),
    [resolvedLanguage]
  );

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (dismissActiveFeedback()) {
        return true;
      }
      if (route === 'shortcuts') {
        setRoute(shortcutsReturnTo);
        return true;
      }
      if (route !== 'sessions') {
        setRoute('sessions');
        return true;
      }
      const now = Date.now();
      if (now - lastBackPressRef.current < 2000) {
        return false;
      }
      lastBackPressRef.current = now;
      showToast({
        tone: 'info',
        code: 'EXIT',
        title: t('common.exitToast'),
        durationMs: 2000,
        position: 'bottom',
        haptic: false,
      });
      return true;
    });
    return () => sub.remove();
  }, [route, shortcutsReturnTo, t]);

  // Critical cold-start hydration only: active server profiles, home UI prefs,
  // and Ionicons font preload. Kick off endpoint probing immediately once
  // profiles resolve, without blocking first render on network probes.
  useEffect(() => {
    let cancelled = false;
    const readSettled = <T,>(
      result: PromiseSettledResult<T>,
      fallback: () => T,
      label: string
    ): T => {
      if (result.status === 'fulfilled') return result.value;
      console.warn(`Failed to load ${label}`, result.reason);
      return fallback();
    };

    const profilesPromise = loadServerProfiles().then((loadedProfiles) => {
      if (!cancelled) {
        profilesRef.current = loadedProfiles.profiles;
        const initialActive =
          loadedProfiles.profiles.find((p) => p.id === loadedProfiles.activeId) ??
          loadedProfiles.profiles[0] ??
          null;
        if (initialActive) {
          void resolveForProfile(initialActive);
        }
      }
      return loadedProfiles;
    });

    const fontPreload =
      Platform.OS === 'web'
        ? Promise.resolve()
        : Font.loadAsync(Ionicons.font).catch(() => {});

    Promise.allSettled([
      profilesPromise,
      loadHomeLayout(),
      loadSessionDisplayMode(),
      loadAppThemePreset(),
      loadAppLanguage(),
      loadNotificationsEnabled(),
      fontPreload,
    ])
      .then(
        ([
          profilesResult,
          layoutResult,
          displayResult,
          themePresetResult,
          languageResult,
          notificationsResult,
        ]) => {
          if (cancelled) return;
          const { profiles: savedProfiles, activeId } = readSettled(
            profilesResult,
            () => ({ profiles: [] as ServerProfile[], activeId: null as string | null }),
            'server profiles'
          );
          const savedLayout = readSettled(layoutResult, () => getHomeLayoutSync(), 'home layout');
          const savedDisplay = readSettled(displayResult, () => getSessionDisplayModeSync(), 'session display mode');
          const savedThemePreset = readSettled(themePresetResult, () => getAppThemePresetSync(), 'app theme');
          const savedLanguage = readSettled(languageResult, () => getAppLanguageSync(), 'app language');
          const savedNotifications = readSettled(notificationsResult, () => getNotificationsEnabledSync(), 'notifications');

          const latestProfiles =
            profilesRef.current.length > 0 ? profilesRef.current : savedProfiles;
          profilesRef.current = latestProfiles;
          setProfiles(latestProfiles);
          setActiveProfileId(activeId);
          setHomeLayout(savedLayout);
          setDisplayMode(savedDisplay);
          setAppThemePreset(savedThemePreset);
          setAppLanguage(savedLanguage);
          setGlobalResolvedLanguage(resolveLanguage(savedLanguage));
          setNotificationsEnabled(savedNotifications);
        }
      )
      .catch((error) => {
        console.warn('Failed to initialize app state', error);
      })
      .finally(() => {
        if (!cancelled) {
          markStartup('criticalHydrated');
          setLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [resolveForProfile]);

  // Deferred hydration for terminal-only preferences (already synchronous on boot #2+
  // via prefsStore; migrates legacy SecureStore entries after first paint on boot #1).
  useEffect(() => {
    if (!loaded) return;
    let cancelled = false;
    void Promise.allSettled([
      loadTerminalTheme(),
      loadTerminalFontSize(),
      loadKeepAwake(),
      loadVoiceFirst(),
      loadShortcuts(),
      loadCachedKittyColors(),
    ]).then(
      ([
        terminalThemeResult,
        fontSizeResult,
        keepAwakeResult,
        voiceFirstResult,
        shortcutsResult,
        cachedColorsResult,
      ]) => {
        if (cancelled) return;
        if (terminalThemeResult.status === 'fulfilled') setTerminalTheme(terminalThemeResult.value);
        if (fontSizeResult.status === 'fulfilled') setTerminalFontSize(fontSizeResult.value);
        if (keepAwakeResult.status === 'fulfilled') setKeepAwake(keepAwakeResult.value);
        if (voiceFirstResult.status === 'fulfilled') setVoiceFirst(voiceFirstResult.value);
        if (shortcutsResult.status === 'fulfilled') setShortcuts(shortcutsResult.value);
        if (cachedColorsResult.status === 'fulfilled' && cachedColorsResult.value) {
          lastColorsJsonRef.current = JSON.stringify(cachedColorsResult.value);
          setKittyColors(cachedColorsResult.value);
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [loaded]);

  // Defer preview cache cleanup so synchronous filesystem traversal never runs on cold mount.
  useEffect(() => {
    if (!loaded) return;
    const timer = setTimeout(() => {
      const { cleanPreviewCopies } = require('./src/lib/preview/transfers') as typeof import('./src/lib/preview/transfers');
      cleanPreviewCopies();
    }, 2000);
    return () => {
      clearTimeout(timer);
    };
  }, [loaded]);

  // Defer notification module evaluation & channel setup until after first paint.
  useEffect(() => {
    if (!loaded) return;
    let unsub: (() => void) | null = null;
    let cancelled = false;
    const frame = requestAnimationFrame(() => {
      if (cancelled) return;
      const notifications = getNotifications();
      notifications.initNotifications({ deferChannel: true });
      unsub = notifications.subscribeNotificationTap(setTap);
      notifications.setupNotificationChannel();
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      unsub?.();
    };
  }, [loaded]);

  // Only prompt for notification permission after first paint and once at least one profile exists.
  useEffect(() => {
    if (!loaded || !notificationsEnabled || profiles.length === 0 || promptedNotificationsRef.current) {
      return;
    }
    let cancelled = false;
    const frame = requestAnimationFrame(() => {
      if (cancelled || promptedNotificationsRef.current) return;
      promptedNotificationsRef.current = true;
      void getNotifications().ensureNotificationPermission(true);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [loaded, notificationsEnabled, profiles.length]);

  const hideSplashOnce = useCallback(() => {
    if (splashHiddenRef.current) return;
    splashHiddenRef.current = true;
    markStartup('firstRender');
    SplashScreen.hideAsync()
      .catch(() => {})
      .finally(() => {
        markStartup('splashHidden');
        logStartupSummary();
      });
  }, []);

  // Safety net in case onLayout does not fire (e.g. headless/web environments).
  useEffect(() => {
    if (!loaded) return;
    const timer = setTimeout(hideSplashOnce, 500);
    return () => clearTimeout(timer);
  }, [loaded, hideSplashOnce]);

  const activeProfile = useMemo<ServerProfile | null>(() => {
    if (profiles.length === 0) return null;
    return profiles.find((p) => p.id === activeProfileId) ?? profiles[0] ?? null;
  }, [profiles, activeProfileId]);

  const config = useMemo<ServerConfig | null>(() => {
    if (!activeProfile || (activeProfile.deviceId && !resolvedUrl)) return null;
    return {
      ...activeProfile,
      url: resolvedUrl || activeProfile.url,
    };
  }, [activeProfile, resolvedUrl]);

  const currentProfileId = activeProfile?.id ?? null;
  const hasConfig = Boolean(config);
  const activeWindowKey =
    route === 'terminal' && selected
      ? getWindowTrackingKey(selected.socket, selected.window.id)
      : null;
  const isSessionsVisible =
    route === 'sessions' || (route === 'terminal' && (!config || !activeProfile || !selected));

  useLayoutEffect(() => {
    profilesRef.current = profiles;
    activeProfileIdRef.current = currentProfileId;
    activeWindowKeyRef.current = activeWindowKey;
    notificationsEnabledRef.current = notificationsEnabled;
    configRef.current = config;
  }, [profiles, currentProfileId, activeWindowKey, notificationsEnabled, config]);

  const dismissCompletionAlert = useCallback(() => {
    setCompletionAlert(null);
    if (completionTimerRef.current) {
      clearTimeout(completionTimerRef.current);
      completionTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      if (completionTimerRef.current) {
        clearTimeout(completionTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    prevRunningRef.current = null;
    setSessionWindows([]);
    setPendingInitialCommand(null);
    dismissCompletionAlert();
  }, [currentProfileId, dismissCompletionAlert]);

  useEffect(() => {
    if (activeWindowKey && completionAlert?.key === activeWindowKey) {
      dismissCompletionAlert();
    }
  }, [activeWindowKey, completionAlert?.key, dismissCompletionAlert]);

  const ingestSessionsSnapshot = useCallback(
    (profileId: string, instances: KittyInstance[]) => {
      if (!profileId || profileId !== activeProfileIdRef.current) return;
      markStartup('firstSessions');
      logStartupSummary();
      setSessionWindows(flattenSessionWindows(instances));
      const { nextRunning, completed } = detectCompletedWindows(
        prevRunningRef.current,
        instances,
        activeWindowKeyRef.current
      );
      prevRunningRef.current = nextRunning;
      if (completed.length === 0) return;

      if (Platform.OS !== 'web') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      }
      if (notificationsEnabledRef.current) {
        const { notifyAgentCompleted } = getNotifications();
        for (const item of completed) {
          void notifyAgentCompleted(item.title, item.selected, profileId);
        }
      }
      const latest = completed[0];
      setCompletionAlert({ ...latest, profileId });
      if (completionTimerRef.current) {
        clearTimeout(completionTimerRef.current);
      }
      completionTimerRef.current = setTimeout(() => {
        setCompletionAlert(null);
        completionTimerRef.current = null;
      }, 8000);
    },
    []
  );

  const handleSessionsSnapshot = useCallback(
    (instances: KittyInstance[]) => {
      const profileId = activeProfileIdRef.current;
      if (profileId) ingestSessionsSnapshot(profileId, instances);
    },
    [ingestSessionsSnapshot]
  );

  // Monitor background session completions while viewing TerminalScreen or SettingsScreen.
  useEffect(() => {
    if (!loaded || !currentProfileId || !hasConfig || isSessionsVisible) return;
    let cancelled = false;
    let inFlight = false;

    const poll = async () => {
      if (cancelled || inFlight || AppState.currentState !== 'active') return;
      const currentConfig = configRef.current;
      if (!currentConfig) return;
      inFlight = true;
      try {
        const res = await fetchSessions(currentConfig, { preview: false });
        if (cancelled) return;
        ingestSessionsSnapshot(currentProfileId, res.instances || []);
      } catch {
        // Keep last known status and retry on the next tick.
      } finally {
        inFlight = false;
      }
    };

    if (prevRunningRef.current === null) {
      void poll();
    }
    const timer = setInterval(() => {
      void poll();
    }, 5000);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void poll();
    });
    return () => {
      cancelled = true;
      clearInterval(timer);
      sub.remove();
    };
  }, [loaded, currentProfileId, hasConfig, isSessionsVisible, ingestSessionsSnapshot]);

  // Keep the server list up to date even in Settings. Pause for open drafts.
  // Skip immediate re-probing when the active profile was just resolved on cold start or switch.
  useEffect(() => {
    if (!loaded || !activeProfile || editingProfile || !profiles.some(p => p.deviceId)) return;
    let cancelled = false;
    let busy = false;
    const sync = async () => {
      if (busy || cancelled || profileWrite.current || AppState.currentState !== 'active') return;
      const recentlyResolved =
        Date.now() - (lastResolvedAtRef.current.get(activeProfile.id) ?? 0) < RECENT_RESOLVE_SKIP_MS;
      const hasInactiveRemotes = profiles.some(
        (p) => p.id !== activeProfile.id && p.deviceId && p.remoteUrls?.length
      );
      if (recentlyResolved && !hasInactiveRemotes) return;

      busy = true;
      const seq = resolveSeqRef.current;
      const current = () => !cancelled && seq === resolveSeqRef.current;
      try {
        const next = await refreshPairedProfiles(
          profiles,
          activeProfile.id,
          (result) => {
            if (!current()) return;
            if (route === 'terminal') {
              if (result.route === 'lan') terminalLan.current?.(result);
            } else {
              handleRouteResolved(result.url, result.route, result.latencyMs);
            }
          },
          { skipActive: recentlyResolved }
        );
        if (!current() || next === profiles) return;
        await persistProfiles(next, activeProfile.id);
        if (seq === resolveSeqRef.current) setProfiles(next);
      } catch {
        // Keep the last saved addresses if persistence fails. Retry next tick.
      } finally {
        busy = false;
      }
    };
    const activeRecentlyResolved =
      Date.now() - (lastResolvedAtRef.current.get(activeProfile.id) ?? 0) < RECENT_RESOLVE_SKIP_MS;
    if (!activeRecentlyResolved && !resolvingRoute) {
      void sync();
    }
    const timer = setInterval(() => {
      void sync();
    }, 30000);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void sync();
    });
    return () => {
      cancelled = true;
      clearInterval(timer);
      sub.remove();
    };
  }, [activeProfile, editingProfile, loaded, profiles, resolvingRoute, route, handleRouteResolved, persistProfiles]);

  const handleSaveProfiles = useCallback(
    async (nextProfiles: ServerProfile[], nextActiveId: string | null, tested?: ResolvedEndpoint | null) => {
      resolveSeqRef.current++;
      await persistProfiles(nextProfiles, nextActiveId);
      const resolvedActiveId =
        nextActiveId && nextProfiles.some((p) => p.id === nextActiveId)
          ? nextActiveId
          : nextProfiles[0]?.id ?? null;
      const nextActive =
        nextProfiles.find((p) => p.id === resolvedActiveId) ?? nextProfiles[0] ?? null;
      for (const profile of profiles) {
        const next = nextProfiles.find((item) => item.id === profile.id);
        const sameDevice = profile.deviceId && next?.deviceId === profile.deviceId;
        if (!next || next.token !== profile.token || (!sameDevice && (next.url !== profile.url ||
            next.remoteUrl !== profile.remoteUrl ||
            JSON.stringify(next.localUrls) !== JSON.stringify(profile.localUrls)))) {
          promptDrafts.clearProfile(profile.id);
          if (!next) deleteLastRouteHint(profile.id);
        }
      }
      setProfiles(nextProfiles);
      if (nextActive === activeProfile && tested === undefined) return;
      // A null result means the QR was saved offline. Wait for the signed
      // discovery loop before exposing a connection to any API consumer.
      setResolvingRoute(false);
      setResolvedUrl(tested?.url ?? null);
      setActiveRoute(tested?.route ?? null);
      setActiveLatencyMs(tested?.latencyMs ?? null);
      if (nextActive && tested?.url) {
        lastResolvedAtRef.current.set(nextActive.id, Date.now());
        saveLastRouteHint(nextActive.id, tested.route, tested.url);
      }
      if (resolvedActiveId !== activeProfileId) {
        setSelectedOsWindowKey(null);
      }
      setActiveProfileId(resolvedActiveId);
      if (tested === undefined) await resolveForProfile(nextActive);
    },
    [activeProfile, activeProfileId, profiles, resolveForProfile, persistProfiles]
  );

  const handleSwitchProfile = useCallback(
    async (profileId: string, window?: SelectedWindow) => {
      const target = profiles.find((p) => p.id === profileId);
      if (!target) return;
      const seq = ++resolveSeqRef.current;
      await persistProfiles(profiles, profileId);
      if (seq !== resolveSeqRef.current) return;
      if (profileId !== activeProfileId) {
        setSelectedOsWindowKey(null);
      }
      setResolvingRoute(true);
      setResolvedUrl(null);
      setActiveRoute(null);
      setActiveLatencyMs(null);
      setActiveProfileId(profileId);
      const pending = resolveForProfile(target);
      const resolving = resolveSeqRef.current;
      const result = await pending;
      if (window && resolving === resolveSeqRef.current && (result || !target.deviceId)) {
        setSelected(window);
        setRoute('terminal');
      }
    },
    [activeProfileId, profiles, resolveForProfile, persistProfiles]
  );

  useEffect(() => {
    if (!loaded || !tap) return;
    const target = notificationProfile(tap, profiles);
    setTap(null);
    setRoute('sessions');
    if (!target) return;
    if (target === activeProfileId) {
      if (config) {
        setSelected(tap.selected);
        setRoute('terminal');
      }
      return;
    }
    void handleSwitchProfile(target, tap.selected).catch(() => {});
  }, [loaded, tap, profiles, activeProfileId, config, handleSwitchProfile]);

  const handleChangeHomeLayout = useCallback((mode: HomeLayoutMode) => {
    setHomeLayout(mode);
    void saveHomeLayout(mode).catch(() => {});
  }, []);

  const handleChangeDisplayMode = useCallback((mode: SessionDisplayMode) => {
    setDisplayMode(mode);
    void saveSessionDisplayMode(mode).catch(() => {});
  }, []);

  const handleChangeAppThemePreset = useCallback((preset: AppThemePreset) => {
    setAppThemePreset(preset);
    void saveAppThemePreset(preset).catch(() => {});
  }, []);

  const handleChangeAppLanguage = useCallback((lang: AppLanguage) => {
    setAppLanguage(lang);
    setGlobalResolvedLanguage(resolveLanguage(lang));
    void saveAppLanguage(lang).catch(() => {});
  }, []);

  const handleChangeTerminalTheme = useCallback((next: TerminalThemeId) => {
    setTerminalTheme(next);
    void saveTerminalTheme(next).catch(() => {});
  }, []);

  const handleChangeTerminalFontSize = useCallback((next: number) => {
    const clamped = Math.max(
      MIN_TERMINAL_FONT_SIZE,
      Math.min(MAX_TERMINAL_FONT_SIZE, Math.round(next))
    );
    setTerminalFontSize(clamped);
    void saveTerminalFontSize(clamped).catch(() => {});
  }, []);

  const handleToggleKeepAwake = useCallback((enabled: boolean) => {
    setKeepAwake(enabled);
    void saveKeepAwake(enabled).catch(() => {});
  }, []);

  const handleToggleVoiceFirst = useCallback((enabled: boolean) => {
    setVoiceFirst(enabled);
    void saveVoiceFirst(enabled).catch(() => {});
  }, []);

  const handleToggleNotifications = useCallback((enabled: boolean) => {
    setNotificationsEnabled(enabled);
    void saveNotificationsEnabled(enabled).catch(() => {});
    if (enabled) {
      const notifications = getNotifications();
      notifications.initNotifications();
      void notifications.ensureNotificationPermission(true);
    }
  }, []);

  const handleChangeShortcuts = useCallback((next: ShortcutItem[]) => {
    setShortcuts(next);
    void saveShortcuts(next).catch(() => {});
  }, []);

  const handleResetShortcuts = useCallback(() => {
    const defaults = cloneDefaultShortcuts();
    setShortcuts(defaults);
    void resetShortcuts().catch(() => {});
  }, []);

  const openShortcutsManager = useCallback((from: 'settings' | 'terminal') => {
    setShortcutsReturnTo(from);
    setRoute('shortcuts');
  }, []);

  const handleKittyColorsUpdate = useCallback((colors: TerminalThemeColors) => {
    const serialized = JSON.stringify(colors);
    if (serialized === lastColorsJsonRef.current) return;
    lastColorsJsonRef.current = serialized;
    setKittyColors(colors);
    void saveCachedKittyColors(colors).catch(() => {});
  }, []);

  // Defer /api/theme fetch until entering Terminal/Settings or idle on SessionsScreen,
  // so it does not compete with the initial /api/sessions request on cold start.
  useEffect(() => {
    if (!config) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const run = () => {
      if (cancelled) return;
      fetchServerTheme(config)
        .then((colors) => {
          if (cancelled || !colors) return;
          handleKittyColorsUpdate(colors);
        })
        .catch(() => {});
    };
    if (route === 'terminal' || route === 'settings') {
      run();
    } else {
      timer = setTimeout(run, 1500);
    }
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [config, route, handleKittyColorsUpdate]);

  const palette = useMemo(() => getPresetPalette(appThemePreset), [appThemePreset]);

  const i18nValue = useMemo(
    () => ({
      language: appLanguage,
      resolvedLanguage,
      setLanguage: handleChangeAppLanguage,
      t,
    }),
    [appLanguage, resolvedLanguage, handleChangeAppLanguage, t]
  );

  if (!loaded) {
    return null;
  }

  const SettingsScreenComponent = route === 'settings' ? getSettingsScreen() : null;
  const ShortcutsScreenComponent = route === 'shortcuts' ? getShortcutsScreen() : null;
  const TerminalScreenComponent =
    route === 'terminal' && config && activeProfile && selected ? getTerminalScreen() : null;

  return (
    <I18nContext.Provider value={i18nValue}>
    <AppThemeContext.Provider value={palette}>
      <SafeAreaProvider>
        <SafeAreaView
          style={[styles.safe, { backgroundColor: palette.bg }]}
          edges={['top', 'bottom']}
          onLayout={hideSplashOnce}
        >
          <StatusBar style={palette.isDark ? 'light' : 'dark'} />
          <DevProvider
            config={config}
            profile={activeProfile?.id}
            active={route === 'terminal' || route === 'settings'}
          >
          {completionAlert && completionAlert.profileId === activeProfile?.id && (
            <RackAlertBanner
              variant="bar"
              tone="success"
              code="DONE"
              pulse
              message={t('sessions.completedBanner', { title: completionAlert.title })}
              onPress={() => {
                const target = completionAlert.selected;
                dismissCompletionAlert();
                if (config) {
                  setPendingInitialCommand(null);
                  setSelected(target);
                  setRoute('terminal');
                }
              }}
              onDismiss={dismissCompletionAlert}
            />
          )}
          {SettingsScreenComponent && (
            <SettingsScreenComponent
              connection={config}
              profiles={profiles}
              activeProfileId={activeProfile?.id ?? null}
              onSaveProfiles={handleSaveProfiles}
              onEditingChange={setEditingProfile}
              homeLayout={homeLayout}
              onChangeHomeLayout={handleChangeHomeLayout}
              displayMode={displayMode}
              onChangeDisplayMode={handleChangeDisplayMode}
              appThemePreset={appThemePreset}
              onChangeAppThemePreset={handleChangeAppThemePreset}
              terminalTheme={terminalTheme}
              onChangeTerminalTheme={handleChangeTerminalTheme}
              terminalFontSize={terminalFontSize}
              onChangeTerminalFontSize={handleChangeTerminalFontSize}
              keepAwake={keepAwake}
              onToggleKeepAwake={handleToggleKeepAwake}
              voiceFirst={voiceFirst}
              onToggleVoiceFirst={handleToggleVoiceFirst}
              notificationsEnabled={notificationsEnabled}
              onToggleNotifications={handleToggleNotifications}
              shortcutCount={shortcuts.filter((item) => item.enabled !== false).length}
              onOpenShortcuts={() => openShortcutsManager('settings')}
              kittyColors={kittyColors}
              onBack={() => setRoute('sessions')}
            />
          )}

          {ShortcutsScreenComponent && (
            <ShortcutsScreenComponent
              shortcuts={shortcuts}
              onChangeShortcuts={handleChangeShortcuts}
              onResetShortcuts={handleResetShortcuts}
              onBack={() => setRoute(shortcutsReturnTo)}
            />
          )}

          {TerminalScreenComponent && config && activeProfile && selected && (
            <TerminalScreenComponent
              key={activeProfile.id}
              profileId={activeProfile.id}
              config={config}
              terminalLan={terminalLan}
              onRouteResolved={handleRouteResolved}
              selected={selected}
              sessionWindows={sessionWindows}
              terminalTheme={terminalTheme}
              fontSize={terminalFontSize}
              voiceFirst={voiceFirst}
              onChangeFontSize={handleChangeTerminalFontSize}
              keepAwake={keepAwake}
              notificationsEnabled={notificationsEnabled}
              shortcuts={shortcuts}
              onManageShortcuts={() => openShortcutsManager('terminal')}
              onKittyColorsUpdate={handleKittyColorsUpdate}
              initialCommand={
                pendingInitialCommand &&
                pendingInitialCommand.key === draftKey(activeProfile.id, selected.socket, selected.window)
                  ? pendingInitialCommand.command
                  : undefined
              }
              onConsumeInitialCommand={() => setPendingInitialCommand(null)}
              onBack={() => {
                setPendingInitialCommand(null);
                setRoute('sessions');
              }}
              onWindowClosed={() => {
                setPendingInitialCommand(null);
                setSelected(null);
                setRoute('sessions');
              }}
              onSelectWindow={(win) => {
                setPendingInitialCommand(null);
                setSelected(win);
              }}
            />
          )}

          {isSessionsVisible && (
            <SessionsScreen
              key={activeProfile?.id}
              config={config}
              resolvingRoute={resolvingRoute}
              activeRoute={activeRoute}
              activeLatencyMs={activeLatencyMs}
              onRouteResolved={handleRouteResolved}
              profiles={profiles}
              activeProfile={activeProfile}
              onSwitchProfile={handleSwitchProfile}
              homeLayout={homeLayout}
              displayMode={displayMode}
              onChangeDisplayMode={handleChangeDisplayMode}
              selectedOsWindowKey={selectedOsWindowKey}
              onSelectOsWindowKey={setSelectedOsWindowKey}
              onSessionsSnapshot={handleSessionsSnapshot}
              onSelectWindow={(win, initialCommand) => {
                setSelected(win);
                const cmd = initialCommand?.trim();
                setPendingInitialCommand(
                  cmd && activeProfile
                    ? { key: draftKey(activeProfile.id, win.socket, win.window), command: cmd }
                    : null
                );
                setRoute('terminal');
              }}
              onOpenSettings={() => setRoute('settings')}
            />
          )}
          </DevProvider>
        </SafeAreaView>
        <FeedbackHost />
      </SafeAreaProvider>
    </AppThemeContext.Provider>
    </I18nContext.Provider>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: '#0d1117',
  },
});
