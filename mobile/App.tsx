import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, BackHandler, Platform, StyleSheet, ToastAndroid } from 'react-native';
import * as Haptics from 'expo-haptics';
import { DevProvider } from './src/components/DevPreviews';
import { RackAlertBanner } from './src/components/RackAlertBanner';
import { cleanPreviewCopies } from './src/lib/preview/transfers';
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
import { refreshPairedProfiles } from './src/lib/deviceRoutes';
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
  ensureNotificationPermission,
  initNotifications,
  notifyAgentCompleted,
  subscribeNotificationTap,
} from './src/lib/notifications';
import {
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
  saveServerProfiles,
  saveSessionDisplayMode,
} from './src/lib/storage';
import { SessionsScreen } from './src/screens/SessionsScreen';
import { TerminalScreen } from './src/screens/TerminalScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { ShortcutsScreen } from './src/screens/ShortcutsScreen';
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

type Route = 'sessions' | 'terminal' | 'settings' | 'shortcuts';

export default function App() {
  useEffect(cleanPreviewCopies, []);
  const [profiles, setProfiles] = useState<ServerProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);
  const [activeRoute, setActiveRoute] = useState<RouteType | null>(null);
  const [activeLatencyMs, setActiveLatencyMs] = useState<number | null>(null);
  const [homeLayout, setHomeLayout] = useState<HomeLayoutMode>('tabs');
  const [displayMode, setDisplayMode] = useState<SessionDisplayMode>('list');
  const [appThemePreset, setAppThemePreset] = useState<AppThemePreset>('rack-cyan');
  const [appLanguage, setAppLanguage] = useState<AppLanguage>('auto');
  const [terminalTheme, setTerminalTheme] = useState<TerminalThemeId>('kitty-sync');
  const [terminalFontSize, setTerminalFontSize] = useState<number>(DEFAULT_TERMINAL_FONT_SIZE);
  const [keepAwake, setKeepAwake] = useState<boolean>(false);
  const [voiceFirst, setVoiceFirst] = useState(false);
  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean>(true);
  const [shortcuts, setShortcuts] = useState<ShortcutItem[]>(() => cloneDefaultShortcuts());
  const [kittyColors, setKittyColors] = useState<TerminalThemeColors | null>(null);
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
  const terminalLan = useRef<((result: ResolvedEndpoint) => void) | null>(null);
  const profileWrite = useRef<Promise<void> | null>(null);
  const lastColorsJsonRef = useRef<string>('');
  const prevRunningRef = useRef<Map<string, boolean> | null>(null);
  const completionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeProfileIdRef = useRef<string | null>(null);
  const activeWindowKeyRef = useRef<string | null>(null);
  const notificationsEnabledRef = useRef<boolean>(true);
  const configRef = useRef<ServerConfig | null>(null);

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
      setResolvedUrl(null);
      setActiveRoute(null);
      setActiveLatencyMs(null);
      return null;
    }
    const res = await resolveBestEndpoint(profile).catch(() => null);
    if (seq === resolveSeqRef.current) {
      setResolvedUrl(res?.url ?? null);
      setActiveRoute(res?.route ?? null);
      setActiveLatencyMs(res?.latencyMs ?? null);
    }
    return res;
  }, []);

  const handleRouteResolved = useCallback(
    (url: string, nextRoute: RouteType, latencyMs?: number | null) => {
      setResolvedUrl(url);
      setActiveRoute(nextRoute);
      if (latencyMs !== undefined) {
        setActiveLatencyMs(latencyMs);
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
      ToastAndroid.show(t('common.exitToast'), ToastAndroid.SHORT);
      return true;
    });
    return () => sub.remove();
  }, [route, shortcutsReturnTo, t]);

  useEffect(() => {
    initNotifications();
    return subscribeNotificationTap(setTap);
  }, []);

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

    Promise.allSettled([
      loadServerProfiles(),
      loadHomeLayout(),
      loadSessionDisplayMode(),
      loadAppThemePreset(),
      loadAppLanguage(),
      loadTerminalTheme(),
      loadTerminalFontSize(),
      loadKeepAwake(),
      loadVoiceFirst(),
      loadNotificationsEnabled(),
      loadShortcuts(),
      loadCachedKittyColors(),
    ])
      .then(
        async ([
          profilesResult,
          layoutResult,
          displayResult,
          themePresetResult,
          languageResult,
          terminalThemeResult,
          fontSizeResult,
          keepAwakeResult,
          voiceFirstResult,
          notificationsResult,
          shortcutsResult,
          cachedColorsResult,
        ]) => {
          if (cancelled) return;
          const { profiles: savedProfiles, activeId } = readSettled(
            profilesResult,
            () => ({ profiles: [] as ServerProfile[], activeId: null as string | null }),
            'server profiles'
          );
          const savedLayout = readSettled(layoutResult, () => 'tabs' as HomeLayoutMode, 'home layout');
          const savedDisplay = readSettled(displayResult, () => 'list' as SessionDisplayMode, 'session display mode');
          const savedThemePreset = readSettled(themePresetResult, () => 'rack-cyan' as AppThemePreset, 'app theme');
          const savedLanguage = readSettled(languageResult, () => 'auto' as AppLanguage, 'app language');
          const savedTerminalTheme = readSettled(terminalThemeResult, () => 'kitty-sync' as TerminalThemeId, 'terminal theme');
          const savedFontSize = readSettled(fontSizeResult, () => DEFAULT_TERMINAL_FONT_SIZE, 'terminal font size');
          const savedKeepAwake = readSettled(keepAwakeResult, () => false, 'keep awake');
          const savedVoiceFirst = readSettled(voiceFirstResult, () => false, 'voice first');
          const savedNotifications = readSettled(notificationsResult, () => true, 'notifications');
          const savedShortcuts = readSettled(shortcutsResult, () => cloneDefaultShortcuts(), 'shortcuts');
          const cachedColors = readSettled(cachedColorsResult, () => null as TerminalThemeColors | null, 'cached kitty colors');

          setProfiles(savedProfiles);
          setActiveProfileId(activeId);
          setHomeLayout(savedLayout);
          setDisplayMode(savedDisplay);
          setAppThemePreset(savedThemePreset);
          setAppLanguage(savedLanguage);
          setGlobalResolvedLanguage(resolveLanguage(savedLanguage));
          setTerminalTheme(savedTerminalTheme);
          setTerminalFontSize(savedFontSize);
          setKeepAwake(savedKeepAwake);
          setVoiceFirst(savedVoiceFirst);
          setNotificationsEnabled(savedNotifications);
          setShortcuts(savedShortcuts);
          if (savedNotifications) {
            void ensureNotificationPermission(true);
          }
          if (cachedColors) {
            lastColorsJsonRef.current = JSON.stringify(cachedColors);
            setKittyColors(cachedColors);
          }
          const initialActive =
            savedProfiles.find((p) => p.id === activeId) ?? savedProfiles[0] ?? null;
          await resolveForProfile(initialActive);
        }
      )
      .catch((error) => {
        console.warn('Failed to initialize app state', error);
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [resolveForProfile]);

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
    activeProfileIdRef.current = currentProfileId;
    activeWindowKeyRef.current = activeWindowKey;
    notificationsEnabledRef.current = notificationsEnabled;
    configRef.current = config;
  }, [currentProfileId, activeWindowKey, notificationsEnabled, config]);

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
  useEffect(() => {
    if (!loaded || !activeProfile || editingProfile || !profiles.some(p => p.deviceId)) return;
    let cancelled = false;
    let busy = false;
    const sync = async () => {
      if (busy || cancelled || profileWrite.current || AppState.currentState !== 'active') return;
      busy = true;
      const seq = resolveSeqRef.current;
      const current = () => !cancelled && seq === resolveSeqRef.current;
      try {
        const next = await refreshPairedProfiles(profiles, activeProfile.id, result => {
          if (!current()) return;
          if (route === 'terminal') {
            if (result.route === 'lan') terminalLan.current?.(result);
          } else {
            handleRouteResolved(result.url, result.route, result.latencyMs);
          }
        });
        if (!current() || next === profiles) return;
        await persistProfiles(next, activeProfile.id);
        if (seq === resolveSeqRef.current) setProfiles(next);
      } catch {
        // Keep the last saved addresses if persistence fails. Retry next tick.
      } finally {
        busy = false;
      }
    };
    void sync();
    const timer = setInterval(sync, 30000);
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') void sync();
    });
    return () => { cancelled = true; clearInterval(timer); sub.remove(); };
  }, [activeProfile, editingProfile, loaded, profiles, route, handleRouteResolved, persistProfiles]);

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
        }
      }
      setProfiles(nextProfiles);
      if (nextActive === activeProfile && tested === undefined) return;
      // A null result means the QR was saved offline. Wait for the signed
      // discovery loop before exposing a connection to any API consumer.
      setResolvedUrl(tested?.url ?? null);
      setActiveRoute(tested?.route ?? null);
      setActiveLatencyMs(tested?.latencyMs ?? null);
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
      initNotifications();
      void ensureNotificationPermission(true);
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

  useEffect(() => {
    if (!config) return;
    let cancelled = false;
    fetchServerTheme(config)
      .then((colors) => {
        if (cancelled || !colors) return;
        handleKittyColorsUpdate(colors);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [config, handleKittyColorsUpdate]);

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

  return (
    <I18nContext.Provider value={i18nValue}>
    <AppThemeContext.Provider value={palette}>
      <SafeAreaProvider>
        <SafeAreaView style={[styles.safe, { backgroundColor: palette.bg }]} edges={['top', 'bottom']}>
          <StatusBar style={palette.isDark ? 'light' : 'dark'} />
          <DevProvider config={config} profile={activeProfile?.id}>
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
          {route === 'settings' && (
            <SettingsScreen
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

          {route === 'shortcuts' && (
            <ShortcutsScreen
              shortcuts={shortcuts}
              onChangeShortcuts={handleChangeShortcuts}
              onResetShortcuts={handleResetShortcuts}
              onBack={() => setRoute(shortcutsReturnTo)}
            />
          )}

          {route === 'terminal' && config && activeProfile && selected && (
            <TerminalScreen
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
