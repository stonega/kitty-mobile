import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import Ionicons from '@expo/vector-icons/Ionicons';
import { MONO_FONT, useAppTheme } from '../lib/appTheme';
import type { SlashAgentId } from '../lib/agentDetect';
import {
  analyzeCommandInput,
  buildLocalSuggestions,
  buildPathSuggestions,
  mergeSuggestions,
  type AutocompleteItem,
} from '../lib/commandAutocomplete';
import { listDirectory, type Context as PreviewContext, type DirEntry } from '../lib/preview/client';
import { loadCommandHistory, loadCustomSlashCommands } from '../lib/promptStore';
import { mergeSlashCommands, type SlashCommandItem } from '../lib/slashCommands';

const DIR_CACHE_TTL_MS = 12_000;
const DIR_ERROR_TTL_MS = 4_000;
const MAX_CACHE_ENTRIES = 40;
const FETCH_DEBOUNCE_MS = 90;

interface CacheEntry {
  entries: DirEntry[];
  expiresAt: number;
}

interface CommandAutocompleteBarProps {
  visible: boolean;
  text: string;
  cwd?: string;
  agentId?: SlashAgentId;
  getPreviewContext?: () => PreviewContext;
  historyVersion: number;
  onApply: (nextText: string) => void;
}

function itemIcon(item: AutocompleteItem): React.ComponentProps<typeof Ionicons>['name'] {
  switch (item.kind) {
    case 'dir':
      return 'folder-outline';
    case 'file':
      if (item.fileKind === 'code' || item.fileKind === 'diff' || item.fileKind === 'html') {
        return 'code-slash-outline';
      }
      if (item.fileKind === 'image' || item.fileKind === 'svg') return 'image-outline';
      return 'document-text-outline';
    case 'history':
      return 'time-outline';
    case 'command':
    case 'subcommand':
      return 'terminal-outline';
    case 'slash':
      return 'flash-outline';
  }
}

export function CommandAutocompleteBar({
  visible,
  text,
  cwd = '',
  agentId,
  getPreviewContext,
  historyVersion,
  onApply,
}: CommandAutocompleteBarProps) {
  const palette = useAppTheme();
  const [history, setHistory] = useState<string[]>([]);
  const [customSlashCommands, setCustomSlashCommands] = useState<SlashCommandItem[]>([]);
  const [dirState, setDirState] = useState<{ key: string; entries: DirEntry[] }>({
    key: '',
    entries: [],
  });
  const cacheRef = useRef<Map<string, CacheEntry>>(new Map());
  const loadedVersionRef = useRef<number | null>(null);

  useEffect(() => {
    if (!visible) return;
    if (loadedVersionRef.current === historyVersion) return;
    let active = true;
    void Promise.all([loadCommandHistory(), loadCustomSlashCommands()]).then(([hist, custom]) => {
      if (!active) return;
      loadedVersionRef.current = historyVersion;
      setHistory(hist.map((entry) => entry.text));
      setCustomSlashCommands(custom);
    });
    return () => {
      active = false;
    };
  }, [visible, historyVersion]);

  const slashCommands = useMemo(
    () => mergeSlashCommands(customSlashCommands, agentId),
    [customSlashCommands, agentId],
  );

  const analysis = useMemo(
    () => (visible ? analyzeCommandInput(text) : analyzeCommandInput('')),
    [visible, text],
  );

  const pathQuery = analysis.pathQuery;
  const pathDirPath = pathQuery ? pathQuery.dirPath : null;
  const dirKey = pathDirPath !== null && getPreviewContext ? `${cwd}\0${pathDirPath}` : '';

  useEffect(() => {
    if (!visible || pathDirPath === null || !getPreviewContext || Platform.OS === 'web') {
      return;
    }

    const ctx = getPreviewContext();
    const cacheKey = `${ctx.base}|${ctx.socket}|${ctx.id}|${ctx.pid}|${ctx.cwd}|${pathDirPath}`;
    const now = Date.now();
    const cached = cacheRef.current.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      setDirState({ key: dirKey, entries: cached.entries });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      void listDirectory(ctx, pathDirPath, controller.signal)
        .then((listing) => {
          if (controller.signal.aborted) return;
          if (cacheRef.current.size >= MAX_CACHE_ENTRIES) {
            const firstKey = cacheRef.current.keys().next().value;
            if (firstKey !== undefined) cacheRef.current.delete(firstKey);
          }
          cacheRef.current.set(cacheKey, {
            entries: listing.entries,
            expiresAt: Date.now() + DIR_CACHE_TTL_MS,
          });
          setDirState({ key: dirKey, entries: listing.entries });
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          cacheRef.current.set(cacheKey, {
            entries: [],
            expiresAt: Date.now() + DIR_ERROR_TTL_MS,
          });
          setDirState({ key: dirKey, entries: [] });
        });
    }, FETCH_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [visible, pathDirPath, dirKey, getPreviewContext]);

  const items = useMemo(() => {
    if (!visible || !text.trim()) return [];
    const localItems = buildLocalSuggestions(text, analysis, { history, slashCommands, agentId });
    const activeEntries = pathQuery && dirState.key === dirKey ? dirState.entries : [];
    const pathItems = pathQuery ? buildPathSuggestions(text, pathQuery, activeEntries) : [];
    return mergeSuggestions(pathItems, localItems);
  }, [visible, text, analysis, history, slashCommands, agentId, pathQuery, dirState, dirKey]);

  if (!visible || items.length === 0) return null;

  return (
    <View
      style={[
        styles.strip,
        { backgroundColor: palette.bg, borderBottomColor: palette.border },
      ]}
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        contentContainerStyle={styles.content}
      >
        {items.map((item) => {
          const isAccent = item.kind === 'dir' || item.kind === 'slash';
          return (
            <TouchableOpacity
              key={item.id}
              activeOpacity={0.75}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                onApply(item.nextText);
              }}
              style={[
                styles.chip,
                {
                  backgroundColor: palette.surfaceElevated,
                  borderColor: isAccent ? `${palette.accent}55` : palette.border,
                },
              ]}
              accessibilityLabel={`Autocomplete ${item.label}`}
            >
              <Ionicons
                name={itemIcon(item)}
                size={13}
                color={isAccent ? palette.accent : palette.textMuted}
              />
              <Text
                style={[
                  styles.chipText,
                  { color: item.kind === 'history' ? palette.textMuted : palette.text },
                ]}
                numberOfLines={1}
              >
                {item.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  strip: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  content: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 6,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    maxWidth: 220,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 4,
    borderWidth: 1,
  },
  chipText: {
    flexShrink: 1,
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: '600',
  },
});
