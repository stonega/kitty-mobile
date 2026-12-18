import React, { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Animated, Easing, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, type WebViewProps } from 'react-native-webview';
import { MONO_FONT, useAppTheme } from '../lib/appTheme';
import { languages, waveColumns, wavePacket, type DictationAction, type Transcript } from '../lib/dictation';
import { useI18n } from '../lib/i18n';
import { MATRIX_HTML } from '../lib/matrixDisplay';
import { downloadSize } from '../lib/speechModels';
import { useDictation } from '../lib/useDictation';
import { RackPanel } from './RackPanel';
import { SpeakingFaceIcon } from './SpeakingFaceIcon';
import { StatusLed } from './StatusLed';

const Display = WebView as unknown as React.ComponentType<WebViewProps & { ref?: React.Ref<WebView> }>;
const source = { html: MATRIX_HTML };
const Matrix = memo(function Matrix({ committed, partial, listening }: Transcript & { listening: boolean }) {
  const { accent } = useAppTheme();
  const web = useRef<WebView>(null);
  const [ready, setReady] = useState(false);
  const args = JSON.stringify([accent, committed, partial, listening]);
  useEffect(() => {
    if (ready) web.current?.injectJavaScript('window.display(...' + args + '); true;');
  }, [args, ready]);
  return (
    <Display
      ref={web} source={source} style={styles.glass} originWhitelist={['*']}
      allowFileAccess={false} onLoadEnd={() => setReady(true)}
      onContentProcessDidTerminate={() => { setReady(false); web.current?.reload(); }}
      showsVerticalScrollIndicator={false} textZoom={100}
    />
  );
});

const sizeOf = (bytes: number) => (bytes / 1048576).toFixed(1);
const digits = (n: number) => String(n).padStart(2, '0');
const segments = Array.from({ length: 40 }, (_, i) => i);

const Wave = memo(function Wave({ levels, color, compact }: {
  levels: number[]; color: string; compact: boolean;
}) {
  const [width, setWidth] = useState(0);
  const [shift] = useState(() => new Animated.Value(0));
  const count = Math.min(waveColumns, Math.max(1, Math.floor(width / 4)));
  const step = width / count;
  const thickness = Math.min(3, step * .52);

  // The three new bars start just beyond the right edge. Slide the whole strip
  // on the UI thread between audio packets instead of jumping once per packet.
  useLayoutEffect(() => {
    if (!step) return;
    shift.setValue(0);
    const scroll = Animated.timing(shift, {
      toValue: -step * wavePacket, duration: 100, easing: Easing.linear,
      useNativeDriver: true, isInteraction: false,
    });
    scroll.start();
    return () => scroll.stop();
  }, [levels, shift, step]);

  return (
    <View pointerEvents="none" accessible={false} style={styles.wave}
      onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      <Animated.View style={[styles.trace, {
        width: width + wavePacket * step, transform: [{ translateX: shift }],
      }]}>
        {levels.slice(-count - wavePacket).map((level, i) => (
          <View key={i} style={{
            width: thickness, borderRadius: thickness / 2, backgroundColor: color,
            height: thickness + level * (compact ? 27 : 39),
            opacity: (.21 + level * .79) * (.28 + .72 * Math.min(1, i / (count * .55))),
          }} />
        ))}
      </Animated.View>
    </View>
  );
});

