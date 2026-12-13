import React, { useCallback, useState, useSyncExternalStore } from 'react';
import {
  FlatList,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { KittyLoader } from './KittyLoader';
import { fetchSessions, formatCwd, getPrimaryProcessName } from '../lib/api';
import { draftKey, hasDraft, promptDrafts } from '../lib/promptDrafts';
import { useI18n } from '../lib/i18n';
import type { SelectedWindow, ServerConfig } from '../types/kitty';

interface SessionSwitcherSheetProps {
  visible: boolean;
  profileId: string;
  config: ServerConfig;
  currentSocket: string;
  currentWindowId: number;
  onClose: () => void;
  onSelectWindow: (next: SelectedWindow) => void;
}

export function SessionSwitcherSheet({
  visible,
  profileId,
  config,
  currentSocket,
  currentWindowId,
  onClose,
  onSelectWindow,
}: SessionSwitcherSheetProps) {
  const { t } = useI18n();
  const drafts = useSyncExternalStore(promptDrafts.subscribe, () => visible ? promptDrafts.snapshot() : null);
  const [windows, setWindows] = useState<SelectedWindow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadWindows = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchSessions(config);
      const flattened: SelectedWindow[] = [];
      for (const instance of data.instances || []) {
        for (const osWin of instance.os_windows || []) {
          for (const tab of osWin.tabs || []) {
            for (const win of tab.windows || []) {
              flattened.push({
                socket: instance.socket,
                instanceName: instance.name || instance.socket,
                tabTitle: tab.title || `Tab #${tab.id}`,
                window: win,
              });
            }
          }
        }
      }
      setWindows(flattened);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load sessions');
    } finally {
      setLoading(false);
    }
  }, [config]);

  const handlePick = (item: SelectedWindow) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    onSelectWindow(item);
    onClose();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onShow={loadWindows}
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <Pressable style={styles.backdrop} onPress={onClose} />

        <View style={styles.sheet}>
          <View style={styles.handle} />

          <View style={styles.sheetHeader}>
            <View style={styles.sheetTitleRow}>
              <Ionicons name="layers-outline" size={18} color="#79c0ff" />
              <Text style={styles.sheetTitle}>Switch Session</Text>
              {windows.length > 0 && (
                <View style={styles.countBadge}>
                  <Text style={styles.countBadgeText}>{windows.length}</Text>
                </View>
              )}
            </View>

            <View style={styles.headerActions}>
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={loadWindows}
                disabled={loading}
                style={styles.iconBtn}
                accessibilityLabel="Refresh sessions"
              >
                {loading && windows.length > 0 ? (
                  <KittyLoader size="xs" />
                ) : (
                  <Ionicons name="refresh" size={17} color="#8b949e" />
                )}
              </TouchableOpacity>
              <TouchableOpacity onPress={onClose} style={styles.iconBtn}>
                <Ionicons name="close" size={20} color="#8b949e" />
              </TouchableOpacity>
            </View>
          </View>

          {loading && windows.length === 0 ? (
            <View style={styles.centerState}>
              <KittyLoader size="sm" />
              <Text style={styles.stateSubtitle}>{t('sessions.waking')}</Text>
            </View>
          ) : error && windows.length === 0 ? (
            <View style={styles.centerState}>
              <Ionicons name="alert-circle-outline" size={30} color="#ff7b72" />
              <Text style={styles.errorTitle}>{error}</Text>
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={loadWindows}
                style={styles.retryBtn}
              >
                <Text style={styles.retryBtnText}>Retry</Text>
              </TouchableOpacity>
            </View>
          ) : windows.length === 0 ? (
            <View style={styles.centerState}>
              <Ionicons name="terminal-outline" size={30} color="#484f58" />
              <Text style={styles.emptyTitle}>No open Kitty windows</Text>
              <Text style={styles.stateSubtitle}>
                Open a window on your host to see it here.
              </Text>
            </View>
          ) : (
            <FlatList
              data={windows}
              keyExtractor={(item) => `${item.socket}:${item.window.id}`}
              style={styles.list}
              contentContainerStyle={styles.listContent}
              renderItem={({ item }) => {
                const isCurrent =
                  item.socket === currentSocket && item.window.id === currentWindowId;
                const proc = getPrimaryProcessName(
                  item.window.foreground_processes,
                  item.window.cmdline
                );
                const isRunning = !item.window.at_prompt;
                const pending = hasDraft(drafts?.get(draftKey(profileId, item.socket, item.window)));

                return (
                  <TouchableOpacity
                    activeOpacity={0.75}
                    onPress={() => handlePick(item)}
                    style={[styles.row, isCurrent && styles.rowActive]}
                  >
                    <View
                      style={[
                        styles.statusDot,
                        isRunning ? styles.dotRunning : styles.dotIdle,
                      ]}
                    />

                    <View style={styles.rowMain}>
                      <View style={styles.rowTop}>
                        <Text
                          style={[styles.winTitle, isCurrent && styles.winTitleActive]}
                          numberOfLines={1}
                        >
                          {item.window.title || item.tabTitle || `Window #${item.window.id}`}
                        </Text>
                        {isCurrent && (
                          <View style={styles.activeBadge}>
                            <Text style={styles.activeBadgeText}>ACTIVE</Text>
                          </View>
                        )}
                      </View>

                      <Text style={styles.winMeta} numberOfLines={1}>
                        {pending && <Text style={styles.winTitleActive}>{t('terminal.draft')} · </Text>}
                        {proc} · {formatCwd(item.window.cwd) || '~'} · #{item.window.id}
                      </Text>
                    </View>

                    <Ionicons
                      name={isCurrent ? 'checkmark-circle' : 'chevron-forward'}
                      size={18}
                      color={isCurrent ? '#79c0ff' : '#484f58'}
                    />
                  </TouchableOpacity>
                );
              }}
            />
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(1, 4, 9, 0.72)',
  },
  sheet: {
    backgroundColor: '#161b22',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderColor: '#30363d',
    maxHeight: '78%',
    paddingBottom: Platform.OS === 'ios' ? 28 : 16,
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#30363d',
    alignSelf: 'center',
    marginTop: 8,
    marginBottom: 4,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#30363d',
  },
  sheetTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sheetTitle: {
    color: '#e6edf3',
    fontSize: 16,
    fontWeight: '700',
  },
  countBadge: {
    backgroundColor: '#21262d',
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 1,
    borderWidth: 1,
    borderColor: '#30363d',
  },
  countBadgeText: {
    color: '#8b949e',
    fontSize: 11,
    fontWeight: '700',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  iconBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  list: {
    flexGrow: 0,
  },
  listContent: {
    padding: 14,
    gap: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
    gap: 10,
  },
  rowActive: {
    backgroundColor: '#1f6feb1a',
    borderColor: '#388bfd',
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  dotRunning: {
    backgroundColor: '#34d399',
  },
  dotIdle: {
    backgroundColor: '#6e7681',
  },
  rowMain: {
    flex: 1,
    gap: 3,
  },
  rowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  winTitle: {
    color: '#e6edf3',
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
  },
  winTitleActive: {
    color: '#79c0ff',
  },
  activeBadge: {
    backgroundColor: '#1f6feb33',
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  activeBadgeText: {
    color: '#79c0ff',
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  winMeta: {
    color: '#8b949e',
    fontSize: 12,
  },
  centerState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 40,
    paddingHorizontal: 24,
    gap: 8,
  },
  emptyTitle: {
    color: '#e6edf3',
    fontSize: 15,
    fontWeight: '600',
  },
  errorTitle: {
    color: '#ff7b72',
    fontSize: 13,
    textAlign: 'center',
  },
  stateSubtitle: {
    color: '#8b949e',
    fontSize: 13,
    textAlign: 'center',
  },
  retryBtn: {
    marginTop: 4,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  retryBtnText: {
    color: '#e6edf3',
    fontSize: 13,
    fontWeight: '600',
  },
});
