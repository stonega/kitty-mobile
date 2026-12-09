import React, { useCallback, useEffect, useState } from 'react';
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
import {
  clearCommandHistory,
  loadCommandHistory,
  type CommandHistoryEntry,
} from '../lib/promptStore';

interface HistorySheetProps {
  visible: boolean;
  onClose: () => void;
  onSelectCommand: (text: string, submit: boolean) => void;
  disabled?: boolean;
}

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export function HistorySheet({
  visible,
  onClose,
  onSelectCommand,
  disabled = false,
}: HistorySheetProps) {
  const [entries, setEntries] = useState<CommandHistoryEntry[]>([]);

  const refresh = useCallback(async () => {
    const items = await loadCommandHistory();
    setEntries(items);
  }, []);

  useEffect(() => {
    if (visible) {
      refresh();
    }
  }, [visible, refresh]);

  const handleResend = (text: string, submit: boolean) => {
    if (disabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    onSelectCommand(text, submit);
    onClose();
  };

  const handleClear = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    await clearCommandHistory();
    setEntries([]);
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <Pressable style={styles.backdrop} onPress={onClose} />

        <View style={styles.sheet}>
          <View style={styles.handle} />

          <View style={styles.sheetHeader}>
            <View style={styles.sheetTitleRow}>
              <Ionicons name="list-outline" size={18} color="#79c0ff" />
              <Text style={styles.sheetTitle}>Command History</Text>
              {entries.length > 0 && (
                <View style={styles.countBadge}>
                  <Text style={styles.countBadgeText}>{entries.length}</Text>
                </View>
              )}
            </View>

            <View style={styles.headerActions}>
              {entries.length > 0 && (
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={handleClear}
                  style={styles.clearBtn}
                >
                  <Ionicons name="trash-outline" size={14} color="#ff7b72" />
                  <Text style={styles.clearBtnText}>Clear</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
                <Ionicons name="close" size={20} color="#8b949e" />
              </TouchableOpacity>
            </View>
          </View>

          {entries.length === 0 ? (
            <View style={styles.emptyState}>
              <Ionicons name="time-outline" size={32} color="#484f58" />
              <Text style={styles.emptyTitle}>No recent commands</Text>
              <Text style={styles.emptySubtitle}>
                Prompts and commands you send will appear here for quick resend.
              </Text>
            </View>
          ) : (
            <>
              <Text style={styles.hint}>
                Tap an item to resend immediately, or tap Aa to insert without Enter.
              </Text>
              <FlatList
                data={entries}
                keyExtractor={(item, idx) => `${item.ts}-${idx}`}
                style={styles.list}
                contentContainerStyle={styles.listContent}
                renderItem={({ item }) => (
                  <View style={styles.row}>
                    <TouchableOpacity
                      activeOpacity={0.7}
                      disabled={disabled}
                      onPress={() => handleResend(item.text, true)}
                      style={[styles.rowMain, disabled && styles.rowDisabled]}
                    >
                      <Text style={styles.cmdText} numberOfLines={3}>
                        {item.text}
                      </Text>
                      <Text style={styles.tsText}>{formatRelativeTime(item.ts)}</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      activeOpacity={0.7}
                      disabled={disabled}
                      onPress={() => handleResend(item.text, false)}
                      style={[styles.insertBtn, disabled && styles.rowDisabled]}
                      accessibilityLabel="Insert without Enter"
                    >
                      <Text style={styles.insertText}>Aa</Text>
                    </TouchableOpacity>
                  </View>
                )}
              />
            </>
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
    gap: 8,
  },
  clearBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#f8514918',
    borderWidth: 1,
    borderColor: '#f8514944',
  },
  clearBtnText: {
    color: '#ff7b72',
    fontSize: 12,
    fontWeight: '600',
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hint: {
    color: '#8b949e',
    fontSize: 11,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 6,
  },
  list: {
    flexGrow: 0,
  },
  listContent: {
    paddingHorizontal: 14,
    paddingBottom: 14,
    gap: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
    borderRadius: 10,
    padding: 10,
    gap: 8,
  },
  rowMain: {
    flex: 1,
    gap: 4,
  },
  rowDisabled: {
    opacity: 0.45,
  },
  cmdText: {
    color: '#e6edf3',
    fontSize: 13,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    lineHeight: 18,
  },
  tsText: {
    color: '#6e7681',
    fontSize: 11,
  },
  insertBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  insertText: {
    color: '#c9d1d9',
    fontSize: 12,
    fontWeight: '700',
  },
  emptyState: {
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
  emptySubtitle: {
    color: '#8b949e',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
  },
});