export function DictationScreen({ sessionKey, onClose, completion }: {
  sessionKey: string;
  onClose: () => void;
  completion: DictationAction;
}) {
  const { t } = useI18n();
  const p = useAppTheme();
  const insets = useSafeAreaInsets();
  const compact = useWindowDimensions().height < 480;
  const { phase, language, transcript, seconds, levels, progress, error, action, cancel, choose } =
    useDictation(sessionKey, onClose, completion);
  const [picking, setPicking] = useState(false);
  const listening = phase === 'listening';
  const downloading = phase === 'downloading';
  const busy = !listening && phase !== 'ready';
  const size = phase === 'ready' ? downloadSize(language) : 0;
  const hasText = !!(transcript.committed || transcript.partial);
  const canPick = !busy && (!listening || !hasText);
  const percent = Math.floor(progress * 100);
  const message = error ? t(`voice.${error}`) : phase === 'ready' && size ? t('voice.offline')
    : downloading && percent === 100 ? t('voice.verifying') : t(`voice.${phase}`);
  const saveOnly = completion === 'draft';
  const label = listening ? t(saveOnly ? 'voice.save' : 'voice.done') : error === 'denied' ? t('voice.settings')
    : size ? t('voice.download', { size: sizeOf(size) }) : error ? t('voice.retry') : t('voice.start');
  const surface = { backgroundColor: p.surfaceElevated, borderColor: p.border, borderTopColor: p.bezelLight };
  const back = () => picking ? setPicking(false) : cancel();

  return (
    <Modal visible animationType="fade" presentationStyle="fullScreen" onRequestClose={back}
      supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}>
      <View style={[styles.root, {
        backgroundColor: p.chassis, paddingLeft: insets.left + 12, paddingRight: insets.right + 12,
        paddingTop: insets.top + 8, paddingBottom: Math.max(12, insets.bottom),
      }]}>
        <View style={styles.row}>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('common.cancel')}
            onPress={back} style={[styles.close, surface]}>
            <Ionicons name="close" color={p.text} size={23} />
          </TouchableOpacity>
          <View style={styles.heading} accessibilityLiveRegion="polite">
            {listening && <StatusLed tone="success" size={7} />}
            <Text style={[styles.title, { color: p.text }]} numberOfLines={1}>
              {listening ? t('voice.listening') : t('voice.title')}
            </Text>
          </View>
          <TouchableOpacity accessibilityRole="button" disabled={!canPick} style={[styles.language, surface]}
            onPress={() => { if (listening) choose(language); setPicking(!picking); }}>
            <Text style={[styles.mono, { color: p.accent }]}>{language.label}</Text>
            {canPick && <Ionicons name={picking ? 'chevron-up' : 'chevron-down'} size={14} color={p.textMuted} />}
          </TouchableOpacity>
        </View>
        <RackPanel style={styles.panel} contentStyle={styles.content} showScrews
          title="TINYASR" code="16 kHz" ledTone={listening ? 'danger' : 'accent'} ledPulse={listening}
          rightSlot={!downloading && <Text style={[styles.time, { color: p.accent }]}>
            {digits(Math.floor(seconds / 60))}:{digits(seconds % 60)}
          </Text>}>
          {picking ? (
            <ScrollView style={{ backgroundColor: p.recessed }}>
              {languages.map(lang => {
                const bytes = downloadSize(lang);
                return (
                  <TouchableOpacity key={lang.code} accessibilityRole="button"
                    onPress={() => { choose(lang); setPicking(false); }}
                    style={[styles.option, { borderColor: p.border }]}>
                    <Ionicons name={lang.code === language.code ? 'radio-button-on' : 'radio-button-off'} size={18} color={p.accent} />
                    <Text style={[styles.optionLabel, { color: p.text }]}>{lang.label}</Text>
                    {bytes > 0 && <Text style={[styles.mono, { color: p.textMuted }]}>{sizeOf(bytes)} MiB</Text>}
                    <Ionicons name={bytes ? 'download-outline' : 'checkmark-circle'} size={16} color={bytes ? p.textMuted : p.success} />
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          ) : (
            <Matrix committed={transcript.committed} partial={hasText || listening || phase === 'finishing'
              ? transcript.partial : language.label} listening={listening} />
          )}
        </RackPanel>
        {!picking && <>
          {phase === 'ready' && <View style={styles.status} accessibilityLiveRegion="polite">
            <StatusLed tone={error ? 'danger' : 'accent'} size={6} />
            <Text style={[styles.caption, { color: error ? p.danger : p.textMuted }]}>{message}</Text>
          </View>}
          {busy ? (
            <View accessible accessibilityRole="progressbar" accessibilityLabel={message}
              accessibilityState={{ busy: true }} accessibilityLiveRegion="polite"
              accessibilityValue={downloading ? { min: 0, max: 100, now: percent } : undefined}
              style={[styles.action, styles.indicator, surface, { height: compact ? 44 : 58 }]}>
              <View style={styles.indicatorRow}>
                <StatusLed tone="accent" pulse size={7} />
                <Text numberOfLines={1} style={[styles.mono, { color: p.accent, flexShrink: 1 }]}>{message}</Text>
                {downloading && <Text style={[styles.percent, { color: p.accent }]}>{percent}%</Text>}
              </View>
              {downloading && (
                <View style={[styles.track, { backgroundColor: p.recessed }]}>
                  {segments.map(i => (
                    <View key={i} style={[styles.bar, { backgroundColor: i < Math.floor(progress * segments.length)
                      ? p.accent : p.border }]} />
                  ))}
                </View>
              )}
            </View>
          ) : (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={label} onPress={action}
              style={[styles.action, listening && styles.recordingAction, { backgroundColor: p.accent, height: compact ? 44 : 58 }]}>
              {listening ? (
                <>
                  <Ionicons name={saveOnly ? 'save-outline' : 'send'} size={compact ? 24 : 28} color={p.accentText} />
                  <View style={[styles.divider, { backgroundColor: p.accentText }]} />
                  <Wave levels={levels} color={p.accentText} compact={compact} />
                </>
              ) : (
                <View style={styles.actionContent}>
                  {error === 'denied' || size ? (
                    <Ionicons
                      name={error === 'denied' ? 'settings-outline' : 'download-outline'}
                      size={21}
                      color={p.accentText}
                    />
                  ) : (
                    <SpeakingFaceIcon variant="filled" size={21} color={p.accentText} />
                  )}
                  <Text numberOfLines={1} style={[styles.actionLabel, { color: p.accentText }]}>{label}</Text>
                </View>
              )}
            </TouchableOpacity>
          )}
        </>}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  heading: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, fontSize: 17, fontWeight: '700' },
  mono: { fontFamily: MONO_FONT, fontSize: 13, fontWeight: '700' },
  close: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 6 },
  language: { paddingHorizontal: 12, height: 42, alignItems: 'center', flexDirection: 'row', gap: 6, borderWidth: 1, borderRadius: 6 },
  time: { fontFamily: MONO_FONT, fontSize: 17, fontWeight: '700', letterSpacing: 1.5 },
  panel: { flex: 1 },
  content: { flex: 1, backgroundColor: '#060b0f', padding: 0 },
  glass: { flex: 1, backgroundColor: '#060b0f' },
  recordingAction: { paddingHorizontal: 17, gap: 15 },
  divider: { width: 1, height: '52%', opacity: .22 },
  wave: { flex: 1, height: '100%', overflow: 'hidden', justifyContent: 'center' },
  trace: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around' },
  bar: { flex: 1, borderRadius: 1 },
  status: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8 },
  caption: { flexShrink: 1, fontSize: 13, lineHeight: 19, textAlign: 'center' },
  action: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 14, borderRadius: 6, borderBottomWidth: 3, borderBottomColor: '#0004' },
  actionContent: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  actionLabel: { fontSize: 16, fontWeight: '700', flexShrink: 1 },
  indicator: { flexDirection: 'column', alignItems: 'stretch', gap: 5, borderWidth: 1 },
  indicatorRow: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8 },
  percent: { marginLeft: 'auto', fontFamily: MONO_FONT, fontSize: 14, fontWeight: '700' },
  track: { height: 11, padding: 2, borderRadius: 2, flexDirection: 'row', gap: 2 },
  option: { paddingHorizontal: 14, height: 56, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  optionLabel: { flex: 1, fontSize: 16 },
});
