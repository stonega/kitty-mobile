import React, { useCallback, useState, useSyncExternalStore } from 'react';
import {
  FlatList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { AppSheet } from './AppSheet';
import { useAppTheme, type AppPalette } from '../lib/appTheme';
import * as Haptics from 'expo-haptics';
import Ionicons from '@expo/vector-icons/Ionicons';
import { ButtonLoader } from './ButtonLoader';
import { KittyLoader } from './KittyLoader';
import { fetchSessions, formatCwd, getPrimaryProcessName } from '../lib/api';
import {
  formatInstanceDisplayName,
  getBackendShortBadge,
  isNonKittyBackend,
  shouldShowBackendBadge,
} from '../lib/backendCapabilities';
import { isWindowRunning } from '../lib/completionMonitor';
import { draftKey, hasDraft, promptDrafts } from '../lib/promptDrafts';
import { useI18n } from '../lib/i18n';
import type { SelectedWindow, ServerConfig } from '../types/kitty';

interface SessionSwitcherSheetProps {
  visible: boolean;
  profileId: string;
  config: ServerConfig;
  currentSocket: string;
  currentWindowId: number;
  initialWindows?: SelectedWindow[];
  onWindowsLoaded?: (windows: SelectedWindow[]) => void;
  onClose: () => void;
  onSelectWindow: (next: SelectedWindow) => void;
}

export function SessionSwitcherSheet({
  visible,
  profileId,
  config,
  currentSocket,
  currentWindowId,
  initialWindows,
  onWindowsLoaded,
  onClose,
  onSelectWindow,
}: SessionSwitcherSheetProps) {
  const palette = useAppTheme();
  const styles = React.useMemo(() => createStyles(palette), [palette]);
  const { t } = useI18n();
  const drafts = useSyncExternalStore(promptDrafts.subscribe, () => visible ? promptDrafts.snapshot() : null);
  const [windows, setWindows] = useState<SelectedWindow[]>(initialWindows ?? []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadWindows = useCallback(async () => {
    if (initialWindows && initialWindows.length > 0) {
      setWindows((prev) => (prev.length === 0 ? initialWindows : prev));
    }
    setLoading(true);
    setError(null);
    try {
      const data = await fetchSessions(config, { preview: false });
      const flattened: SelectedWindow[] = [];
      for (const instance of data.instances || []) {
        for (const osWin of instance.os_windows || []) {
          for (const tab of osWin.tabs || []) {
            for (const win of tab.windows || []) {
              flattened.push({
                socket: instance.socket,
                instanceName: formatInstanceDisplayName(instance.socket, instance.backend, instance.name),
                tabTitle: tab.title || `Tab #${tab.id}`,
                window: win,
                ...(instance.backend ? { backend: instance.backend } : {}),
                ...(instance.capabilities ? { capabilities: instance.capabilities } : {}),
              });
            }
          }
        }
      }
      setWindows(flattened);
      onWindowsLoaded?.(flattened);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load sessions');
    } finally {
      setLoading(false);
    }
  }, [config, initialWindows, onWindowsLoaded]);

  const showBackendBadges = React.useMemo(
    () => shouldShowBackendBadge(windows),
    [windows]
  );

  const handlePick = (item: SelectedWindow) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    onSelectWindow(item);
    onClose();
  };

  return (
    <AppSheet
      visible={visible}
      onShow={loadWindows}
      onClose={onClose}
      title="Switch Session"
      count={windows.length}
      action={(
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={loadWindows}
          disabled={loading}
          style={styles.iconBtn}
          accessibilityLabel="Refresh sessions"
        >
          {loading && windows.length > 0 ? (
            <ButtonLoader />
          ) : (
            <Ionicons name="refresh" size={17} color={palette.textMuted} />
          )}
        </TouchableOpacity>
      )}
    >
      {loading && windows.length === 0 ? (
        <View style={styles.centerState}>
          <KittyLoader size="sm" />
          <Text style={styles.stateSubtitle}>{t('sessions.waking')}</Text>
        </View>
      ) : error && windows.length === 0 ? (
        <View style={styles.centerState}>
          <Ionicons name="alert-circle-outline" size={30} color={palette.danger} />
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
          <Ionicons name="terminal-outline" size={30} color={palette.textMuted} />
          <Text style={styles.emptyTitle}>{t('sessions.noActiveWindows')}</Text>
          <Text style={styles.stateSubtitle}>
            {t('sessions.remoteControlHint')}
          </Text>
        </View>
      ) : (
        <FlatList
          nestedScrollEnabled
          data={windows}
          keyExtractor={(item) => `${item.socket}::${item.window.id}`}
          style={styles.list}
          contentContainerStyle={styles.listContent}
          renderItem={({ item }) => {
            const isCurrent =
              item.socket === currentSocket && item.window.id === currentWindowId;
            const proc = getPrimaryProcessName(
              item.window.foreground_processes,
              item.window.cmdline
            );
            const isRunning = isWindowRunning(item.window);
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
                    {showBackendBadges && (
                      <View
                        style={[
                          styles.backendBadge,
                          isNonKittyBackend(item) && styles.backendBadgeAlt,
                        ]}
                      >
                        <Text
                          style={[
                            styles.backendBadgeText,
                            isNonKittyBackend(item) && styles.backendBadgeTextAlt,
                          ]}
                        >
                          {getBackendShortBadge(item)}
                        </Text>
                      </View>
                    )}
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
                  color={isCurrent ? palette.accent : palette.textMuted}
                />
              </TouchableOpacity>
            );
          }}
        />
      )}
    </AppSheet>
  );
}

const createStyles = (palette: AppPalette) => StyleSheet.create({
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  list: {
    flexGrow: 0,
    flexShrink: 1,
  },
  listContent: {
    padding: 14,
    gap: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: palette.bg,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
    gap: 10,
  },
  rowActive: {
    backgroundColor: `${palette.accent}1a`,
    borderColor: palette.accent,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  dotRunning: {
    backgroundColor: palette.success,
  },
  dotIdle: {
    backgroundColor: palette.textMuted,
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
    color: palette.text,
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
  },
  winTitleActive: {
    color: palette.accent,
  },
  activeBadge: {
    backgroundColor: `${palette.accent}33`,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  activeBadgeText: {
    color: palette.accent,
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  backendBadge: {
    backgroundColor: palette.surfaceElevated,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  backendBadgeAlt: {
    backgroundColor: `${palette.accent}18`,
    borderColor: `${palette.accent}55`,
  },
  backendBadgeText: {
    color: palette.textMuted,
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  backendBadgeTextAlt: {
    color: palette.accent,
  },
  winMeta: {
    color: palette.textMuted,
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
    color: palette.text,
    fontSize: 15,
    fontWeight: '600',
  },
  errorTitle: {
    color: palette.danger,
    fontSize: 13,
    textAlign: 'center',
  },
  stateSubtitle: {
    color: palette.textMuted,
    fontSize: 13,
    textAlign: 'center',
  },
  retryBtn: {
    marginTop: 4,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: palette.surfaceElevated,
    borderWidth: 1,
    borderColor: palette.border,
  },
  retryBtnText: {
    color: palette.text,
    fontSize: 13,
    fontWeight: '600',
  },
});
