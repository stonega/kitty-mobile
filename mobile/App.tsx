import React, { useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { loadServerConfig, saveServerConfig } from './src/lib/storage';
import { SessionsScreen } from './src/screens/SessionsScreen';
import { TerminalScreen } from './src/screens/TerminalScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import type { SelectedWindow, ServerConfig } from './src/types/kitty';

type Route = 'sessions' | 'terminal' | 'settings';

export default function App() {
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [route, setRoute] = useState<Route>('sessions');
  const [selected, setSelected] = useState<SelectedWindow | null>(null);

  useEffect(() => {
    loadServerConfig()
      .then((cfg) => {
        setConfig(cfg);
      })
      .finally(() => setLoaded(true));
  }, []);

  if (!loaded) {
    return null;
  }

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <StatusBar style="light" />
        {route === 'settings' && (
          <SettingsScreen
            initialConfig={config}
            onSave={async (next) => {
              await saveServerConfig(next);
              setConfig(next);
            }}
            onBack={() => setRoute('sessions')}
          />
        )}

        {route === 'terminal' && config && selected && (
          <TerminalScreen
            config={config}
            selected={selected}
            onBack={() => setRoute('sessions')}
          />
        )}

        {route === 'sessions' && (
          <SessionsScreen
            config={config}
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
