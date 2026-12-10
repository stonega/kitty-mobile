import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Platform, StyleSheet, ToastAndroid } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { fetchServerTheme, resolveBestEndpoint } from './src/lib/api';
import { AppThemeContext, DEFAULT_PALETTE, deriveAppPalette } from './src/lib/appTheme';
import {
  loadAppThemeSync,
  loadCachedKittyColors,
  loadHomeLayout,
  loadServerProfiles,
  loadSessionDisplayMode,
  saveAppThemeSync,
  saveCachedKittyColors,
  saveHomeLayout,
  saveServerProfiles,
  saveSessionDisplayMode,
} from './src/lib/storage';
import { SessionsScreen } from './src/screens/SessionsScreen';
import { TerminalScreen } from './src/screens/TerminalScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import type {
  HomeLayoutMode,
  RouteType,
  SelectedWindow,
  ServerConfig,
  ServerProfile,
  SessionDisplayMode,
  TerminalThemeColors,
} from './src/types/kitty';

type Route = 'sessions' | 'terminal' | 'settings';

export default function App() {
  const [profiles, setProfiles] = useState<ServerProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);
  const [activeRoute, setActiveRoute] = useState<RouteType | null>(null);
  const [activeLatencyMs, setActiveLatencyMs] = useState<number | null>(null);
  const [homeLayout, setHomeLayout] = useState<HomeLayoutMode>('tabs');
  const [displayMode, setDisplayMode] = useState<SessionDisplayMode>('list');
  const [appThemeSync, setAppThemeSync] = useState<boolean>(true);
  const [kittyColors, setKittyColors] = useState<TerminalThemeColors | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [route, setRoute] = useState<Route>('sessions');
  const [selected, setSelected] = useState<SelectedWindow | null>(null);
  const lastBackPressRef = useRef<number>(0);
  const resolveSeqRef = useRef(0);
  const lastColorsJsonRef = useRef<string>('');

  const resolveForProfile = useCallback(async (profile: ServerProfile | null) => {
    const seq = ++resolveSeqRef.current;
    if (!profile) {
      setResolvedUrl(null);
      setActiveRoute(null);
      setActiveLatencyMs(null);
      return null;
    }
    const res = await resolveBestEndpoint(profile);
    if (seq === resolveSeqRef.current) {
      setResolvedUrl(res.url);
      setActiveRoute(res.route);
      setActiveLatencyMs(typeof res.latencyMs === 'number' ? res.latencyMs : null);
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

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (route !== 'sessions') {
        setRoute('sessions');
        return true;
      }
      const now = Date.now();
      if (now - lastBackPressRef.current < 2000) {
        return false;
      }
      lastBackPressRef.current = now;
      ToastAndroid.show('再按一次退出 Kitty Mobile', ToastAndroid.SHORT);
      return true;
    });
    return () => sub.remove();
  }, [route]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      loadServerProfiles(),
      loadHomeLayout(),
      loadSessionDisplayMode(),
      loadAppThemeSync(),
      loadCachedKittyColors(),
    ])
      .then(
        async ([
          { profiles: savedProfiles, activeId },
          savedLayout,
          savedDisplay,
          savedThemeSync,
          cachedColors,
        ]) => {
          if (cancelled) return;
          setProfiles(savedProfiles);
          setActiveProfileId(activeId);
          setHomeLayout(savedLayout);
          setDisplayMode(savedDisplay);
          setAppThemeSync(savedThemeSync);
          if (cachedColors) {
            lastColorsJsonRef.current = JSON.stringify(cachedColors);
            setKittyColors(cachedColors);
          }
          const initialActive =
            savedProfiles.find((p) => p.id === activeId) ?? savedProfiles[0] ?? null;
          await resolveForProfile(initialActive);
        }
      )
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
    if (!activeProfile) return null;
    return {
      url: resolvedUrl || activeProfile.url,
      token: activeProfile.token,
      ...(activeProfile.localUrl ? { localUrl: activeProfile.localUrl } : {}),
      ...(activeProfile.remoteUrl ? { remoteUrl: activeProfile.remoteUrl } : {}),
    };
  }, [activeProfile, resolvedUrl]);

  const handleSaveProfiles = useCallback(
    async (nextProfiles: ServerProfile[], nextActiveId: string | null) => {
      await saveServerProfiles(nextProfiles, nextActiveId);
      const resolvedActiveId =
        nextActiveId && nextProfiles.some((p) => p.id === nextActiveId)
          ? nextActiveId
          : nextProfiles[0]?.id ?? null;
      const nextActive =
        nextProfiles.find((p) => p.id === resolvedActiveId) ?? nextProfiles[0] ?? null;
      setProfiles(nextProfiles);
      setActiveProfileId(resolvedActiveId);
      await resolveForProfile(nextActive);
    },
    [resolveForProfile]
  );

  const handleSwitchProfile = useCallback(
    async (profileId: string) => {
      const target = profiles.find((p) => p.id === profileId);
      if (!target) return;
      await saveServerProfiles(profiles, profileId);
      setActiveProfileId(profileId);
      await resolveForProfile(target);
    },
    [profiles, resolveForProfile]
  );

  const handleChangeHomeLayout = useCallback((mode: HomeLayoutMode) => {
    setHomeLayout(mode);
    void saveHomeLayout(mode).catch(() => {});
  }, []);

  const handleChangeDisplayMode = useCallback((mode: SessionDisplayMode) => {
    setDisplayMode(mode);
    void saveSessionDisplayMode(mode).catch(() => {});
  }, []);

  const handleToggleAppThemeSync = useCallback((enabled: boolean) => {
    setAppThemeSync(enabled);
    void saveAppThemeSync(enabled).catch(() => {});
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

  const palette = useMemo(
    () => (appThemeSync ? deriveAppPalette(kittyColors) : DEFAULT_PALETTE),
    [appThemeSync, kittyColors]
  );

  if (!loaded) {
    return null;
  }

  return (
    <AppThemeContext.Provider value={palette}>
      <SafeAreaProvider>
        <SafeAreaView style={[styles.safe, { backgroundColor: palette.bg }]} edges={['top', 'bottom']}>
          <StatusBar style={palette.isDark ? 'light' : 'dark'} />
          {route === 'settings' && (
            <SettingsScreen
              profiles={profiles}
              activeProfileId={activeProfile?.id ?? null}
              onSaveProfiles={handleSaveProfiles}
              homeLayout={homeLayout}
              onChangeHomeLayout={handleChangeHomeLayout}
              displayMode={displayMode}
              onChangeDisplayMode={handleChangeDisplayMode}
              appThemeSync={appThemeSync}
              onToggleAppThemeSync={handleToggleAppThemeSync}
              kittyColors={kittyColors}
              onBack={() => setRoute('sessions')}
            />
          )}

          {route === 'terminal' && config && selected && (
            <TerminalScreen
              config={config}
              activeRoute={activeRoute}
              onRouteResolved={handleRouteResolved}
              selected={selected}
              onKittyColorsUpdate={handleKittyColorsUpdate}
              onBack={() => setRoute('sessions')}
              onSelectWindow={(win) => setSelected(win)}
            />
          )}

          {route === 'sessions' && (
            <SessionsScreen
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
              onSelectWindow={(win) => {
                setSelected(win);
                setRoute('terminal');
              }}
              onOpenSettings={() => setRoute('settings')}
            />
          )}
        </SafeAreaView>
      </SafeAreaProvider>
    </AppThemeContext.Provider>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: '#0d1117',
  },
});
