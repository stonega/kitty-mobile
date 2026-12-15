import React, { useEffect, useMemo, useState } from 'react';
import {
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { readerLines, type LinkRequest } from '../lib/fileLinks';
import { KittyLoader } from './KittyLoader';

interface PlainTextReaderProps {
  onLinks: (request: LinkRequest) => void;
  listLinksRef: React.RefObject<(() => void) | null>;
  ansi: string;
  fontSize?: number;
  onClose?: () => void;
  onLoadFullScrollback?: () => Promise<string | null>;
}

/**
 * Strips ANSI escape sequences (CSI, OSC, DCS/SOS/PM/APC, 2-byte ESC, and stray control chars)
 * so terminal output renders cleanly as selectable plain text.
 */
export function stripAnsi(input: string): string {
  if (!input) return '';
  return input
    // OSC sequences: ESC ] ... (BEL | ST)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    // DCS, SOS, PM, APC sequences: ESC [PX^_] ... (ST | BEL)
    .replace(/\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07)/g, '')
    // CSI sequences: ESC [ <params> <intermediates> <final>
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    // 8-bit CSI sequences
    .replace(/\x9b[0-?]*[ -/]*[@-~]/g, '')
    // Character set designation & 3-byte ESC sequences
    .replace(/\x1b[()*+\-./][0-9A-Za-z]/g, '')
    // Remaining 2-byte ESC sequences
    .replace(/\x1b[@-Z\\-_]/g, '')
    // Normalize line endings
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Strip remaining C0 control characters except \n and \t
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    // Trim trailing whitespace-only lines
    .replace(/\n+$/, '');
}

function renderHighlightedLine(
  line: string,
  lowerQuery: string,
  lineIdx: number
): React.ReactNode[] {
  if (!lowerQuery) return [line];
  const lowerLine = line.toLowerCase();
  const queryLen = lowerQuery.length;
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let matchIdx = 0;

  while (cursor < line.length) {
    const found = lowerLine.indexOf(lowerQuery, cursor);
    if (found === -1) {
      parts.push(line.slice(cursor));
      break;
    }
    if (found > cursor) {
      parts.push(line.slice(cursor, found));
    }
    parts.push(
      <Text key={`m-${lineIdx}-${matchIdx++}`} style={styles.highlight}>
        {line.slice(found, found + queryLen)}
      </Text>
    );
    cursor = found + queryLen;
  }

  return parts;
}

