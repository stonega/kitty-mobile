import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Linking, Modal, Platform, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { WebView, WebViewProps } from 'react-native-webview';
import { useAppTheme } from '../lib/appTheme';
import { confirmDialog, dismissActiveFeedback, showToast } from '../lib/feedback';
import { FeedbackHost } from './FeedbackHost';
import { useI18n } from '../lib/i18n';
import { androidDev, nativePreview } from '../lib/devNative';
import { expoTarget, isService, lanPreview, sameOrigin, trustedTransport, type DevService } from '../lib/development';
import { getDevDiscoverySync, loadDevDiscovery, saveDevDiscovery } from '../lib/storage';
import type { ServerConfig } from '../types/kitty';
import { DeviceControls } from './DeviceControls';

type BrowserComponent = React.ComponentType<WebViewProps & { ref?: React.Ref<WebView> }>;
let cachedBrowser: BrowserComponent | null = null;
function getBrowser(): BrowserComponent {
  if (!cachedBrowser) {
    cachedBrowser = (
      require('react-native-webview') as typeof import('react-native-webview')
    ).WebView as unknown as BrowserComponent;
  }
  return cachedBrowser;
}
type OpenPage = { url: string; port: number; service: DevService };
type Discovery = { services: DevService[]; adb: boolean; status: 'loading' | 'ready' | 'upgrade' | 'failed' };
type DevContext = Discovery & {
  config: ServerConfig | null;
  enabled: boolean;
  toggle: (value: boolean) => void;
  open: (service: DevService) => void;
  refresh: () => void;
};
const Dev = createContext<DevContext | null>(null);
const empty: Discovery = { services: [], adb: false, status: 'loading' };

