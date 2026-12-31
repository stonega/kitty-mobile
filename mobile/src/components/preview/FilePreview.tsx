import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Clipboard from 'expo-clipboard';
import * as Sharing from 'expo-sharing';
import * as MediaLibrary from 'expo-media-library';
import { openWithSystem, withPreviewCopy } from '../../lib/preview/transfers';
import { useI18n } from '../../lib/i18n';
import { useAppTheme } from '../../lib/appTheme';
import {
  confirmDialog,
  dismissActiveFeedback,
  showActionSheet,
  showToast,
} from '../../lib/feedback';
import { FeedbackHost } from '../FeedbackHost';
import {
  type Context,
  type FileInfo,
  isEditableFile,
  openFile,
  release,
  source,
} from '../../lib/preview/client';
import { type PreviewTarget } from '../../lib/fileLinks';
import { previewLabels, errorLabel } from '../../lib/preview/labels';
import { DocumentView } from './DocumentView';
import { Movie, Picture, Sound } from './Media';
import { TextFileEditor } from './TextFileEditor';

type Entry = { target: PreviewTarget; parent?: string };
type Props = {
  ctx: Context;
  target: PreviewTarget;
  initialMode?: 'preview' | 'edit';
  onFileSaved?: (file: FileInfo) => void;
  onClose: () => void;
};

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
  initialMode = 'preview',
  onFileSaved,
  onClose,
  onLink,
  backRef,
}: Props &
  Entry & {
    visible: boolean;
    onLink: (e: Entry) => void;
    backRef: React.MutableRefObject<(() => void) | null>;
  }) {
  const p = useAppTheme();
  const { resolvedLanguage } = useI18n();
  const labels = previewLabels(resolvedLanguage);
  const [file, setFile] = useState<FileInfo>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState(initialMode === 'edit');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const openedRef = useRef<FileInfo | undefined>(undefined);
  const saveRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    abort.current = controller;
    void openFile(ctx, target, controller.signal, parent)
      .then((info) => {
        if (controller.signal.aborted) {
          release(ctx, info);
          return;
        }
        if (openedRef.current && openedRef.current.id !== info.id) {
          release(ctx, openedRef.current);
        }
        openedRef.current = info;
        setError('');
        setFile(info);
        if (initialMode === 'edit' && !isEditableFile(info)) {
          setEditing(false);
        }
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setError(errorLabel(labels, e));
      });
    return () => {
      controller.abort();
      if (openedRef.current) {
        release(ctx, openedRef.current);
        openedRef.current = undefined;
      }
    };
  }, [ctx, target, parent, reload, labels, initialMode]);

  const media = useMemo(() => (file ? source(ctx, file) : null), [ctx, file]);
  const path = file?.path || target.path;
  const name = path.split('/').pop() || path;
  const isVisual = file?.kind === 'image' || file?.kind === 'video';
  const editable = !!file && isEditableFile(file);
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
          const share = await confirmDialog({
            title: labels.systemOpen,
            message: labels.noViewer,
            cancelLabel: labels.close,
            confirmLabel: labels.share,
          });
          if (!share || signal.aborted) return 'remove';
        }
        if (action === 'save') {
          await MediaLibrary.Asset.create(out.uri);
          if (!signal.aborted) {
            showToast({
              tone: 'success',
              code: 'SAVE',
              title: labels.saved,
            });
          }
        } else {
          await Sharing.shareAsync(out.uri);
          if (Platform.OS === 'android') return 'keep';
        }
        return 'remove';
      });
    } catch (e) {
      if (!signal.aborted) {
        showToast({
          tone: 'danger',
          code: 'ERR',
          title:
            action === 'save'
              ? labels.save
              : action === 'system'
                ? labels.systemOpen
                : labels.share,
          detail: errorLabel(labels, e),
        });
      }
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
    setError('');
    setFile(undefined);
    setBusy(false);
    setDirty(false);
    setReload((n) => n + 1);
  }, []);

  const handleBack = useCallback(() => {
    if (saving) return;
    if (editing) {
      const leaveEdit = () => {
        setDirty(false);
        setEditing(false);
      };
      if (dirty) {
        void confirmDialog({
          title: labels.unsavedTitle,
          message: labels.unsavedBody,
          cancelLabel: labels.keepEditing,
          confirmLabel: labels.discard,
          confirmTone: 'danger',
        }).then((confirmed) => {
          if (confirmed) leaveEdit();
        });
        return;
      }
      leaveEdit();
      return;
    }
    onClose();
  }, [dirty, editing, labels.discard, labels.keepEditing, labels.unsavedBody, labels.unsavedTitle, onClose, saving]);

  useEffect(() => {
    if (visible) {
      backRef.current = handleBack;
    }
  }, [visible, handleBack, backRef]);

  const handleSaved = useCallback(
    (updated: FileInfo) => {
      if (openedRef.current && openedRef.current.id !== updated.id) {
        release(ctx, openedRef.current);
      }
      openedRef.current = updated;
      setFile(updated);
      setDirty(false);
      setEditing(false);
      onFileSaved?.(updated);
    },
    [ctx, onFileSaved],
  );

  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: p.bg, display: visible ? 'flex' : 'none' }]}>
      <View style={[styles.bar, { borderColor: p.border, backgroundColor: p.surface }]}>
        <Icon name="chevron-back" label={labels.back} onPress={handleBack} />
        <Pressable
          accessibilityLabel={labels.path}
          style={{ flex: 1 }}
          onPress={() =>
            showActionSheet({
              title: name,
              subtitle: path,
              cancelLabel: labels.close,
              actions: [
                {
                  label: labels.path,
                  icon: 'copy-outline',
                  onPress: () => {
                    void Clipboard.setStringAsync(path)
                      .then(() => {
                        showToast({
                          tone: 'success',
                          code: 'COPY',
                          title: labels.copied,
                          detail: path,
                        });
                      })
                      .catch(() => {});
                  },
                },
                ...(file && !busy && !editing
                  ? [
                      {
                        label: labels.systemOpen,
                        icon: 'open-outline',
                        onPress: () => void exportFile('system'),
                      },
                    ]
                  : []),
              ],
            })
          }
        >
          <Text
            numberOfLines={1}
            ellipsizeMode="middle"
            style={{ color: p.text, fontWeight: '700', fontSize: 15 }}
          >
            {name}
          </Text>
          {editing ? (
            <Text numberOfLines={1} style={{ color: dirty ? p.accent : p.textMuted, fontSize: 11 }}>
              {dirty ? `${labels.editing} · ${labels.modifiedTag}` : labels.editing}
            </Text>
          ) : (
            file && (
              <Text numberOfLines={1} style={{ color: p.textMuted, fontSize: 11 }}>
                {file.size < 1024
                  ? file.size + ' B'
                  : file.size < 1048576
                    ? (file.size / 1024).toFixed(1) + ' KiB'
                    : (file.size / 1048576).toFixed(1) + ' MiB'}{' '}
                · {new Date(file.modified).toLocaleString()}
              </Text>
            )
          )}
        </Pressable>
        {editing ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={labels.saveFile}
            disabled={!dirty || saving}
            onPress={() => saveRef.current?.()}
            style={({ pressed }) => [
              styles.saveBtn,
              {
                backgroundColor: dirty ? p.accent : p.surfaceElevated,
                borderColor: dirty ? p.accent : p.border,
                opacity: !dirty || saving ? 0.55 : pressed ? 0.8 : 1,
              },
            ]}
          >
            {saving ? (
              <ActivityIndicator size="small" color={dirty ? '#0b1016' : p.accent} />
            ) : (
              <Ionicons name="checkmark" size={16} color={dirty ? '#0b1016' : p.textMuted} />
            )}
            <Text style={[styles.saveBtnText, { color: dirty ? '#0b1016' : p.textMuted }]}>
              {saving ? labels.saving : labels.saveFile}
            </Text>
          </Pressable>
        ) : busy ? (
          <ActivityIndicator style={{ marginHorizontal: 12 }} color={p.accent} />
        ) : (
          <>
            {editable && (
              <Icon
                name="create-outline"
                label={labels.edit}
                onPress={() => {
                  setDirty(false);
                  setEditing(true);
                }}
              />
            )}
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
      {error ? (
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
      ) : editing && editable ? (
        <TextFileEditor
          key={`edit-${file.id}`}
          ctx={ctx}
          file={file}
          labels={labels}
          onSaved={handleSaved}
          onReloadRequest={refresh}
          onDirtyChange={setDirty}
          onSavingChange={setSaving}
          saveRef={saveRef}
        />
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

export function FilePreviewView({
  ctx,
  target,
  initialMode = 'preview',
  onFileSaved,
  onClose,
  externalBackRef,
}: Props & { externalBackRef?: React.MutableRefObject<(() => void) | null> }) {
  const [stack, setStack] = useState<Entry[]>([{ target }]);
  const backRef = useRef<(() => void) | null>(null);
  const pop = useCallback(() => {
    setStack((prev) => {
      if (prev.length <= 1) {
        onClose();
        return prev;
      }
      return prev.slice(0, -1);
    });
  }, [onClose]);
  const handleRequestClose = useCallback(() => {
    if (backRef.current) backRef.current();
    else pop();
  }, [pop]);
  useEffect(() => {
    if (!externalBackRef) return;
    externalBackRef.current = handleRequestClose;
    return () => {
      externalBackRef.current = null;
    };
  }, [externalBackRef, handleRequestClose]);
  const { resolvedLanguage } = useI18n();
  const labels = previewLabels(resolvedLanguage);
  const p = useAppTheme();
  return (
    <View style={{ flex: 1, backgroundColor: p.bg }}>
      {stack.map((item, i) => (
        <EntryView
          key={i}
          ctx={ctx}
          {...item}
          initialMode={i === 0 ? initialMode : 'preview'}
          onFileSaved={onFileSaved}
          visible={i === stack.length - 1}
          onClose={pop}
          backRef={backRef}
          onLink={(e) => {
            if (stack.length >= 5) {
              showToast({
                tone: 'warning',
                code: 'LIMIT',
                title: labels.limit,
              });
              return;
            }
            if (i === stack.length - 1) setStack([...stack, e]);
          }}
        />
      ))}
    </View>
  );
}

export function FilePreview(props: Props) {
  const backRef = useRef<(() => void) | null>(null);
  const p = useAppTheme();
  return (
    <Modal
      visible
      animationType="slide"
      onRequestClose={() => {
        if (dismissActiveFeedback()) return;
        if (backRef.current) backRef.current();
        else props.onClose();
      }}
      supportedOrientations={['portrait', 'landscape']}
    >
      <SafeAreaView style={{ flex: 1, backgroundColor: p.bg }}>
        <FilePreviewView {...props} externalBackRef={backRef} />
      </SafeAreaView>
      <FeedbackHost active />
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
    paddingRight: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  icon: { width: 42, height: 44, alignItems: 'center', justifyContent: 'center' },
  saveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    height: 34,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    marginLeft: 6,
  },
  saveBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
  notice: { padding: 28, flex: 1, justifyContent: 'center', alignItems: 'center', gap: 18 },
});
