import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Platform, StyleSheet, ToastAndroid } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { loadServerProfiles, saveServerProfiles } from './src/lib/storage';
import { SessionsScreen } from './src/screens/SessionsScreen';
import { TerminalScreen } from './src/screens/TerminalScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import type { SelectedWindow, ServerConfig, ServerProfile } from './src/types/kitty';

type Route = 'sessions' | 'terminal' | 'settings';

export default function App() {
  const [profiles, setProfiles] = useState<ServerProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [route, setRoute] = useState<Route>('sessions');
  const [selected, setSelected] = useState<SelectedWindow | null>(null);
  const lastBackPressRef = useRef<number>(0);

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
    loadServerProfiles()
      .then(({ profiles: savedProfiles, activeId }) => {
        setProfiles(savedProfiles);
        setActiveProfileId(activeId);
      })
      .finally(() => setLoaded(true));
  }, []);

  const activeProfile = useMemo<ServerProfile | null>(() => {
    if (profiles.length === 0) return null;
    return profiles.find((p) => p.id === activeProfileId) ?? profiles[0] ?? null;
  }, [profiles, activeProfileId]);

  const config = useMemo<ServerConfig | null>(() => {
    if (!activeProfile) return null;
    return { url: activeProfile.url, token: activeProfile.token };
  }, [activeProfile]);

  const handleSaveProfiles = useCallback(
    async (nextProfiles: ServerProfile[], nextActiveId: string | null) => {
      await saveServerProfiles(nextProfiles, nextActiveId);
      const resolvedActiveId =
        nextActiveId && nextProfiles.some((p) => p.id === nextActiveId)
          ? nextActiveId
          : nextProfiles[0]?.id ?? null;
      setProfiles(nextProfiles);
      setActiveProfileId(resolvedActiveId);
    },
    []
  );

  const handleSwitchProfile = useCallback(
    async (profileId: string) => {
      if (!profiles.some((p) => p.id === profileId)) return;
      await saveServerProfiles(profiles, profileId);
      setActiveProfileId(profileId);
    },
    [profiles]
  );

  if (!loaded) {
    return null;
  }

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <StatusBar style="light" />
        {route === 'settings' && (
          <SettingsScreen
            profiles={profiles}
            activeProfileId={activeProfile?.id ?? null}
            onSaveProfiles={handleSaveProfiles}
            onBack={() => setRoute('sessions')}
          />
        )}

        {route === 'terminal' && config && selected && (
          <TerminalScreen
            config={config}
            selected={selected}
            onBack={() => setRoute('sessions')}
            onSelectWindow={(win) => setSelected(win)}
          />
        )}

        {route === 'sessions' && (
          <SessionsScreen
            config={config}
            profiles={profiles}
            activeProfile={activeProfile}
            onSwitchProfile={handleSwitchProfile}
            onSelectWindow={(win) => {
              setSelected(win);
              setRoute('terminal');
            }}
            onOpenSettings={() => setRoute('settings')}
          />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: '#0d1117',
  },
});
