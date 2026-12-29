import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useAppTheme } from '../lib/appTheme';
import { confirmDialog } from '../lib/feedback';
import { useI18n, type TranslationKey } from '../lib/i18n';
import { androidDev as androidModule } from '../lib/devNative';
import { ensureNotificationPermission } from '../lib/notifications';
import { portNumber, trustedTransport } from '../lib/development';
import type { ServerConfig } from '../types/kitty';

const androidDev = androidModule;
const states: Record<string, TranslationKey> = {
  off: 'dev.help', waiting: 'dev.search', starting: 'dev.loading', connecting: 'dev.connecting',
  connected: 'dev.connected', port: 'dev.badPort', rejected: 'dev.rejected', unavailable: 'dev.unavailable',
  retrying: 'dev.retry', input: 'dev.input', pairing: 'dev.pairing', paired: 'dev.paired',
  expired: 'dev.expired', wifi: 'dev.wifi',
};
const active = new Set(['starting', 'input', 'pairing', 'waiting', 'connecting', 'connected', 'retrying']);

export function DeviceControls({ config, missing }: { config: ServerConfig; missing: boolean }) {
  const { t } = useI18n();
  const p = useAppTheme();
  const [status, setStatus] = useState(() => androidDev?.status());
  const [manual, setManual] = useState(false);
  const [port, setPort] = useState('');
  const [pairPort, setPairPort] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!androidDev) return;
    const timer = setInterval(() => {
      const next = androidDev!.status();
      setStatus(old => JSON.stringify(old) === JSON.stringify(next) ? old : next);
    }, 800);
    return () => clearInterval(timer);
  }, []);

  const state = status?.state || 'off';
  const busy = active.has(state);
  const text = { fontSize: 13, lineHeight: 19, color: p.textMuted };
  const field = [styles.field, { color: p.text, backgroundColor: p.recessed, borderColor: p.border }];
  const sdk = Number(Platform.Version);
  const start = async (pair: boolean) => {
    if (!androidDev) return;
    setError('');
    const local = port ? portNumber(port) : 0;
    const pairing = manual && pair ? portNumber(pairPort) : 0;
    const value = manual && pair ? code : '';
    if (local == null || pairing == null || (manual && pair && !/^\d{6}$/.test(value))) {
      setError(t('dev.invalid'));
      return;
    }
    if (!trustedTransport(config.url)) {
      setError(t('dev.secure'));
      return;
    }
    const begin = async () => {
      try {
        if (pair && !manual && !(await ensureNotificationPermission(true))) {
          setManual(true);
          setError(t('dev.split'));
          return;
        }
        setCode('');
        await androidDev.startAdb(config.url, config.token, local, pair, pairing, value);
        setStatus(androidDev.status());
      } catch { setError(t('dev.wifi')); }
    };
    const confirmed = await confirmDialog({
      title: t('dev.adb'),
      message:
        config.url +
        '\n\n' +
        t('dev.consent') +
        (config.url.startsWith('http:') ? '\n\n' + t('dev.lan') : ''),
      cancelLabel: t('common.cancel'),
      confirmLabel: t(pair ? 'dev.pair' : 'dev.connect'),
    });
    if (confirmed) void begin();
  };
  const button = (title: string, action: () => void, color = p.accent) => (
    <Pressable accessibilityRole="button" onPress={action}
      style={({ pressed }) => [styles.button, { borderColor: color, opacity: pressed ? 0.6 : 1 }]}>
      <Text style={{ color, fontWeight: '600', fontSize: 13 }}>{title}</Text>
    </Pressable>
  );

  return (
    <View style={[styles.section, { borderColor: p.border }]}>
      {!!status?.expoPort && button('Expo Go · ' + t('dev.stop'), () => androidDev?.closeExpo(), p.warning)}
      <Pressable onPress={() => setExpanded(!expanded)} style={styles.row} accessibilityRole="button">
        <Ionicons name="logo-android" size={18} color={state === 'connected' ? p.success : p.accent} />
        <Text style={{ color: p.text, fontWeight: '600', flex: 1 }}>{t('dev.adb')}</Text>
        <Ionicons name={expanded || busy ? 'chevron-up' : 'chevron-down'} size={17} color={p.textMuted} />
      </Pressable>
      {(expanded || busy) && (!androidDev || sdk < 30 || (missing && !busy) ? (
        <Text style={text}>{t(!androidDev ? 'dev.native' : sdk < 30 ? 'dev.legacy' : 'dev.sdk')}</Text>
      ) : (
        <>
          <Text selectable style={[text, state === 'connected' && { color: p.success }]}>
            {t(states[state] ?? 'dev.failed')}{state === 'connected' ? ' · ' + status?.address : ''}
          </Text>
          {state !== 'connected' && button(t('dev.system'), () => {
            try { androidDev.openSettings(); } catch { setError(t('dev.help')); }
          }, p.textMuted)}
          {busy ? button(t('dev.stop'), () => {
            androidDev.stopAdb(); setStatus(androidDev.status()); setError('');
          }, p.danger) : (
            <>
              {state !== 'off' && <Text style={text}>{t('dev.help')}</Text>}
              <TextInput value={port} style={field} onChangeText={setPort} keyboardType="number-pad" maxLength={5}
                accessibilityLabel={t('dev.port')} placeholder={t('dev.port')} placeholderTextColor={p.textMuted} />
              <Pressable onPress={() => { setManual(!manual); setCode(''); setError(''); }} hitSlop={5}>
                <Text style={[text, { color: p.accent }]}>{t(manual ? 'dev.notifyPair' : 'dev.manual')}</Text>
              </Pressable>
              {manual && <>
                <Text style={text}>{t('dev.split')}</Text>
                <View style={styles.row}>
                  <TextInput value={pairPort} style={[field, { flex: 1 }]} onChangeText={setPairPort}
                    keyboardType="number-pad" maxLength={5} placeholder={t('dev.pairPort')} placeholderTextColor={p.textMuted} />
                  <TextInput value={code} style={[field, { flex: 1 }]} onChangeText={setCode}
                    secureTextEntry autoComplete="off" keyboardType="number-pad" maxLength={6}
                    placeholder={t('dev.code')} placeholderTextColor={p.textMuted} />
                </View>
              </>}
              <View style={[styles.row, { flexWrap: 'wrap' }]}>
                {button(t('dev.pair'), () => void start(true))}
                {button(t('dev.connect'), () => void start(false))}
              </View>
            </>
          )}
          {!!error && <Text style={[text, { color: p.warning }]}>{error}</Text>}
        </>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { borderTopWidth: 1, gap: 12, paddingTop: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 36 },
  button: { borderWidth: 1, minHeight: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 8, paddingHorizontal: 14 },
  field: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, minHeight: 44, fontSize: 14 },
});