export function DevProvider({ config, profile, active: pollingActive = true, children }: React.PropsWithChildren<{
  config: ServerConfig | null; profile?: string; active?: boolean;
}>) {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState<boolean | undefined>(() => getDevDiscoverySync());
  const [result, setResult] = useState(empty);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<OpenPage | null>(null);
  const generation = useRef(0);
  const base = config?.url?.replace(/\/+$/, '');
  const token = config?.token;
  const connection = useMemo(() => ({ profile, base, token }), [profile, base, token]);
  const [previous, setPrevious] = useState(connection);
  if (previous !== connection) {
    setPrevious(connection);
    setPage(null);
    setResult(empty);
  }

  useEffect(() => {
    if (!pollingActive || enabled !== undefined) return;
    void loadDevDiscovery().then(setEnabled, () => setEnabled(true));
  }, [pollingActive, enabled]);

  useEffect(() => () => {
    generation.current++;
    nativePreview?.closePreview(0);
    androidDev?.closeExpo();
    androidDev?.stopAdb();
  }, [connection]);

  useEffect(() => {
    if (!pollingActive || !base || !token || !enabled || !trustedTransport(base)) return;
    let timeout: ReturnType<typeof setTimeout>;
    let active = AppState.currentState !== 'background';
    let controller: AbortController | null = null;
    let losses = 0;
    async function poll() {
      if (!active) return;
      const current = new AbortController();
      controller = current;
      const timer = setTimeout(() => current.abort(), 7500);
      let wait = 3000;
      try {
        const res = await fetch(base + '/api/dev/services', {
          headers: { Authorization: 'Bearer ' + token }, signal: current.signal,
        });
        if (res.status === 404) {
          if (active && controller === current) setResult({ ...empty, status: 'upgrade' });
          wait = 60000;
          return;
        }
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (!Array.isArray(data.services)) throw new Error();
        if (!active || controller !== current) return;
        losses = 0;
        const next: Discovery = { status: 'ready', services: data.services.filter(isService), adb: data.adb === true };
        setResult(prev => JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
      } catch {
        if (!active || controller !== current) return;
        if (++losses > 1) setResult({ ...empty, status: 'failed' });
        wait = Math.min(15000, 3000 * losses);
      } finally {
        clearTimeout(timer);
        if (active && controller === current) timeout = setTimeout(poll, wait);
      }
    }
    const sub = AppState.addEventListener('change', state => {
      active = state === 'active';
      clearTimeout(timeout);
      controller?.abort();
      controller = null;
      if (active) void poll();
    });
    void poll();
    return () => { active = false; sub.remove(); clearTimeout(timeout); controller?.abort(); };
  }, [pollingActive, base, token, enabled, revision]);

  const context = useMemo<DevContext>(() => ({
    ...result, config, enabled: !!enabled,
    toggle(value) {
      setEnabled(value);
      if (!value) { generation.current++; setPage(null); setResult(empty); androidDev?.closeExpo(); }
      void saveDevDiscovery(value).catch(() => {});
    },
    refresh() { setRevision(r => r + 1); },
    async open(service) {
      if (!config || !base || !token) return;
      const id = ++generation.current;
      let metro = false;
      try {
        if (service.kind === 'expo') {
          const target = expoTarget(service, Platform.OS, base, !!androidDev);
          if (typeof target === 'string') {
            showToast({
              tone: 'warning',
              code: 'DEV',
              title: 'Expo',
              detail: t(target === 'unreachable' ? 'dev.expoTunnel' : 'dev.unsupported'),
              durationMs: 4500,
            });
            return;
          }
          if (target.tunnel && androidDev) {
            await androidDev.openPreview(base, token, service.id, service.port);
            metro = true;
          }
          if (generation.current !== id) {
            if (metro) androidDev?.closeExpo();
            return;
          }
          const launch = () => Linking.openURL(target.url).catch(() => {
            if (metro) androidDev?.closeExpo();
            showToast({
              tone: 'danger',
              code: 'DEV',
              title: 'Expo',
              detail: t('dev.expoMissing'),
              durationMs: 4500,
            });
          });
          if (target.tunnel) await launch();
          else {
            const confirmed = await confirmDialog({
              title: t('dev.open'),
              message: target.url,
              cancelLabel: t('common.cancel'),
              confirmLabel: t('common.launch'),
            });
            if (confirmed && generation.current === id) void launch();
          }
          return;
        }
        const port = nativePreview ? await nativePreview.openPreview(base, token, service.id, 0) : 0;
        if (generation.current !== id) { if (port) nativePreview?.closePreview(port); return; }
        const url = port ? 'http://127.0.0.1:' + port + service.path : lanPreview(base, service);
        if (!url) {
          showToast({
            tone: 'warning',
            code: 'DEV',
            title: t('dev.open'),
            detail: t('dev.native'),
            durationMs: 4500,
          });
          return;
        }
        setPage({ url, service, port });
      } catch {
        if (metro) androidDev?.closeExpo();
        if (generation.current === id) {
          showToast({
            tone: 'danger',
            code: 'DEV',
            title: t('dev.open'),
            detail: t(service.kind === 'expo' ? 'dev.expoPort' : 'dev.failed'),
            durationMs: 4500,
          });
        }
      }
    },
  }), [result, config, enabled, base, token, t]);

  return (
    <Dev.Provider value={context}>
      {children}
      {page && <PreviewWindow page={page} onClose={() => setPage(null)} />}
    </Dev.Provider>
  );
}

function PreviewWindow({ page, onClose }: { page: OpenPage; onClose: () => void }) {
  const Browser = getBrowser();
  const browser = useRef<WebView>(null);
  const { t } = useI18n();
  const p = useAppTheme();
  const [back, setBack] = useState(false);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  useEffect(() => () => { if (page.port) nativePreview?.closePreview(page.port); }, [page]);
  return (
    <Modal
      visible
      onRequestClose={() => {
        if (dismissActiveFeedback()) return;
        if (back) browser.current?.goBack();
        else onClose();
      }}
      animationType="slide"
    >
      <SafeAreaView style={{ flex: 1, backgroundColor: p.bg }}>
        <View style={[styles.bar, { backgroundColor: p.surface }]}>
          <Pressable hitSlop={8} accessibilityLabel={t('common.close')} onPress={onClose}>
            <Ionicons name="close" size={24} color={p.text} />
          </Pressable>
          <Text numberOfLines={1} style={{ flex: 1, fontWeight: '600', color: busy ? p.accent : p.text }}>
            {page.service.project} · :{page.service.port}
          </Text>
          <Pressable hitSlop={6} disabled={!back} accessibilityLabel={t('dev.back')} onPress={() => browser.current?.goBack()}>
            <Ionicons name="chevron-back" size={23} color={back ? p.text : p.textMuted} />
          </Pressable>
          <Pressable hitSlop={6} accessibilityLabel={t('dev.reload')} onPress={() => { setFailed(false); browser.current?.reload(); }}>
            <Ionicons name="refresh" size={21} color={p.accent} />
          </Pressable>
        </View>
        {failed && <Text style={{ padding: 14, color: p.warning }}>{t('dev.failed')}</Text>}
        <Browser
          ref={browser}
          source={{ uri: page.url }}
          style={{ flex: 1 }}
          incognito
          allowFileAccess={false}
          sharedCookiesEnabled={false}
          thirdPartyCookiesEnabled={false}
          javaScriptCanOpenWindowsAutomatically={false}
          originWhitelist={['*']}
          onOpenWindow={() => {}}
          onShouldStartLoadWithRequest={request => sameOrigin(request.url, page.url)}
          onNavigationStateChange={state => setBack(state.canGoBack)}
          onLoadStart={() => { setBusy(true); setFailed(false); }}
          onLoadEnd={() => setBusy(false)}
          onError={() => setFailed(true)}
        />
      </SafeAreaView>
      <FeedbackHost active />
    </Modal>
  );
}

export function useDevLinks(socket?: string, windowId?: number) {
  const context = useContext(Dev);
  const { t } = useI18n();
  if (!context) return [];
  const services = context.services.filter(s => !socket || (s.socket === socket && s.windowId === windowId));
  return services.map(service => {
    const expo = service.kind === 'expo';
    const name = expo ? (service.runtimes?.includes('expo') ? 'Expo Go' : 'Dev Build') : t('dev.open');
    const prefix = !socket && service.project ? service.project + ' · ' : '';
    return {
      id: service.id,
      port: service.port,
      openPath: (path: string) => {
        const target = { ...service, path };
        if (isService(target)) context.open(target);
      },
      label: `${prefix}${name} :${service.port}`,
      icon: expo ? 'phone-portrait-outline' : 'globe-outline',
      onPress: () => context.open(service),
    } as const;
  });
}

function DevLinks() {
  const p = useAppTheme();
  const services = useDevLinks();
  if (!services.length) return null;
  const links = services.map(({ id, label, icon, onPress }) => (
    <Pressable key={id} accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.link, { backgroundColor: p.surfaceElevated, borderColor: p.border, opacity: pressed ? 0.65 : 1 }]}>
      <Ionicons name={icon} color={p.accent} size={15} />
      <Text numberOfLines={1} ellipsizeMode="head" style={{ color: p.accent, fontSize: 13, fontWeight: '600', flexShrink: 1 }}>
        {label}
      </Text>
      <Ionicons name="arrow-forward" color={p.textMuted} size={14} />
    </Pressable>
  ));
  return <View style={styles.list}>{links}</View>;
}

