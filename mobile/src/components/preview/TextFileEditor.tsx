import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useAppTheme } from '../../lib/appTheme';
import { showDialog, showToast } from '../../lib/feedback';
import {
  type Context,
  type FileInfo,
  readTextForEdit,
  saveFile,
} from '../../lib/preview/client';
import { errorLabel, type Labels } from '../../lib/preview/labels';
import {
  applyEditorChange,
  createEditorHistory,
  insertEditorToken,
  redoEditorChange,
  undoEditorChange,
} from '../../lib/preview/textEditorState';

type Props = {
  ctx: Context;
  file: FileInfo;
  labels: Labels;
  onSaved: (updated: FileInfo) => void;
  onReloadRequest: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  saveRef: React.MutableRefObject<(() => void) | null>;
};

const QUICK_TOKENS = [
  { label: 'Tab', insert: '  ' },
  { label: '{ }', insert: '{}', offset: 1 },
  { label: '( )', insert: '()', offset: 1 },
  { label: '[ ]', insert: '[]', offset: 1 },
  { label: '"', insert: '"' },
  { label: "'", insert: "'" },
  { label: '`', insert: '`' },
  { label: '/', insert: '/' },
  { label: '=', insert: '=' },
  { label: ':', insert: ':' },
] as const;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1048576).toFixed(1)} MiB`;
}

export function TextFileEditor({
  ctx,
  file,
  labels,
  onSaved,
  onReloadRequest,
  onDirtyChange,
  onSavingChange,
  saveRef,
}: Props) {
  const p = useAppTheme();
  const [original, setOriginal] = useState<string | null>(null);
  const [history, setHistory] = useState(() => createEditorHistory(''));
  const { draft, undoStack, redoStack } = history;
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [fontSize, setFontSize] = useState(13);
  const selectionRef = useRef({ start: 0, end: 0 });
  const inputRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const savingRef = useRef(false);
  const draftRef = useRef('');
  const abortRef = useRef<AbortController | null>(null);

  draftRef.current = draft;

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current = controller;
    setOriginal(null);
    setError('');
    setHistory(createEditorHistory(''));
    void readTextForEdit(ctx, file, controller.signal)
      .then((text) => {
        if (controller.signal.aborted) return;
        setOriginal(text);
        setHistory(createEditorHistory(text));
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setError(errorLabel(labels, e));
      });
    return () => controller.abort();
  }, [ctx, file, labels]);

  const dirty = original !== null && draft !== original;

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    onSavingChange(saving);
  }, [saving, onSavingChange]);

  const applyChange = useCallback((nextText: string, recordHistory = true) => {
    setHistory((prev) => applyEditorChange(prev, nextText, recordHistory));
  }, []);

  const handleUndo = useCallback(() => {
    setHistory(undoEditorChange);
  }, []);

  const handleRedo = useCallback(() => {
    setHistory(redoEditorChange);
  }, []);

  const insertToken = useCallback(
    (insert: string, offset?: number) => {
      const { text: next, cursor } = insertEditorToken(
        draftRef.current,
        selectionRef.current,
        insert,
        offset,
      );
      selectionRef.current = { start: cursor, end: cursor };
      applyChange(next, true);
      inputRef.current?.focus();
      requestAnimationFrame(() => {
        inputRef.current?.setSelection(cursor, cursor);
      });
    },
    [applyChange],
  );

  const performSave = useCallback(
    async (force = false) => {
      if (original === null || savingRef.current) return;
      const signal = abortRef.current?.signal;
      if (!signal || signal.aborted) return;
      savingRef.current = true;
      setSaving(true);
      try {
        const updated = await saveFile(
          ctx,
          file.path,
          draftRef.current,
          signal,
          force ? '' : file.version,
        );
        if (signal.aborted) return;
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        setOriginal(draftRef.current);
        onSaved(updated);
      } catch (e) {
        if (signal.aborted) return;
        if (e instanceof Error && e.message === 'changed' && !force) {
          showDialog({
            title: labels.conflictTitle,
            message: labels.conflictBody,
            actions: [
              {
                label: labels.reloadDisk,
                tone: 'primary',
                onPress: onReloadRequest,
              },
              {
                label: labels.overwrite,
                tone: 'danger',
                onPress: () => void performSave(true),
              },
              {
                label: labels.keepEditing,
                tone: 'default',
              },
            ],
          });
        } else {
          showToast({
            tone: 'danger',
            code: 'ERR',
            title: labels.saveFile,
            detail: errorLabel(labels, e),
          });
        }
      } finally {
        savingRef.current = false;
        if (!signal.aborted) setSaving(false);
      }
    },
    [ctx, file.path, file.version, labels, onReloadRequest, onSaved, original],
  );

  useEffect(() => {
    saveRef.current = () => {
      void performSave(false);
    };
    return () => {
      saveRef.current = null;
    };
  }, [performSave, saveRef]);

  if (error) {
    return (
      <View style={styles.center}>
        <Ionicons name="alert-circle-outline" size={36} color={p.textMuted} />
        <Text style={[styles.errorText, { color: p.text }]}>{error}</Text>
      </View>
    );
  }

  if (original === null) {
    return <ActivityIndicator style={{ flex: 1 }} color={p.accent} />;
  }

  const lineCount = draft.length === 0 ? 0 : draft.split('\n').length;
  const byteCount = new TextEncoder().encode(draft).length;

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 96 : 0}
    >
      <View
        style={[
          styles.metaBar,
          { backgroundColor: p.surface, borderBottomColor: p.border },
        ]}
      >
        <View style={styles.metaLeft}>
          <Text style={[styles.metaText, { color: p.textMuted }]}>
            {lineCount} {labels.linesLabel} · {formatBytes(byteCount)}
          </Text>
          {dirty && (
            <View
              style={[
                styles.modifiedBadge,
                { backgroundColor: `${p.accent}22`, borderColor: `${p.accent}55` },
              ]}
            >
              <Text style={[styles.modifiedBadgeText, { color: p.accent }]}>
                {labels.modifiedTag}
              </Text>
            </View>
          )}
        </View>
        <View style={styles.fontControls}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Decrease font size"
            onPress={() => setFontSize((n) => Math.max(10, n - 1))}
            style={[styles.miniBtn, { borderColor: p.border, backgroundColor: p.surfaceElevated }]}
          >
            <Text style={[styles.miniBtnText, { color: p.text }]}>A-</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Increase font size"
            onPress={() => setFontSize((n) => Math.min(20, n + 1))}
            style={[styles.miniBtn, { borderColor: p.border, backgroundColor: p.surfaceElevated }]}
          >
            <Text style={[styles.miniBtnText, { color: p.text }]}>A+</Text>
          </Pressable>
        </View>
      </View>

      <TextInput
        ref={inputRef}
        value={draft}
        onChangeText={(text) => applyChange(text, true)}
        onSelectionChange={(e) => {
          selectionRef.current = e.nativeEvent.selection;
        }}
        multiline
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        textAlignVertical="top"
        editable={!saving}
        scrollEnabled
        selectionColor={p.accent}
        style={[
          styles.editor,
          {
            color: p.text,
            backgroundColor: p.bg,
            fontSize,
            lineHeight: Math.round(fontSize * 1.5),
          },
        ]}
      />

      <View
        style={[
          styles.accessoryBar,
          { backgroundColor: p.surface, borderTopColor: p.border },
        ]}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          contentContainerStyle={styles.accessoryContent}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={labels.undo}
            disabled={!undoStack.length || saving}
            onPress={handleUndo}
            style={[
              styles.keyChip,
              {
                borderColor: p.border,
                backgroundColor: p.surfaceElevated,
                opacity: undoStack.length && !saving ? 1 : 0.4,
              },
            ]}
          >
            <Ionicons name="arrow-undo-outline" size={15} color={p.text} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={labels.redo}
            disabled={!redoStack.length || saving}
            onPress={handleRedo}
            style={[
              styles.keyChip,
              {
                borderColor: p.border,
                backgroundColor: p.surfaceElevated,
                opacity: redoStack.length && !saving ? 1 : 0.4,
              },
            ]}
          >
            <Ionicons name="arrow-redo-outline" size={15} color={p.text} />
          </Pressable>
          {QUICK_TOKENS.map((tok) => (
            <Pressable
              key={tok.label}
              accessibilityRole="button"
              disabled={saving}
              onPress={() => insertToken(tok.insert, 'offset' in tok ? tok.offset : undefined)}
              style={({ pressed }) => [
                styles.keyChip,
                {
                  borderColor: p.border,
                  backgroundColor: pressed ? `${p.accent}22` : p.surfaceElevated,
                },
              ]}
            >
              <Text style={[styles.keyChipText, { color: p.text }]}>{tok.label}</Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
    gap: 14,
  },
  errorText: {
    fontSize: 15,
    textAlign: 'center',
  },
  metaBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  metaLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  metaText: {
    fontSize: 12,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  modifiedBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  modifiedBadgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  fontControls: {
    flexDirection: 'row',
    gap: 6,
  },
  miniBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  miniBtnText: {
    fontSize: 12,
    fontWeight: '600',
  },
  editor: {
    flex: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  accessoryBar: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingVertical: 6,
  },
  accessoryContent: {
    paddingHorizontal: 10,
    gap: 6,
    alignItems: 'center',
  },
  keyChip: {
    minWidth: 36,
    height: 32,
    paddingHorizontal: 10,
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyChipText: {
    fontSize: 13,
    fontWeight: '600',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
});