export function PlainTextReader({
  ansi,
  fontSize = 12,
  onClose,
  onLoadFullScrollback,
  onLinks,
  listLinksRef,
}: PlainTextReaderProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [filterOnly, setFilterOnly] = useState(false);
  const [fullScrollbackText, setFullScrollbackText] = useState<string | null>(null);
  const [loadingFull, setLoadingFull] = useState(false);

  const lines = useMemo(
    () => readerLines((fullScrollbackText ?? ansi).replace(/\n+$/, ''), stripAnsi),
    [fullScrollbackText, ansi]
  );
  const plainText = useMemo(() => lines.map(row => row.text).join('\n'), [lines]);
  const lineCount = plainText ? lines.length : 0;
  const trimmedQuery = searchQuery.trim();
  const lowerQuery = trimmedQuery.toLowerCase();
  const matchedLines = useMemo(() => lowerQuery
    ? lines.filter(row => row.text.toLowerCase().includes(lowerQuery))
    : lines, [lines, lowerQuery]);
  const matchCount = lowerQuery ? matchedLines.length : 0;
  const displayed = filterOnly ? matchedLines : lines;
  useEffect(() => {
    listLinksRef.current = () => onLinks({
      mode: 'list',
      links: displayed.flatMap(({ links, text }) => links.map(({ start, end, target }) => ({
        target, label: text.slice(start, end),
      }))),
    });
    return () => { listLinksRef.current = null; };
  }, [displayed, listLinksRef, onLinks]);
  const renderedContent = useMemo(() => {
    if (!plainText || !displayed.length) return null;
    const nodes: React.ReactNode[] = [];
    let key = 0;
    displayed.forEach(({ text, links }, i) => {
      if (i) nodes.push('\n');
      let from = 0;
      for (const { start, end, target } of links) {
        if (from < start) nodes.push(...renderHighlightedLine(text.slice(from, start), lowerQuery, key++));
        const label = text.slice(start, end);
        nodes.push(
          <Text key={'link-' + key++} accessibilityRole="link"
            style={{ color: '#79c0ff', textDecorationLine: 'underline' }}
            onPress={() => onLinks({ mode: 'tap', links: [{ target, label }] })}
            onLongPress={() => onLinks({ mode: 'menu', links: [{ target, label }] })}>
            {renderHighlightedLine(label, lowerQuery, key++)}
          </Text>
        );
        from = end;
      }
      nodes.push(...renderHighlightedLine(text.slice(from), lowerQuery, key++));
    });
    return nodes;
  }, [plainText, displayed, lowerQuery, onLinks]);

  const handleShare = async () => {
    const textToShare =
      lowerQuery && filterOnly ? matchedLines.map(row => row.text).join('\n') : plainText;
    if (!textToShare) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    try {
      await Share.share({ message: textToShare });
    } catch {
      // ignore share dismissal or error
    }
  };

  const handleToggleFilter = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setFilterOnly((v) => !v);
  };

  const handleToggleFullScrollback = async () => {
    if (!onLoadFullScrollback || loadingFull) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    if (fullScrollbackText !== null) {
      setFullScrollbackText(null);
      return;
    }
    setLoadingFull(true);
    try {
      const loaded = await onLoadFullScrollback();
      if (loaded !== null) {
        setFullScrollbackText(loaded);
      }
    } catch {
      // ignore load errors
    } finally {
      setLoadingFull(false);
    }
  };

  const readerFontSize = Math.max(11, Math.min(18, fontSize + 1));

  return (
    <View style={styles.container}>
      <View style={styles.toolbar}>
        <View style={styles.toolbarLeft}>
          <Ionicons name="document-text-outline" size={15} color="#79c0ff" />
          <Text style={styles.toolbarTitle} numberOfLines={1}>
            Plain-Text Reader
          </Text>
          <Text style={styles.toolbarMeta} numberOfLines={1}>
            {lineCount} lines{fullScrollbackText !== null ? ' · Full' : ''}
          </Text>
        </View>

        <View style={styles.toolbarActions}>
          {onLoadFullScrollback && (
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={handleToggleFullScrollback}
              disabled={loadingFull}
              style={[
                styles.fullLogBtn,
                fullScrollbackText !== null && styles.fullLogBtnActive,
                loadingFull && styles.shareBtnDisabled,
              ]}
              accessibilityLabel={
                fullScrollbackText !== null
                  ? 'Return to live screen text'
                  : 'Load full scrollback log'
              }
            >
              {loadingFull ? (
                <KittyLoader size="xs" />
              ) : (
                <Ionicons
                  name="albums-outline"
                  size={13}
                  color={fullScrollbackText !== null ? '#79c0ff' : '#c9d1d9'}
                />
              )}
              <Text
                style={[
                  styles.fullLogBtnText,
                  fullScrollbackText !== null && styles.fullLogBtnTextActive,
                ]}
              >
                Full Log
              </Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={handleShare}
            disabled={!plainText || (Boolean(lowerQuery) && filterOnly && matchCount === 0)}
            style={[
              styles.shareBtn,
              (!plainText || (Boolean(lowerQuery) && filterOnly && matchCount === 0)) &&
                styles.shareBtnDisabled,
            ]}
          >
            <Ionicons name="share-outline" size={14} color="#e6edf3" />
            <Text style={styles.shareBtnText}>Share / Copy</Text>
          </TouchableOpacity>

          {onClose && (
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={onClose}
              style={styles.closeBtn}
            >
              <Ionicons name="close" size={16} color="#8b949e" />
            </TouchableOpacity>
          )}
        </View>
      </View>

      <View style={styles.searchRow}>
        <View style={styles.searchInputWrap}>
          <Ionicons name="search-outline" size={14} color="#8b949e" />
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="Search or grep lines..."
            placeholderTextColor="#6e7681"
            style={styles.searchInput}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity
              onPress={() => setSearchQuery('')}
              hitSlop={8}
              style={styles.clearBtn}
              accessibilityLabel="Clear search"
            >
              <Ionicons name="close-circle" size={15} color="#8b949e" />
            </TouchableOpacity>
          )}
        </View>

        {lowerQuery.length > 0 && (
          <Text style={styles.matchCount}>
            {matchCount} {matchCount === 1 ? 'match' : 'matches'}
          </Text>
        )}

        <TouchableOpacity
          activeOpacity={0.75}
          onPress={handleToggleFilter}
          style={[styles.filterBtn, filterOnly && styles.filterBtnActive]}
          accessibilityLabel={filterOnly ? 'Show all lines' : 'Filter matching lines'}
        >
          <Ionicons
            name="funnel-outline"
            size={13}
            color={filterOnly ? '#79c0ff' : '#8b949e'}
          />
          <Text style={[styles.filterBtnText, filterOnly && styles.filterBtnTextActive]}>
            Filter
          </Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator
        keyboardShouldPersistTaps="handled"
      >
        {renderedContent !== null ? (
          <Text
            selectable
            style={[
              styles.text,
              { fontSize: readerFontSize, lineHeight: Math.round(readerFontSize * 1.45) },
            ]}
          >
            {renderedContent}
          </Text>
        ) : (
          <Text style={styles.emptyText}>
            {plainText
              ? `No lines matching "${trimmedQuery}"`
              : '(No terminal output yet)'}
          </Text>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0d1117',
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 7,
    backgroundColor: '#161b22',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#30363d',
    gap: 8,
  },
  toolbarLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
  },
  toolbarTitle: {
    color: '#e6edf3',
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  toolbarMeta: {
    color: '#8b949e',
    fontSize: 11,
  },
  toolbarActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  fullLogBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 7,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  fullLogBtnActive: {
    backgroundColor: '#1f6feb22',
    borderColor: '#388bfd',
  },
  fullLogBtnText: {
    color: '#c9d1d9',
    fontSize: 11,
    fontWeight: '600',
  },
  fullLogBtnTextActive: {
    color: '#79c0ff',
  },
  shareBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
    backgroundColor: '#1f6feb',
  },
  shareBtnDisabled: {
    opacity: 0.45,
  },
  shareBtnText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '600',
  },
  closeBtn: {
    width: 28,
    height: 28,
    borderRadius: 7,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: '#12171e',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#30363d',
  },
  searchInputWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 30,
    paddingHorizontal: 8,
    borderRadius: 7,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  searchInput: {
    flex: 1,
    color: '#e6edf3',
    fontSize: 12,
    paddingVertical: 0,
  },
  clearBtn: {
    padding: 2,
  },
  matchCount: {
    color: '#8b949e',
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  filterBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 30,
    paddingHorizontal: 8,
    borderRadius: 7,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  filterBtnActive: {
    backgroundColor: '#1f6feb22',
    borderColor: '#388bfd',
  },
  filterBtnText: {
    color: '#8b949e',
    fontSize: 11,
    fontWeight: '600',
  },
  filterBtnTextActive: {
    color: '#79c0ff',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 12,
    paddingBottom: 24,
  },
  text: {
    color: '#e6edf3',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  highlight: {
    backgroundColor: '#d2992244',
    color: '#f2cc60',
    fontWeight: '700',
  },
  emptyText: {
    color: '#8b949e',
    fontSize: 13,
    textAlign: 'center',
    marginTop: 24,
  },
});
