import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useAppTheme } from '../../lib/appTheme';
import {
  dismissActiveFeedback,
  showActionSheet,
  showToast,
  type FeedbackSheetAction,
} from '../../lib/feedback';
import { FeedbackHost } from '../FeedbackHost';
import { useI18n } from '../../lib/i18n';
import {
  type Context,
  type DirEntry,
  type DirListing,
  isEditableFile,
  listDirectory,
} from '../../lib/preview/client';
import { errorLabel, previewLabels } from '../../lib/preview/labels';
import type { PreviewTarget } from '../../lib/fileLinks';
import { FilePreviewView } from './FilePreview';

type Props = {
  ctx: Context;
  onClose: () => void;
  onSendPath?: (path: string) => void;
};

type Crumb = { label: string; path: string };

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MiB`;
  return `${(bytes / 1073741824).toFixed(1)} GiB`;
}

function formatDate(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return sameYear ? `${mm}-${dd} ${hh}:${min}` : `${d.getFullYear()}-${mm}-${dd}`;
}

function entryIcon(entry: DirEntry): keyof typeof Ionicons.glyphMap {
  if (entry.is_dir) return 'folder';
  switch (entry.kind) {
    case 'markdown':
    case 'text':
      return 'document-text-outline';
    case 'code':
    case 'diff':
    case 'html':
    case 'notebook':
      return 'code-slash-outline';
    case 'config':
      return 'settings-outline';
    case 'image':
    case 'svg':
      return 'image-outline';
    case 'video':
      return 'videocam-outline';
    case 'audio':
      return 'musical-notes-outline';
    case 'table':
      return 'grid-outline';
    case 'archive':
      return 'archive-outline';
    case 'sqlite':
      return 'server-outline';
    case 'mermaid':
      return 'git-network-outline';
    default:
      return 'document-outline';
  }
}

function entryBadge(entry: DirEntry): string {
  if (entry.is_dir) return '';
  const ext = entry.name.includes('.') ? entry.name.split('.').pop()?.toUpperCase() : '';
  if (ext && ext.length <= 5) return ext;
  switch (entry.kind) {
    case 'markdown':
      return 'MD';
    case 'image':
      return 'IMG';
    case 'video':
      return 'VID';
    case 'audio':
      return 'AUD';
    case 'archive':
      return 'ZIP';
    case 'sqlite':
      return 'DB';
    default:
      return '';
  }
}

function buildCrumbs(fullPath: string): Crumb[] {
  const clean = fullPath.replace(/\/+$/, '');
  if (!clean || clean === '/') return [];
  const parts = clean.split('/').filter(Boolean);
  const crumbs: Crumb[] = [];
  let acc = '';
  for (const part of parts) {
    acc += '/' + part;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

function shellQuotePath(path: string): string {
  if (/^[a-zA-Z0-9._/@~+-]+$/.test(path)) return path;
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

export function FileBrowser({ ctx, onClose, onSendPath }: Props) {
  const p = useAppTheme();
  const { resolvedLanguage } = useI18n();
  const labels = previewLabels(resolvedLanguage);

  const [currentPath, setCurrentPath] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [listing, setListing] = useState<DirListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [reload, setReload] = useState(0);
  const [activePreview, setActivePreview] = useState<{
    target: PreviewTarget;
    mode: 'preview' | 'edit';
  } | null>(null);
  const previewBackRef = useRef<(() => void) | null>(null);
  const crumbsRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void listDirectory(ctx, currentPath, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setListing(data);
        setLoading(false);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setError(errorLabel(labels, e));
        setLoading(false);
      });
    return () => controller.abort();
  }, [ctx, currentPath, reload, labels]);

  const navigateTo = useCallback(
    (nextPath: string, pushHistory = true) => {
      if (pushHistory && listing?.path && listing.path !== nextPath) {
        setHistory((prev) => [...prev.slice(-19), listing.path]);
      }
      setQuery('');
      setCurrentPath(nextPath);
    },
    [listing?.path],
  );

  const handleBack = useCallback(() => {
    if (history.length > 0) {
      const prev = history[history.length - 1];
      setHistory((h) => h.slice(0, -1));
      setQuery('');
      setCurrentPath(prev);
      return;
    }
    onClose();
  }, [history, onClose]);

  const visibleEntries = useMemo(() => {
    const raw = listing?.entries ?? [];
    const q = query.trim().toLowerCase();
    return raw.filter((item) => {
      if (!showHidden && item.name.startsWith('.')) return false;
      if (q && !item.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [listing?.entries, query, showHidden]);

  const crumbs = useMemo(() => buildCrumbs(listing?.path || ctx.cwd || ''), [listing?.path, ctx.cwd]);
  const titleName = crumbs.length ? crumbs[crumbs.length - 1].label : labels.files;
  const awayFromCwd = !!listing?.cwd && !!listing?.path && listing.path !== listing.cwd;

  const openActions = useCallback(
    (item: DirEntry) => {
      const editable =
        !item.is_dir &&
        isEditableFile({ kind: item.kind || 'code', path: item.path, size: item.size });
      const actions: FeedbackSheetAction[] = [];
      if (!item.is_dir) {
        actions.push({
          label: labels.open,
          icon: 'eye-outline',
          onPress: () => setActivePreview({ target: { path: item.path }, mode: 'preview' }),
        });
      }
      if (editable) {
        actions.push({
          label: labels.edit,
          icon: 'create-outline',
          onPress: () => setActivePreview({ target: { path: item.path }, mode: 'edit' }),
        });
      }
      if (onSendPath) {
        actions.push({
          label: labels.sendPath,
          icon: 'terminal-outline',
          onPress: () => {
            onClose();
            onSendPath(shellQuotePath(item.path) + ' ');
          },
        });
      }
      actions.push({
        label: labels.path,
        icon: 'copy-outline',
        onPress: () => {
          void Clipboard.setStringAsync(item.path)
            .then(() =>
              showToast({
                tone: 'success',
                code: 'COPY',
                title: labels.copied,
                detail: item.path,
              })
            )
            .catch(() => {});
        },
      });
      showActionSheet({
        title: item.name,
        subtitle: item.path,
        actions,
        cancelLabel: labels.close,
      });
    },
    [labels, onClose, onSendPath],
  );

  const renderItem = useCallback(
    ({ item }: { item: DirEntry }) => {
      const badge = entryBadge(item);
      const editable =
        !item.is_dir &&
        isEditableFile({ kind: item.kind || 'code', path: item.path, size: item.size });
      return (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            if (item.is_dir) {
              navigateTo(item.path, true);
            } else {
              setActivePreview({ target: { path: item.path }, mode: 'preview' });
            }
          }}
          onLongPress={() => openActions(item)}
          style={({ pressed }) => [
            styles.row,
            {
              borderBottomColor: p.border,
              backgroundColor: pressed ? p.surfaceElevated : p.bg,
            },
          ]}
        >
          <View
            style={[
              styles.iconBox,
              {
                backgroundColor: item.is_dir ? `${p.accent}1f` : p.surface,
                borderColor: item.is_dir ? `${p.accent}44` : p.border,
              },
            ]}
          >
            <Ionicons
              name={entryIcon(item)}
              size={18}
              color={item.is_dir ? p.accent : p.textMuted}
            />
          </View>
          <View style={styles.rowBody}>
            <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.rowName, { color: p.text }]}>
              {item.name}
            </Text>
            <Text numberOfLines={1} style={[styles.rowMeta, { color: p.textMuted }]}>
              {item.is_dir ? formatDate(item.modified) : `${formatSize(item.size)} · ${formatDate(item.modified)}`}
            </Text>
          </View>
          {!!badge && (
            <View
              style={[
                styles.kindBadge,
                {
                  backgroundColor: editable ? `${p.accent}16` : p.surface,
                  borderColor: editable ? `${p.accent}40` : p.border,
                },
              ]}
            >
              <Text style={[styles.kindBadgeText, { color: editable ? p.accent : p.textMuted }]}>
                {badge}
              </Text>
            </View>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={item.name}
            hitSlop={8}
            onPress={() => openActions(item)}
            style={styles.moreBtn}
          >
            <Ionicons
              name={item.is_dir ? 'chevron-forward' : 'ellipsis-vertical'}
              size={16}
              color={p.textMuted}
            />
          </Pressable>
        </Pressable>
      );
    },
    [navigateTo, openActions, p],
  );

  return (
    <Modal
      visible
      animationType="slide"
      onRequestClose={() => {
        if (dismissActiveFeedback()) return;
        if (activePreview) {
          if (previewBackRef.current) previewBackRef.current();
          else setActivePreview(null);
          return;
        }
        handleBack();
      }}
      supportedOrientations={['portrait', 'landscape']}
    >
      <SafeAreaView style={{ flex: 1, backgroundColor: p.bg }}>
        <View style={{ flex: 1 }}>
        {/* Header Bar */}
        <View style={[styles.header, { backgroundColor: p.surface, borderBottomColor: p.border }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={history.length ? labels.back : labels.close}
            onPress={handleBack}
            style={({ pressed }) => [styles.headerIcon, { opacity: pressed ? 0.5 : 1 }]}
          >
            <Ionicons name={history.length ? 'chevron-back' : 'close'} size={22} color={p.accent} />
          </Pressable>

          <View style={styles.headerTitleBox}>
            <Text numberOfLines={1} style={[styles.headerTitle, { color: p.text }]}>
              {titleName}
            </Text>
            <Text numberOfLines={1} style={[styles.headerSub, { color: p.textMuted }]}>
              {labels.files} · {visibleEntries.length}
              {listing?.truncated ? '+' : ''}
            </Text>
          </View>

          {!!listing?.parent && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={labels.parentDir}
              onPress={() => navigateTo(listing.parent!, true)}
              style={({ pressed }) => [styles.headerIcon, { opacity: pressed ? 0.5 : 1 }]}
            >
              <Ionicons name="arrow-up-outline" size={20} color={p.accent} />
            </Pressable>
          )}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={labels.hiddenFiles}
            onPress={() => setShowHidden((v) => !v)}
            style={({ pressed }) => [
              styles.hiddenPill,
              {
                borderColor: showHidden ? `${p.accent}88` : p.border,
                backgroundColor: showHidden ? `${p.accent}20` : p.surfaceElevated,
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <Text style={[styles.hiddenPillText, { color: showHidden ? p.accent : p.textMuted }]}>
              .*
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={labels.refresh}
            onPress={() => setReload((n) => n + 1)}
            style={({ pressed }) => [styles.headerIcon, { opacity: pressed ? 0.5 : 1 }]}
          >
            <Ionicons name="refresh-outline" size={20} color={p.accent} />
          </Pressable>
        </View>

        {/* Breadcrumb Bar */}
        <View style={[styles.crumbBar, { backgroundColor: p.surface, borderBottomColor: p.border }]}>
          <ScrollView
            ref={crumbsRef}
            horizontal
            showsHorizontalScrollIndicator={false}
            onContentSizeChange={() => crumbsRef.current?.scrollToEnd({ animated: false })}
            contentContainerStyle={styles.crumbContent}
          >
            {awayFromCwd && listing?.cwd && (
              <Pressable
                accessibilityRole="button"
                onPress={() => navigateTo(listing.cwd, true)}
                style={[
                  styles.cwdChip,
                  { backgroundColor: `${p.accent}20`, borderColor: `${p.accent}55` },
                ]}
              >
                <Ionicons name="terminal-outline" size={12} color={p.accent} />
                <Text style={[styles.cwdChipText, { color: p.accent }]}>{labels.currentDir}</Text>
              </Pressable>
            )}
            {crumbs.map((crumb, idx) => {
              const isLast = idx === crumbs.length - 1;
              return (
                <React.Fragment key={crumb.path}>
                  {idx > 0 && (
                    <Ionicons name="chevron-forward" size={12} color={p.textMuted} style={{ opacity: 0.6 }} />
                  )}
                  <Pressable
                    accessibilityRole="button"
                    disabled={isLast}
                    onPress={() => navigateTo(crumb.path, true)}
                    style={({ pressed }) => [styles.crumbChip, { opacity: pressed ? 0.6 : 1 }]}
                  >
                    <Text
                      style={[
                        styles.crumbText,
                        { color: isLast ? p.text : p.textMuted, fontWeight: isLast ? '700' : '500' },
                      ]}
                    >
                      {crumb.label}
                    </Text>
                  </Pressable>
                </React.Fragment>
              );
            })}
          </ScrollView>
        </View>

        {/* Filter Bar */}
        <View style={[styles.searchBar, { borderBottomColor: p.border, backgroundColor: p.bg }]}>
          <View
            style={[
              styles.searchInputWrap,
              { backgroundColor: p.surface, borderColor: p.border },
            ]}
          >
            <Ionicons name="search-outline" size={16} color={p.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={labels.filterFiles}
              placeholderTextColor={p.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              style={[styles.searchInput, { color: p.text }]}
            />
            {!!query && (
              <Pressable hitSlop={8} onPress={() => setQuery('')}>
                <Ionicons name="close-circle" size={16} color={p.textMuted} />
              </Pressable>
            )}
          </View>
        </View>

        {/* Body */}
        {loading && !listing ? (
          <ActivityIndicator style={{ flex: 1 }} color={p.accent} />
        ) : error ? (
          <View style={styles.emptyState}>
            <Ionicons name="folder-open-outline" size={40} color={p.textMuted} />
            <Text style={[styles.emptyTitle, { color: p.text }]}>{error}</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => setReload((n) => n + 1)}
              style={[styles.retryBtn, { borderColor: p.accent }]}
            >
              <Text style={{ color: p.accent, fontWeight: '600' }}>{labels.refresh}</Text>
            </Pressable>
          </View>
        ) : (
          <FlatList
            data={visibleEntries}
            keyExtractor={(item) => item.path}
            renderItem={renderItem}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={visibleEntries.length === 0 ? { flex: 1 } : styles.listContent}
            ListHeaderComponent={
              listing?.truncated ? (
                <View style={[styles.truncNotice, { backgroundColor: p.surface, borderBottomColor: p.border }]}>
                  <Text style={{ color: p.textMuted, fontSize: 12 }}>{labels.truncatedDir}</Text>
                </View>
              ) : undefined
            }
            ListEmptyComponent={
              <View style={styles.emptyState}>
                <Ionicons name="folder-open-outline" size={38} color={p.textMuted} />
                <Text style={[styles.emptyTitle, { color: p.textMuted }]}>
                  {query.trim() ? labels.noMatches : labels.emptyDir}
                </Text>
              </View>
            }
          />
        )}

        {activePreview && (
          <View style={StyleSheet.absoluteFill}>
            <FilePreviewView
              ctx={ctx}
              target={activePreview.target}
              initialMode={activePreview.mode}
              onFileSaved={() => setReload((n) => n + 1)}
              onClose={() => setActivePreview(null)}
              externalBackRef={previewBackRef}
            />
          </View>
        )}
        </View>
      </SafeAreaView>
      <FeedbackHost active />
    </Modal>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    paddingRight: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerIcon: {
    width: 40,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitleBox: {
    flex: 1,
    paddingRight: 6,
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  headerSub: {
    fontSize: 11,
    marginTop: 1,
  },
  hiddenPill: {
    paddingHorizontal: 8,
    height: 28,
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    marginHorizontal: 2,
  },
  hiddenPillText: {
    fontSize: 12,
    fontWeight: '700',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  crumbBar: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  crumbContent: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    alignItems: 'center',
    gap: 5,
  },
  cwdChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    marginRight: 4,
  },
  cwdChipText: {
    fontSize: 11,
    fontWeight: '600',
  },
  crumbChip: {
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  crumbText: {
    fontSize: 12,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  searchBar: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  searchInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    height: 36,
    borderRadius: 9,
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    paddingVertical: 0,
  },
  listContent: {
    paddingBottom: 24,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  iconBox: {
    width: 34,
    height: 34,
    borderRadius: 9,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowBody: {
    flex: 1,
  },
  rowName: {
    fontSize: 14,
    fontWeight: '600',
  },
  rowMeta: {
    fontSize: 11,
    marginTop: 2,
  },
  kindBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: StyleSheet.hairlineWidth,
  },
  kindBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  moreBtn: {
    width: 28,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  truncNotice: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  emptyState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
    gap: 14,
  },
  emptyTitle: {
    fontSize: 15,
    textAlign: 'center',
  },
  retryBtn: {
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 18,
    paddingVertical: 9,
  },
});
