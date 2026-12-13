import React, { useCallback, useState } from 'react';
import {
  FlatList,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { AppSheet } from './AppSheet';
import { useAppTheme, type AppPalette } from '../lib/appTheme';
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
  const palette = useAppTheme();
  const styles = React.useMemo(() => createStyles(palette), [palette]);
  const [entries, setEntries] = useState<CommandHistoryEntry[]>([]);

  const refresh = useCallback(async () => {
    const items = await loadCommandHistory();
    setEntries(items);
  }, []);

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
    <AppSheet
      visible={visible}
      onShow={refresh}
      onClose={onClose}
      icon="list-outline"
      title="Command History"
      count={entries.length}
      action={entries.length > 0 && (
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={handleClear}
          style={styles.clearBtn}
        >
          <Ionicons name="trash-outline" size={14} color={palette.danger} />
          <Text style={styles.clearBtnText}>Clear</Text>
        </TouchableOpacity>
      )}
    >
      {entries.length === 0 ? (
        <View style={styles.emptyState}>
          <Ionicons name="time-outline" size={32} color={palette.textMuted} />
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
            nestedScrollEnabled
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
    </AppSheet>
  );
}

const createStyles = (palette: AppPalette) => StyleSheet.create({
  clearBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: `${palette.danger}18`,
    borderWidth: 1,
    borderColor: `${palette.danger}44`,
  },
  clearBtnText: {
    color: palette.danger,
    fontSize: 12,
    fontWeight: '600',
  },
  hint: {
    color: palette.textMuted,
    fontSize: 11,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 6,
  },
  list: {
    flexGrow: 0,
    flexShrink: 1,
  },
  listContent: {
    paddingHorizontal: 14,
    paddingBottom: 14,
    gap: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: palette.bg,
    borderWidth: 1,
    borderColor: palette.border,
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
    color: palette.text,
    fontSize: 13,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    lineHeight: 18,
  },
  tsText: {
    color: palette.textMuted,
    fontSize: 11,
  },
  insertBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: palette.surfaceElevated,
    borderWidth: 1,
    borderColor: palette.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  insertText: {
    color: palette.text,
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
    color: palette.text,
    fontSize: 15,
    fontWeight: '600',
  },
  emptySubtitle: {
    color: palette.textMuted,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
  },
});
