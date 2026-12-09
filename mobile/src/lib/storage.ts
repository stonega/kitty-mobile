import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import type { ServerConfig } from '../types/kitty';

const KEY_URL = 'kitty_mobile_server_url';
const KEY_TOKEN = 'kitty_mobile_server_token';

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

export async function loadServerConfig(): Promise<ServerConfig | null> {
  const [url, token] = await Promise.all([getItem(KEY_URL), getItem(KEY_TOKEN)]);
  if (!url) return null;
  return { url, token: token ?? '' };
}

export async function saveServerConfig(cfg: ServerConfig): Promise<void> {
  const normalizedUrl = cfg.url.trim().replace(/\/+$/, '');
  await Promise.all([
    setItem(KEY_URL, normalizedUrl),
    setItem(KEY_TOKEN, cfg.token.trim()),
  ]);
}
