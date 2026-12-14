import React, { useState } from 'react';
import { Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../lib/appTheme';
import { useI18n } from '../lib/i18n';

const downloadUrl = 'https://tailscale.com/download';

export function TailscaleGuide({ offline, publicDisabled }: { offline: boolean; publicDisabled: boolean }) {
  const palette = useAppTheme();
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [showUrl, setShowUrl] = useState(false);
  const tone = offline ? palette.danger : palette.accent;

  return (
    <View style={[styles.card, { backgroundColor: palette.bg, borderColor: offline ? tone : palette.border }]}>
      <View style={styles.header}>
        <View style={styles.title}>
          <Ionicons name={offline ? 'alert-circle-outline' : 'shield-outline'} size={17} color={tone} />
          <Text accessibilityRole="header" style={[styles.bold, { color: palette.text }]}>Tailscale</Text>
        </View>
        <TouchableOpacity
          accessibilityRole="link"
          accessibilityLabel={t('settings.tailnetInstall')}
          onPress={() => Linking.openURL(downloadUrl).catch(() => setShowUrl(true))}
          style={styles.action}
        >
          <Text style={[styles.bold, { color: palette.accent }]}>{t('settings.tailnetInstall')}</Text>
          <Ionicons name="open-outline" color={palette.accent} size={14} />
        </TouchableOpacity>
      </View>
      {showUrl && <Text selectable style={[styles.body, { color: palette.accent }]}>{downloadUrl}</Text>}
      <Text style={[styles.body, { color: palette.text }]}>{t('settings.tailnetHint')}</Text>
      {publicDisabled && <Text style={[styles.body, { color: palette.text }]}>{t('settings.tailnetPublic')}</Text>}
      {(expanded || offline) && [t('settings.tailnetVpn'), t('settings.tailnetConnect')].map((step, index) => (
        <View key={step} style={styles.step}>
          <Text style={[styles.number, { color: palette.accent }]}>{index + 1}</Text>
          <Text style={[styles.body, { flex: 1, color: palette.text }]}>{step}</Text>
        </View>
      ))}
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(value => !value)}
        style={[styles.action, styles.expand, { borderTopColor: palette.border }]}
      >
        <Text style={[styles.bold, { flex: 1, color: palette.accent }]}>{t('settings.tailnetAlternative')}</Text>
        <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} color={palette.accent} size={15} />
      </TouchableOpacity>
      {expanded && (
        <Text selectable style={[styles.body, styles.alternative, { color: palette.text }]}>
          {t('settings.tailnetAlternativeSteps')}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 10, borderWidth: 1, paddingHorizontal: 12 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 8 },
  title: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40 },
  action: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 44 },
  bold: { fontSize: 13, lineHeight: 18, fontWeight: '600', flexShrink: 1 },
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginBottom: 8 },
  number: { width: 15, textAlign: 'center', fontSize: 13, fontWeight: '700', lineHeight: 19 },
  body: { fontSize: 13, lineHeight: 19 },
  expand: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 3 },
  alternative: { paddingBottom: 12 },
});
