import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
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
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../lib/appTheme';
import {
  type Context,
  type FileInfo,
  readTextForEdit,
  saveFile,
} from '../../lib/preview/client';
import { errorLabel, type Labels } from '../../lib/preview/labels';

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
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [fontSize, setFontSize] = useState(13);
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);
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
    setUndoStack([]);
    setRedoStack([]);
    void readTextForEdit(ctx, file, controller.signal)
      .then((text) => {
        if (controller.signal.aborted) return;
        setOriginal(text);
        setDraft(text);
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
    setDraft((prev) => {
      if (prev === nextText) return prev;
      if (recordHistory) {
        setUndoStack((stack) => (stack.length >= 50 ? [...stack.slice(1), prev] : [...stack, prev]));
        setRedoStack([]);
      }
      return nextText;
    });
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((stack) => {
      if (!stack.length) return stack;
      const previous = stack[stack.length - 1];
      setRedoStack((redo) => [...redo.slice(-49), draftRef.current]);
      setDraft(previous);
      return stack.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((stack) => {
      if (!stack.length) return stack;
      const next = stack[stack.length - 1];
      setUndoStack((undo) => [...undo.slice(-49), draftRef.current]);
      setDraft(next);
      return stack.slice(0, -1);
    });
  }, []);

  const insertToken = useCallback(
    (insert: string) => {
      const { start, end } = selectionRef.current;
      const current = draftRef.current;
      const safeStart = Math.max(0, Math.min(start, current.length));
      const safeEnd = Math.max(safeStart, Math.min(end, current.length));
      const next = current.slice(0, safeStart) + insert + current.slice(safeEnd);
      applyChange(next, true);
      inputRef.current?.focus();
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
          Alert.alert(labels.conflictTitle, labels.conflictBody, [
            { text: labels.keepEditing, style: 'cancel' },
            { text: labels.reloadDisk, onPress: onReloadRequest },
            {
              text: labels.overwrite,
              style: 'destructive',
              onPress: () => void performSave(true),
            },
          ]);
        } else {
          Alert.alert(labels.saveFile, errorLabel(labels, e));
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
              onPress={() => insertToken(tok.insert)}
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