export function DevSettings() {
  const dev = useContext(Dev);
  const p = useAppTheme();
  const { t } = useI18n();
  if (!dev?.config) return null;
  return (
    <View style={[styles.section, { backgroundColor: p.surface, borderColor: p.border }]}>
      <View style={styles.row}>
        <Text style={{ color: p.text, fontWeight: '700', fontSize: 15, flex: 1 }}>{t('dev.title')}</Text>
        <Pressable accessibilityLabel={t('dev.reload')} hitSlop={10} disabled={!dev.enabled} onPress={dev.refresh}>
          <Ionicons name="refresh" color={dev.enabled ? p.accent : p.textMuted} size={19} />
        </Pressable>
      </View>
      <View style={styles.row}>
        <Text style={{ color: p.text, flex: 1 }}>{t('dev.discover')}</Text>
        <Switch value={dev.enabled} onValueChange={dev.toggle} accessibilityLabel={t('dev.discover')} />
      </View>
      {dev.enabled && !dev.services.length && <Text style={{ fontSize: 13, lineHeight: 18, color: p.textMuted }}>
        {t(!trustedTransport(dev.config.url) ? 'dev.secure' : dev.status === 'failed' ? 'dev.failed' : dev.status === 'upgrade' ? 'dev.upgrade' :
          dev.status === 'loading' ? 'dev.loading' : 'dev.empty')}
      </Text>}
      <DevLinks />
      {Platform.OS === 'android' && <DeviceControls config={dev.config} missing={dev.enabled && dev.status === 'ready' && !dev.adb} />}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 3 },
  link: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 8, paddingHorizontal: 10, minHeight: 36, borderWidth: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 14, minHeight: 50 },
  section: { marginVertical: 12, padding: 14, gap: 10, borderRadius: 12, borderWidth: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
});
