import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Sharing from 'expo-sharing';
import * as MediaLibrary from 'expo-media-library';
import { openWithSystem, withPreviewCopy } from '../../lib/preview/transfers';
import { useI18n } from '../../lib/i18n';
import { useAppTheme } from '../../lib/appTheme';
import { type Context, type FileInfo, openFile, release, source } from '../../lib/preview/client';
import { type PreviewTarget } from '../../lib/fileLinks';
import { previewLabels, errorLabel } from '../../lib/preview/labels';
import { DocumentView } from './DocumentView';
import { AccessRequired } from '../../lib/preview/access';
import { RequestAccess } from './PreviewAccess';
import { Movie, Picture, Sound } from './Media';

type Entry = { target: PreviewTarget; parent?: string };
type Props = { ctx: Context; target: PreviewTarget; onClose: () => void };
function Icon({
  name,
  label,
  onPress,
}: {
  name: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
}) {
  const p = useAppTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.icon, { opacity: pressed ? 0.5 : 1 }]}
    >
      <Ionicons name={name} size={21} color={p.accent} />
    </Pressable>
  );
}

function EntryView({
  ctx,
  target,
  parent,
  visible,
  onClose,
  onLink,
}: Props & Entry & { visible: boolean; onLink: (e: Entry) => void }) {
  const p = useAppTheme();
  const { resolvedLanguage } = useI18n();
  const labels = previewLabels(resolvedLanguage);
  const [file, setFile] = useState<FileInfo>();
  const [access, setAccess] = useState<AccessRequired>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    abort.current = controller;
    let opened: FileInfo | undefined;
    void openFile(ctx, target, controller.signal, parent)
      .then((info) => {
        if (controller.signal.aborted) {
          release(ctx, info);
          return;
        }
        opened = info;
        setAccess(undefined);
        setError('');
        setFile(info);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        if (e instanceof AccessRequired) setAccess(e);
        else setError(errorLabel(labels, e));
      });
    return () => {
      controller.abort();
      if (opened) release(ctx, opened);
    };
  }, [ctx, target, parent, reload, labels]);
  const media = useMemo(() => (file ? source(ctx, file) : null), [ctx, file]);
  const path = file?.path || access?.choices[0]?.path || target.path;
  const name = path.split('/').pop() || path;
  const isVisual = file?.kind === 'image' || file?.kind === 'video';
  const transferring = useRef(false);
  async function exportFile(action: 'save' | 'share' | 'system') {
    const signal = abort.current?.signal;
    if (!file || !visible || !signal || signal.aborted || transferring.current) return;
    transferring.current = true;
    setBusy(true);
    try {
      if (
        action === 'save' &&
        Platform.OS === 'ios' &&
        !(await MediaLibrary.requestPermissionsAsync(true)).granted
      )
        throw Error('error');
      await withPreviewCopy(ctx, file, signal, async (out) => {
        if (action === 'system') {
          const opened = await openWithSystem(out, labels.systemOpen, signal).catch(() => false);
          if (signal.aborted) return opened ? 'keep' : 'remove';
          if (opened) return 'keep';
          if (!(await Sharing.isAvailableAsync())) throw Error('noViewer');
          const share = await new Promise<boolean>((resolve) =>
            Alert.alert(
              labels.systemOpen,
              labels.noViewer,
              [
                { text: labels.close, style: 'cancel', onPress: () => resolve(false) },
                { text: labels.share, onPress: () => resolve(true) },
              ],
              { cancelable: true, onDismiss: () => resolve(false) },
            ),
          );
          if (!share || signal.aborted) return 'remove';
        }
        if (action === 'save') {
          await MediaLibrary.Asset.create(out.uri);
          if (!signal.aborted) Alert.alert(labels.saved);
        } else {
          await Sharing.shareAsync(out.uri);
          if (Platform.OS === 'android') return 'keep';
        }
        return 'remove';
      });
    } catch (e) {
      if (!signal.aborted)
        Alert.alert(action === 'system' ? labels.systemOpen : labels.share, errorLabel(labels, e));
    } finally {
      transferring.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  const systemOpen = (
    <View style={styles.system}>
      <Text style={{ color: p.textMuted, textAlign: 'center' }}>{labels.systemHint}</Text>
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={() => void exportFile('system')}
        style={[styles.openButton, { borderColor: p.accent, opacity: busy ? 0.55 : 1 }]}
      >
        {busy ? (
          <ActivityIndicator color={p.accent} />
        ) : (
          <Ionicons name="open-outline" size={19} color={p.accent} />
        )}
        <Text style={{ color: p.accent, fontWeight: '600' }}>{labels.systemOpen}</Text>
      </Pressable>
    </View>
  );
  const refresh = useCallback(() => {
    setAccess(undefined);
    setError('');
    setFile(undefined);
    setBusy(false);
    setReload((n) => n + 1);
  }, []);
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: p.bg, display: visible ? 'flex' : 'none' }]}>
      <View style={[styles.bar, { borderColor: p.border, backgroundColor: p.surface }]}>
        <Icon name="chevron-back" label={labels.back} onPress={onClose} />
        <Pressable
          accessibilityLabel={labels.path}
          style={{ flex: 1 }}
          onPress={() =>
            Alert.alert(name, path, [
              { text: labels.path, onPress: () => void Clipboard.setStringAsync(path) },
              ...(file && !busy
                ? [{ text: labels.systemOpen, onPress: () => void exportFile('system') }]
                : []),
              { text: labels.close, style: 'cancel' },
            ])
          }
        >
          <Text
            numberOfLines={1}
            ellipsizeMode="middle"
            style={{ color: p.text, fontWeight: '700', fontSize: 15 }}
          >
            {name}
          </Text>
          {file && (
            <Text numberOfLines={1} style={{ color: p.textMuted, fontSize: 11 }}>
              {file.size < 1024
                ? file.size + ' B'
                : file.size < 1048576
                  ? (file.size / 1024).toFixed(1) + ' KiB'
                  : (file.size / 1048576).toFixed(1) + ' MiB'}{' '}
              · {new Date(file.modified).toLocaleString()}
            </Text>
          )}
        </Pressable>
        {busy ? (
          <ActivityIndicator />
        ) : (
          <>
            <Icon name="refresh-outline" label={labels.refresh} onPress={refresh} />
            {isVisual && (
              <Icon name="download-outline" label={labels.save} onPress={() => void exportFile('save')} />
            )}
            {file && (
              <Icon name="share-outline" label={labels.share} onPress={() => void exportFile('share')} />
            )}
          </>
        )}
      </View>
      {access ? (
        <RequestAccess ctx={ctx} choices={access.choices} onApproved={refresh} onCancel={onClose} />
      ) : !!error ? (
        <View style={styles.notice}>
          <Ionicons name="document-outline" color={p.textMuted} size={38} />
          <Text selectable style={{ textAlign: 'center', color: p.text, fontSize: 16 }}>
            {error}
          </Text>
          <Text selectable style={{ color: p.textMuted }}>
            {path}
          </Text>
          <Pressable onPress={refresh}>
            <Text style={{ color: p.accent }}>{labels.refresh}</Text>
          </Pressable>
        </View>
      ) : !file || !media ? (
        <ActivityIndicator style={{ flex: 1 }} color={p.accent} />
      ) : file.kind === 'image' ? (
        <Picture media={media} labels={labels} systemOpen={systemOpen} />
      ) : file.kind === 'video' ? (
        <Movie media={media} labels={labels} systemOpen={systemOpen} />
      ) : file.kind === 'audio' ? (
        <Sound media={media} labels={labels} systemOpen={systemOpen} />
      ) : (
        <DocumentView
          key={file.id}
          systemOpen={systemOpen}
          ctx={ctx}
          file={file}
          target={target}
          labels={labels}
          visible={visible}
          onLink={(link) => onLink({ target: link, parent: file.id })}
        />
      )}
    </View>
  );
}

