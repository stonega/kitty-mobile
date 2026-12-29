import React, { useState } from 'react';
import { Linking, Pressable, ScrollView, Share, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AppSheet } from './AppSheet';
import { useAppTheme } from '../lib/appTheme';
import { showToast } from '../lib/feedback';
import { useI18n } from '../lib/i18n';
import { desktopLink } from '../lib/development';
import { parseTerminalTarget, type LinkRequest, type PreviewTarget, type TerminalLink } from '../lib/fileLinks';
import { previewLabels } from '../lib/preview/labels';

interface Props {
  request: LinkRequest;
  cwd: string;
  services: { port: number; openPath: (path: string) => void }[];
  onOpenFile: (target: PreviewTarget) => void;
  onClose: () => void;
}

export function TerminalLinksSheet({ request, cwd, services, onOpenFile, onClose }: Props) {
  const p = useAppTheme();
  const { resolvedLanguage } = useI18n();
  const labels = previewLabels(resolvedLanguage);
  const { height } = useWindowDimensions();
  const list = request.mode === 'list' || request.mode === 'nearby';
  const [choice, setSelected] = useState<TerminalLink | null>(null);
  const selected = list ? choice : request.links[0];
  const [limit, setLimit] = useState(50);
  const target = selected && parseTerminalTarget(selected.target);
  const url = target && 'url' in target ? target.url : null;
  const local = url && desktopLink(new URL(url));
  const service = local && services.find(s => s.port === local.port);
  const destination = target && ('url' in target ? target.url : target.path);
  const relative = !!target && 'path' in target && !/^(?:\/|~\/)/.test(target.path);

  function open() {
    if (!target) return;
    onClose();
    if ('path' in target) onOpenFile(target);
    else if (local) {
      if (service) service.openPath(local.path);
    } else {
      void Linking.openURL(target.url).catch(() =>
        showToast({
          tone: 'danger',
          code: 'ERR',
          title: labels.linkError,
          detail: target.url,
        })
      );
    }
  }

  function copy(value: string) {
    void Clipboard.setStringAsync(value)
      .then(() => {
        onClose();
        showToast({
          tone: 'success',
          code: 'COPY',
          title: labels.copied,
          detail: value,
        });
      })
      .catch(() => {});
  }

  function row(icon: React.ComponentProps<typeof Ionicons>['name'], title: string,
               onPress: () => void, subtitle?: string, key = title) {
    return (
      <Pressable key={key} accessibilityRole="button" onPress={onPress}
        style={({ pressed }) => [styles.row, {
          borderBottomColor: p.border, backgroundColor: pressed ? p.surfaceElevated : p.surface,
        }]}>
        <Ionicons name={icon} size={18} color={p.accent} />
        <View style={{ flex: 1 }}>
          <Text numberOfLines={2} style={[styles.title, { color: p.text }]}>{title}</Text>
          {!!subtitle && <Text numberOfLines={2} style={[styles.note, { color: p.textMuted }]}>{subtitle}</Text>}
        </View>
      </Pressable>
    );
  }

  return (
    <AppSheet visible onClose={onClose}
      title={selected ? (url ? labels.webLink : labels.preview) :
        request.mode === 'nearby' ? labels.nearby : labels.links}
      count={selected ? undefined : request.links.length}
      action={list && selected && (
        <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setSelected(null)}>
          <Text style={{ color: p.accent }}>{labels.back}</Text>
        </Pressable>
      )}>
      <ScrollView key={selected ? 'detail' : 'list'} style={{ maxHeight: height * 0.62 }}
        contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {selected && destination ? (
          <>
            {selected.label !== destination &&
              <Text numberOfLines={3} style={[styles.title, { color: p.text }]}>{selected.label}</Text>}
            <Text selectable style={[styles.destination, { color: p.accent }]}>
              {relative && cwd ? cwd.replace(/\/+$/, '') + '/' : ''}{destination}
            </Text>
            {relative && <Text style={[styles.note, { color: p.textMuted }]}>{labels.history}</Text>}
            {local && !service ? (
              <Text style={[styles.note, { color: p.textMuted }]}>{labels.localUnavailable}</Text>
            ) : row(url ? 'open-outline' : 'document-text-outline', labels.open, open)}
            {row('copy-outline', url ? labels.copy : labels.path, () => copy(destination))}
            {selected.label !== destination && row('text-outline', labels.copyText, () => copy(selected.label))}
            {row('share-outline', labels.shareLink, () => {
              void Share.share({ message: destination }).catch(() => {});
            })}
          </>
        ) : (
          <>
            {!request.links.length && <Text style={{ color: p.textMuted }}>{labels.emptyLinks}</Text>}
            {request.links.slice(0, limit).map(link => row(
              /^https?:/i.test(link.target) ? 'globe-outline' : 'document-text-outline',
              link.label, () => setSelected(link), link.label === link.target ? undefined : link.target, link.target,
            ))}
            {request.links.length > limit && row('chevron-down-outline', labels.next, () => setLimit(n => n + 50))}
          </>
        )}
      </ScrollView>
    </AppSheet>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 18, paddingVertical: 14 },
  title: { fontSize: 15, fontWeight: '600' },
  destination: { fontSize: 15, lineHeight: 21, marginVertical: 10 },
  note: { fontSize: 13, lineHeight: 18, marginTop: 3 },
  row: {
    minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
