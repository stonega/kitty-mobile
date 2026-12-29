import React, { useMemo, useState } from 'react';
import {
  Keyboard, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useAppTheme } from '../lib/appTheme';
import { showToast } from '../lib/feedback';
import { useI18n } from '../lib/i18n';
import type { openSourceCredits as OpenSourceCreditsType } from '../lib/preview/generated/openSourceCredits';

export type Credit = (typeof OpenSourceCreditsType)[number];

function loadOpenSourceCredits(): typeof OpenSourceCreditsType {
  return (
    require('../lib/preview/generated/openSourceCredits') as typeof import('../lib/preview/generated/openSourceCredits')
  ).openSourceCredits;
}

interface Props {
  selected: Credit | null;
  onSelect: (credit: Credit) => void;
}

function summary(credit: Credit) {
  return [credit.version, credit.license].filter(Boolean).join('  ·  ');
}

function normalize(text: string) {
  return text.trim().toLowerCase().replaceAll('-', ' ');
}

export function OpenSourceCredits({ selected, onSelect }: Props) {
  const p = useAppTheme();
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const credits = useMemo(() => loadOpenSourceCredits(), []);
  const query = normalize(search);
  const showKitty = normalize('kitty ' + t('settings.creditsKitty')).includes(query);
  const projects = credits.filter(c => normalize(c.name + ' ' + c.license + ' ' + c.url).includes(query));

  function open(url: string) {
    void Linking.openURL(url).catch(() =>
      showToast({
        tone: 'danger',
        code: 'ERR',
        title: t('common.linkError'),
        detail: url,
      })
    );
  }

  function select(credit: Credit) {
    Keyboard.dismiss();
    onSelect(credit);
  }

  function row(name: string, subtitle: string, onPress: () => void, external = false) {
    return (
      <Pressable key={name} onPress={onPress} accessibilityRole={external ? 'link' : 'button'}
        style={({ pressed }) => [styles.row, {
          borderBottomColor: p.border, backgroundColor: pressed ? p.surfaceElevated : p.bg,
        }]}>
        <View style={styles.label}>
          <Text style={[styles.name, { color: external ? p.accent : p.text }]}>{name}</Text>
          <Text style={[styles.note, { color: p.textMuted }]}>{subtitle}</Text>
        </View>
        <Ionicons name={external ? 'open-outline' : 'chevron-forward'} size={17} color={p.accent} />
      </Pressable>
    );
  }

  return (
    <>
      {/* Preserve the filter and list position while reading a notice. */}
      <View style={selected ? styles.hidden : styles.list}>
        <View style={[styles.search, { backgroundColor: p.recessed, borderColor: p.border }]}>
          <Ionicons name="search-outline" size={18} color={p.textMuted} />
          <TextInput value={search} onChangeText={setSearch} autoCapitalize="none" autoCorrect={false}
            accessibilityLabel={t('settings.creditsSearch')} placeholder={t('settings.creditsSearch')}
            placeholderTextColor={p.textMuted} style={[styles.input, { color: p.text }]} />
          {!!search && (
            <Pressable onPress={() => setSearch('')} accessibilityRole="button"
              accessibilityLabel={t('sessions.clearFilter')} hitSlop={8}>
              <Ionicons name="close-circle" size={19} color={p.textMuted} />
            </Pressable>
          )}
        </View>
        <ScrollView contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
          {!query && <Text style={[styles.body, { color: p.text }]}>{t('settings.creditsThanks')}</Text>}
          {showKitty && row('kitty', t('settings.creditsKitty'), () => open('https://sw.kovidgoyal.net/kitty/'), true)}
          {projects.map(c => row(c.name, summary(c), () => select(c)))}
          {!showKitty && !projects.length &&
            <Text style={[styles.body, { color: p.textMuted }]}>{t('settings.creditsEmpty')}</Text>}
        </ScrollView>
      </View>
      {selected && (
        <ScrollView contentContainerStyle={styles.content}>
          {row(selected.url.replace('https://', ''), summary(selected), () => open(selected.url), true)}
          <Text selectable style={[styles.body, { color: p.text }]}>{selected.notice}</Text>
        </ScrollView>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  list: { flex: 1 },
  hidden: { display: 'none' },
  content: { paddingHorizontal: 18, paddingBottom: 32 },
  search: {
    marginHorizontal: 18, marginTop: 14, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1,
    flexDirection: 'row', alignItems: 'center', gap: 8,
  },
  input: { flex: 1, minHeight: 44, fontSize: 15, paddingVertical: 8 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  label: { flex: 1, gap: 4 },
  name: { fontSize: 15, fontWeight: '600' },
  note: { fontSize: 13, lineHeight: 18 },
  body: { fontSize: 15, lineHeight: 22, paddingTop: 16 },
});