export function FilePreview({ ctx, target, onClose }: Props) {
  const [stack, setStack] = useState<Entry[]>([{ target }]);
  const back = () => (stack.length === 1 ? onClose() : setStack(stack.slice(0, -1)));
  const { resolvedLanguage } = useI18n();
  const labels = previewLabels(resolvedLanguage);
  const p = useAppTheme();
  return (
    <Modal
      visible
      animationType="slide"
      onRequestClose={back}
      supportedOrientations={['portrait', 'landscape']}
    >
      <SafeAreaView style={{ flex: 1, backgroundColor: p.bg }}>
        <View style={{ flex: 1 }}>
          {stack.map((item, i) => (
            <EntryView
              key={i}
              ctx={ctx}
              {...item}
              visible={i === stack.length - 1}
              onClose={back}
              onLink={(e) => {
                if (stack.length >= 5) {
                  Alert.alert(labels.limit);
                  return;
                }
                if (i === stack.length - 1) setStack([...stack, e]);
              }}
            />
          ))}
        </View>
      </SafeAreaView>
    </Modal>
  );
}
const styles = StyleSheet.create({
  system: { paddingHorizontal: 24, gap: 16, alignItems: 'center' },
  openButton: {
    borderWidth: 1,
    borderRadius: 10,
    minHeight: 46,
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  icon: { width: 43, height: 44, alignItems: 'center', justifyContent: 'center' },
  notice: { padding: 28, flex: 1, justifyContent: 'center', alignItems: 'center', gap: 18 },
});
