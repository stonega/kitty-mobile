import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  closeWindow,
  fetchSessions,
  focusWindow,
  formatCwd,
  getPrimaryProcessName,
  launchWindow,
  setWindowTitle,
} from '../lib/api';
import type {
  KittyInstance,
  KittyWindow,
  SelectedWindow,
  ServerConfig,
  ServerProfile,
} from '../types/kitty';

interface SessionsScreenProps {
  config: ServerConfig | null;
  profiles: ServerProfile[];
  activeProfile: ServerProfile | null;
  onSwitchProfile: (profileId: string) => Promise<void>;
  onSelectWindow: (selected: SelectedWindow) => void;
  onOpenSettings: () => void;
}

type FilterMode = 'all' | 'ai' | 'running';

const AI_APPS = new Set(['codex', 'agy', 'claude', 'opencode', 'gemini', 'aider']);

function getWindowBadge(win: KittyWindow): { label: string; isRunning: boolean; isAI: boolean } {
  const proc = getPrimaryProcessName(win.foreground_processes, win.cmdline);
  const ps = win.program_status?.[0];
  const app = ps?.app || proc;
  const isAI = AI_APPS.has(app.toLowerCase()) || AI_APPS.has(proc.toLowerCase());
  const state = (ps?.state || '').toLowerCase();
  const isRunning =
    win.status === 'running' ||
    state === 'running' ||
    state === 'busy' ||
    state === 'working' ||
    state === 'thinking';
  return { label: app, isRunning, isAI };
}

export function SessionsScreen({
  config,
  profiles,
  activeProfile,
  onSwitchProfile,
  onSelectWindow,
  onOpenSettings,
}: SessionsScreenProps) {
  const [instances, setInstances] = useState<KittyInstance[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const inFlightRef = useRef(false);

  // Search & Filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');

  // Profile quick-switcher modal
  const [switcherOpen, setSwitcherOpen] = useState(false);

  // Custom Launch modal state
  const [launchTarget, setLaunchTarget] = useState<{ socket: string; name: string } | null>(null);
  const [launchType, setLaunchType] = useState<'tab' | 'window'>('tab');
  const [launchTitle, setLaunchTitle] = useState('');
  const [launchCwd, setLaunchCwd] = useState('');
  const [launching, setLaunching] = useState(false);

  // Rename Window modal state
  const [renameTarget, setRenameTarget] = useState<{
    socket: string;
    id: number;
  } | null>(null);
  const [renameText, setRenameText] = useState('');
  const [renaming, setRenaming] = useState(false);

  // Per-window busy key for focus/close actions
  const [busyWindowKey, setBusyWindowKey] = useState<string | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (switcherOpen) {
        setSwitcherOpen(false);
        return true;
      }
      if (launchTarget) {
        setLaunchTarget(null);
        return true;
      }
      if (renameTarget) {
        setRenameTarget(null);
        return true;
      }
      if (searchQuery.trim().length > 0) {
        setSearchQuery('');
        return true;
      }
      if (filterMode !== 'all') {
        setFilterMode('all');
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [switcherOpen, launchTarget, renameTarget, searchQuery, filterMode]);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 2200);
  }, []);

  const load = useCallback(
    async (isRefresh = false, silent = false) => {
      if (!config) return;
      if (silent && inFlightRef.current) return;
      inFlightRef.current = true;
      if (!silent) {
        if (isRefresh) setRefreshing(true);
        else setLoading(true);
        setError(null);
      }
      try {
        const res = await fetchSessions(config);
        setInstances(res.instances || []);
        if (silent) {
          setError(null);
        }
      } catch (err) {
        if (!silent) {
          setError(err instanceof Error ? err.message : '连接失败');
        }
      } finally {
        inFlightRef.current = false;
        if (!silent) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [config]
  );

  useEffect(() => {
    setInstances([]);
    load(false);
  }, [load]);

  useEffect(() => {
    if (!config || !autoRefresh) return;
    const timer = setInterval(() => {
      void load(false, true);
    }, 5000);
    return () => clearInterval(timer);
  }, [config, autoRefresh, load]);

  const counts = useMemo(() => {
    let all = 0;
    let ai = 0;
    let running = 0;
    for (const inst of instances) {
      for (const osw of inst.os_windows) {
        for (const tab of osw.tabs) {
          for (const win of tab.windows) {
            all += 1;
            const b = getWindowBadge(win);
            if (b.isAI) ai += 1;
            if (b.isRunning) running += 1;
          }
        }
      }
    }
    return { all, ai, running };
  }, [instances]);

  const filteredInstances = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const isFiltering = q.length > 0 || filterMode !== 'all';

    return instances
      .map((inst) => {
        const os_windows = inst.os_windows
          .map((osw) => {
            const tabs = osw.tabs
              .map((tab) => {
                const windows = tab.windows.filter((win) => {
                  const badge = getWindowBadge(win);
                  if (filterMode === 'ai' && !badge.isAI) return false;
                  if (filterMode === 'running' && !badge.isRunning) return false;
                  if (q) {
                    const proc = getPrimaryProcessName(win.foreground_processes, win.cmdline);
                    const haystack = [
                      win.title,
                      tab.title,
                      win.cwd,
                      formatCwd(win.cwd),
                      proc,
                      badge.label,
                      win.preview_line,
                    ]
                      .filter(Boolean)
                      .join(' ')
                      .toLowerCase();
                    if (!haystack.includes(q)) return false;
                  }
                  return true;
                });
                return { ...tab, windows };
              })
              .filter((tab) => tab.windows.length > 0);
            return { ...osw, tabs };
          })
          .filter((osw) => osw.tabs.length > 0);
        return { ...inst, os_windows };
      })
      .filter((inst) => !isFiltering || inst.os_windows.length > 0);
  }, [instances, searchQuery, filterMode]);

  const hasVisibleWindows = useMemo(
    () =>
      filteredInstances.some((inst) =>
        inst.os_windows.some((osw) => osw.tabs.some((tab) => tab.windows.length > 0))
      ),
    [filteredInstances]
  );

  const openLaunchDialog = (inst: KittyInstance) => {
    setLaunchTarget({ socket: inst.socket, name: inst.name });
    setLaunchType('tab');
    setLaunchTitle('');
    setLaunchCwd('');
  };

  const handleConfirmLaunch = async () => {
    if (!config || !launchTarget || launching) return;
    setLaunching(true);
    setError(null);
    try {
      await launchWindow(config, launchTarget.socket, {
        type: launchType,
        title: launchTitle.trim() || undefined,
        cwd: launchCwd.trim() || undefined,
      });
      setLaunchTarget(null);
      await load(true);
      showNotice(launchType === 'tab' ? '已新建标签页' : '已新建窗口');
    } catch (err) {
      setError(err instanceof Error ? err.message : '新建窗口失败');
    } finally {
      setLaunching(false);
    }
  };

  const handleFocusWindow = async (socket: string, win: KittyWindow) => {
    if (!config || busyWindowKey) return;
    const key = `${socket}-${win.id}`;
    setBusyWindowKey(key);
    setError(null);
    try {
      await focusWindow(config, socket, win.id);
      showNotice(`已在桌面聚焦：${win.title || `Window #${win.id}`}`);
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '聚焦窗口失败');
    } finally {
      setBusyWindowKey(null);
    }
  };

  const openRenameDialog = (socket: string, win: KittyWindow, fallbackTitle: string) => {
    setRenameTarget({ socket, id: win.id });
    setRenameText(win.title || fallbackTitle || '');
  };

  const handleConfirmRename = async () => {
    if (!config || !renameTarget || renaming) return;
    const trimmed = renameText.trim();
    if (!trimmed) return;
    setRenaming(true);
    setError(null);
    try {
      await setWindowTitle(config, renameTarget.socket, renameTarget.id, trimmed);
      setRenameTarget(null);
      await load(true);
      showNotice('窗口标题已更新');
    } catch (err) {
      setError(err instanceof Error ? err.message : '重命名窗口失败');
    } finally {
      setRenaming(false);
    }
  };

  const handleCloseWindow = (socket: string, win: KittyWindow, fallbackTitle: string) => {
    if (!config || busyWindowKey) return;
    const displayTitle = win.title || fallbackTitle || `Window #${win.id}`;
    Alert.alert('关闭窗口', `确定要在电脑上关闭「${displayTitle}」吗？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '关闭',
        style: 'destructive',
        onPress: async () => {
          const key = `${socket}-${win.id}`;
          setBusyWindowKey(key);
          setError(null);
          try {
            await closeWindow(config, socket, win.id);
            showNotice(`已关闭：${displayTitle}`);
            await load(true);
          } catch (err) {
            setError(err instanceof Error ? err.message : '关闭窗口失败');
          } finally {
            setBusyWindowKey(null);
          }
        },
      },
    ]);
  };

  const canQuickSwitch = profiles.length > 1;

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <Text style={styles.headerTitle}>Kitty Sessions</Text>
          {activeProfile ? (
            canQuickSwitch ? (
              <TouchableOpacity
                onPress={() => setSwitcherOpen(true)}
                style={styles.profileSwitcherBtn}
                activeOpacity={0.75}
              >
                <View style={styles.profileDot} />
                <Text style={styles.profileSwitcherText} numberOfLines={1}>
                  {activeProfile.name}
                </Text>
                <Ionicons name="chevron-down" size={14} color="#79c0ff" />
              </TouchableOpacity>
            ) : (
              <Text style={styles.headerSubtitle} numberOfLines={1}>
                {activeProfile.name} · {activeProfile.url}
              </Text>
            )
          ) : (
            <Text style={styles.headerSubtitle} numberOfLines={1}>
              未配置服务器
            </Text>
          )}
        </View>
        <View style={styles.headerActions}>
          {config && (
            <>
              <TouchableOpacity
                onPress={() => setAutoRefresh((prev) => !prev)}
                style={[styles.autoRefreshBtn, autoRefresh && styles.autoRefreshBtnActive]}
                accessibilityLabel={
                  autoRefresh ? 'Disable 5s auto-refresh' : 'Enable 5s auto-refresh'
                }
              >
                <View
                  style={[
                    styles.autoRefreshDot,
                    autoRefresh ? styles.autoRefreshDotOn : styles.autoRefreshDotOff,
                  ]}
                />
                <Text
                  style={[
                    styles.autoRefreshText,
                    autoRefresh && styles.autoRefreshTextActive,
                  ]}
                >
                  5s
                </Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => load(true)} style={styles.iconBtn}>
                <Ionicons name="refresh" size={20} color="#e6edf3" />
              </TouchableOpacity>
            </>
          )}
          <TouchableOpacity onPress={onOpenSettings} style={styles.iconBtn}>
            <Ionicons name="settings-outline" size={20} color="#e6edf3" />
          </TouchableOpacity>
        </View>
      </View>

      {config && instances.length > 0 && (
        <View style={styles.toolbar}>
          <View style={styles.searchBox}>
            <Ionicons name="search" size={16} color="#8b949e" />
            <TextInput
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="搜索标题、目录或进程..."
              placeholderTextColor="#6e7681"
              autoCapitalize="none"
              autoCorrect={false}
              style={styles.searchInput}
            />
            {searchQuery.length > 0 && (
              <TouchableOpacity
                onPress={() => setSearchQuery('')}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons name="close-circle" size={16} color="#6e7681" />
              </TouchableOpacity>
            )}
          </View>

          <View style={styles.chipsRow}>
            {(
              [
                { id: 'all', label: `All (${counts.all})` },
                { id: 'ai', label: `AI (${counts.ai})` },
                { id: 'running', label: `Running (${counts.running})` },
              ] as const
            ).map((chip) => {
              const active = filterMode === chip.id;
              return (
                <TouchableOpacity
                  key={chip.id}
                  onPress={() => setFilterMode(chip.id)}
                  style={[styles.chip, active && styles.chipActive]}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {chip.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      )}

      {notice && (
        <View style={styles.noticeBanner}>
          <Ionicons name="checkmark-circle" size={16} color="#3fb950" />
          <Text style={styles.noticeText} numberOfLines={1}>
            {notice}
          </Text>
        </View>
      )}

      {!config ? (
        <View style={styles.center}>
          <Ionicons name="terminal-outline" size={48} color="#58a6ff" />
          <Text style={styles.emptyTitle}>连接到电脑上的 Kitty</Text>
          <Text style={styles.emptyDesc}>
            在电脑运行 kitty-bridge，然后扫码或手动填入公网地址与 Token。
          </Text>
          <TouchableOpacity onPress={onOpenSettings} style={styles.primaryBtn}>
            <Text style={styles.primaryBtnText}>去配置连接</Text>
          </TouchableOpacity>
        </View>
      ) : loading && instances.length === 0 ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color="#58a6ff" />
          <Text style={styles.emptyDesc}>正在获取 Kitty 会话...</Text>
        </View>
      ) : (
        <ScrollView
          style={styles.list}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => load(true)}
              tintColor="#58a6ff"
            />
          }
        >
          {error && instances.length > 0 && (
            <View style={styles.errorBanner}>
              <Ionicons name="alert-circle" size={18} color="#ff7b72" />
              <Text style={styles.errorText}>{error}</Text>
              <View style={styles.errorBannerActions}>
                <TouchableOpacity onPress={() => load(true)} style={styles.errorActionBtn}>
                  <Text style={styles.errorActionText}>重试</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={onOpenSettings} style={styles.errorActionBtn}>
                  <Text style={styles.errorActionText}>设置</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {error && instances.length === 0 && (
            <View style={styles.center}>
              <Ionicons name="cloud-offline-outline" size={44} color="#ff7b72" />
              <Text style={styles.emptyTitle}>无法连接到 Kitty Bridge</Text>
              <Text style={styles.errorStateDesc}>{error}</Text>
              <View style={styles.errorStateActions}>
                <TouchableOpacity onPress={() => load(false)} style={styles.primaryBtn}>
                  <Text style={styles.primaryBtnText}>重试连接</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={onOpenSettings} style={styles.secondaryBtn}>
                  <Ionicons name="settings-outline" size={16} color="#e6edf3" />
                  <Text style={styles.secondaryBtnText}>打开设置</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {instances.length === 0 && !error && (
            <View style={styles.center}>
              <Text style={styles.emptyTitle}>没有发现活跃的 Kitty 窗口</Text>
              <Text style={styles.emptyDesc}>
                请确认电脑上 Kitty 已开启 allow_remote_control 与 listen_on。
              </Text>
            </View>
          )}

          {instances.length > 0 && !hasVisibleWindows && (searchQuery.trim() || filterMode !== 'all') && (
            <View style={styles.center}>
              <Ionicons name="filter-outline" size={36} color="#8b949e" />
              <Text style={styles.emptyTitle}>没有匹配的会话</Text>
              <TouchableOpacity
                onPress={() => {
                  setSearchQuery('');
                  setFilterMode('all');
                }}
                style={styles.secondaryBtn}
              >
                <Text style={styles.secondaryBtnText}>清除筛选</Text>
              </TouchableOpacity>
            </View>
          )}

          {filteredInstances.map((inst) => (
            <View key={inst.socket} style={styles.instanceSection}>
              <View style={styles.instanceHeaderRow}>
                <Text style={styles.instanceHeader} numberOfLines={1}>
                  {inst.name}
                </Text>
                <TouchableOpacity
                  onPress={() => openLaunchDialog(inst)}
                  style={styles.launchTabBtn}
                  accessibilityLabel={`New window or tab in ${inst.name}`}
                >
                  <Ionicons name="add" size={18} color="#79c0ff" />
                </TouchableOpacity>
              </View>

              {inst.os_windows.map((osw) =>
                osw.tabs.map((tab) =>
                  tab.windows.map((win) => {
                    const badge = getWindowBadge(win);
                    const winKey = `${inst.socket}-${win.id}`;
                    const isBusy = busyWindowKey === winKey;
                    return (
                      <TouchableOpacity
                        key={winKey}
                        activeOpacity={0.75}
                        onPress={() =>
                          onSelectWindow({
                            socket: inst.socket,
                            instanceName: inst.name,
                            tabTitle: tab.title,
                            window: win,
                          })
                        }
                        style={styles.card}
                      >
                        <View style={styles.cardTop}>
                          <View style={styles.badges}>
                            <View
                              style={[
                                styles.procBadge,
                                badge.isAI && styles.procBadgeAI,
                              ]}
                            >
                              <View
                                style={[
                                  styles.statusDot,
                                  badge.isRunning
                                    ? styles.dotRunning
                                    : win.needs_attention
                                      ? styles.dotAttention
                                      : styles.dotIdle,
                                ]}
                              />
                              <Text
                                style={[
                                  styles.procBadgeText,
                                  badge.isAI && styles.procBadgeTextAI,
                                ]}
                              >
                                {badge.label}
                              </Text>
                            </View>
                            {win.is_focused && (
                              <Text style={styles.focusedTag}>ACTIVE</Text>
                            )}
                          </View>
                          <Text style={styles.dims}>
                            {win.columns}×{win.lines}
                          </Text>
                        </View>

                        <Text style={styles.cardTitle} numberOfLines={2}>
                          {win.title || tab.title || `Window #${win.id}`}
                        </Text>

                        {Boolean(win.preview_line?.trim()) && (
                          <View style={styles.previewBox}>
                            <Text style={styles.previewPrefix}>›</Text>
                            <Text
                              style={styles.previewText}
                              numberOfLines={1}
                              ellipsizeMode="tail"
                            >
                              {win.preview_line!.trim()}
                            </Text>
                          </View>
                        )}

                        <View style={styles.cardBottomRow}>
                          <Text style={styles.cardCwd} numberOfLines={1}>
                            {win.cwd ? formatCwd(win.cwd) : ''}
                          </Text>

                          <View style={styles.cardActions}>
                            {isBusy ? (
                              <ActivityIndicator size="small" color="#79c0ff" />
                            ) : (
                              <>
                                <TouchableOpacity
                                  onPress={() => handleFocusWindow(inst.socket, win)}
                                  style={styles.cardActionBtn}
                                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                                  accessibilityLabel="Focus on Desktop"
                                >
                                  <Ionicons
                                    name="desktop-outline"
                                    size={15}
                                    color="#8b949e"
                                  />
                                </TouchableOpacity>
                                <TouchableOpacity
                                  onPress={() =>
                                    openRenameDialog(inst.socket, win, tab.title)
                                  }
                                  style={styles.cardActionBtn}
                                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                                  accessibilityLabel="Rename Window"
                                >
                                  <Ionicons
                                    name="create-outline"
                                    size={15}
                                    color="#8b949e"
                                  />
                                </TouchableOpacity>
                                <TouchableOpacity
                                  onPress={() =>
                                    handleCloseWindow(inst.socket, win, tab.title)
                                  }
                                  style={styles.cardActionBtn}
                                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                                  accessibilityLabel="Close Window"
                                >
                                  <Ionicons
                                    name="close-circle-outline"
                                    size={16}
                                    color="#f85149"
                                  />
                                </TouchableOpacity>
                              </>
                            )}
                          </View>
                        </View>
                      </TouchableOpacity>
                    );
                  })
                )
              )}
            </View>
          ))}
        </ScrollView>
      )}

      {/* Multi-Server Quick Switcher Modal */}
      <Modal
        visible={switcherOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setSwitcherOpen(false)}
      >
        <TouchableOpacity
          style={styles.modalBackdrop}
          activeOpacity={1}
          onPress={() => setSwitcherOpen(false)}
        >
          <View style={styles.modalCard} onStartShouldSetResponder={() => true}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>切换服务器</Text>
              <TouchableOpacity onPress={() => setSwitcherOpen(false)}>
                <Ionicons name="close" size={20} color="#8b949e" />
              </TouchableOpacity>
            </View>

            <View style={styles.switcherList}>
              {profiles.map((p) => {
                const isActive = p.id === activeProfile?.id;
                return (
                  <TouchableOpacity
                    key={p.id}
                    style={[styles.switcherItem, isActive && styles.switcherItemActive]}
                    onPress={async () => {
                      setSwitcherOpen(false);
                      if (!isActive) {
                        await onSwitchProfile(p.id);
                      }
                    }}
                  >
                    <Ionicons
                      name={isActive ? 'checkmark-circle' : 'ellipse-outline'}
                      size={20}
                      color={isActive ? '#3fb950' : '#6e7681'}
                    />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.switcherItemName} numberOfLines={1}>
                        {p.name}
                      </Text>
                      <Text style={styles.switcherItemUrl} numberOfLines={1}>
                        {p.url}
                      </Text>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>

            <TouchableOpacity
              style={styles.modalLinkBtn}
              onPress={() => {
                setSwitcherOpen(false);
                onOpenSettings();
              }}
            >
              <Ionicons name="settings-outline" size={16} color="#79c0ff" />
              <Text style={styles.modalLinkText}>管理服务器配置</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* Custom Launch Modal */}
      <Modal
        visible={launchTarget !== null}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!launching) setLaunchTarget(null);
        }}
      >
        <TouchableOpacity
          style={styles.modalBackdrop}
          activeOpacity={1}
          onPress={() => {
            if (!launching) setLaunchTarget(null);
          }}
        >
          <View style={styles.modalCard} onStartShouldSetResponder={() => true}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                新建终端 · {launchTarget?.name ?? ''}
              </Text>
              <TouchableOpacity
                onPress={() => {
                  if (!launching) setLaunchTarget(null);
                }}
              >
                <Ionicons name="close" size={20} color="#8b949e" />
              </TouchableOpacity>
            </View>

            <View style={styles.modalField}>
              <Text style={styles.modalLabel}>打开方式</Text>
              <View style={styles.segmentedRow}>
                {(['tab', 'window'] as const).map((t) => {
                  const selected = launchType === t;
                  return (
                    <TouchableOpacity
                      key={t}
                      onPress={() => setLaunchType(t)}
                      style={[
                        styles.segmentedBtn,
                        selected && styles.segmentedBtnActive,
                      ]}
                    >
                      <Text
                        style={[
                          styles.segmentedText,
                          selected && styles.segmentedTextActive,
                        ]}
                      >
                        {t === 'tab' ? 'Tab (标签页)' : 'Window (分屏窗口)'}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            <View style={styles.modalField}>
              <Text style={styles.modalLabel}>标题（可选）</Text>
              <TextInput
                value={launchTitle}
                onChangeText={setLaunchTitle}
                placeholder="例如：Claude Code"
                placeholderTextColor="#6e7681"
                style={styles.modalInput}
              />
            </View>

            <View style={styles.modalField}>
              <Text style={styles.modalLabel}>工作目录 CWD（可选）</Text>
              <TextInput
                value={launchCwd}
                onChangeText={setLaunchCwd}
                placeholder="例如：~/projects/my-app"
                placeholderTextColor="#6e7681"
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.modalInput}
              />
            </View>

            <View style={styles.modalFooter}>
              <TouchableOpacity
                onPress={() => setLaunchTarget(null)}
                disabled={launching}
                style={styles.modalCancelBtn}
              >
                <Text style={styles.modalCancelText}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleConfirmLaunch}
                disabled={launching}
                style={[styles.modalConfirmBtn, launching && { opacity: 0.6 }]}
              >
                {launching ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Text style={styles.modalConfirmText}>启动</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* Rename Window Modal */}
      <Modal
        visible={renameTarget !== null}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!renaming) setRenameTarget(null);
        }}
      >
        <TouchableOpacity
          style={styles.modalBackdrop}
          activeOpacity={1}
          onPress={() => {
            if (!renaming) setRenameTarget(null);
          }}
        >
          <View style={styles.modalCard} onStartShouldSetResponder={() => true}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>重命名窗口</Text>
              <TouchableOpacity
                onPress={() => {
                  if (!renaming) setRenameTarget(null);
                }}
              >
                <Ionicons name="close" size={20} color="#8b949e" />
              </TouchableOpacity>
            </View>

            <View style={styles.modalField}>
              <Text style={styles.modalLabel}>窗口标题</Text>
              <TextInput
                value={renameText}
                onChangeText={setRenameText}
                placeholder="输入新的窗口标题"
                placeholderTextColor="#6e7681"
                autoFocus
                style={styles.modalInput}
                onSubmitEditing={handleConfirmRename}
              />
            </View>

            <View style={styles.modalFooter}>
              <TouchableOpacity
                onPress={() => setRenameTarget(null)}
                disabled={renaming}
                style={styles.modalCancelBtn}
              >
                <Text style={styles.modalCancelText}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleConfirmRename}
                disabled={renaming || !renameText.trim()}
                style={[
                  styles.modalConfirmBtn,
                  (renaming || !renameText.trim()) && { opacity: 0.5 },
                ]}
              >
                {renaming ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Text style={styles.modalConfirmText}>保存</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </TouchableOpacity>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0d1117',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#30363d',
    backgroundColor: '#161b22',
  },
  headerLeft: {
    flex: 1,
    paddingRight: 10,
  },
  headerTitle: {
    color: '#e6edf3',
    fontSize: 20,
    fontWeight: '700',
  },
  headerSubtitle: {
    color: '#8b949e',
    fontSize: 12,
    marginTop: 2,
    maxWidth: 240,
  },
  profileSwitcherBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#1f6feb22',
    borderWidth: 1,
    borderColor: '#388bfd55',
    maxWidth: 220,
  },
  profileDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#3fb950',
  },
  profileSwitcherText: {
    color: '#79c0ff',
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  autoRefreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 36,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  autoRefreshBtnActive: {
    backgroundColor: '#23863622',
    borderColor: '#3fb95066',
  },
  autoRefreshDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  autoRefreshDotOn: {
    backgroundColor: '#3fb950',
  },
  autoRefreshDotOff: {
    backgroundColor: '#6e7681',
  },
  autoRefreshText: {
    color: '#8b949e',
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  autoRefreshTextActive: {
    color: '#3fb950',
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#21262d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  toolbar: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 8,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#30363d',
    backgroundColor: '#0d1117',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#161b22',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  searchInput: {
    flex: 1,
    color: '#e6edf3',
    fontSize: 14,
    padding: 0,
  },
  chipsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  chip: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: '#161b22',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  chipActive: {
    backgroundColor: '#1f6feb22',
    borderColor: '#388bfd',
  },
  chipText: {
    color: '#8b949e',
    fontSize: 12,
    fontWeight: '600',
  },
  chipTextActive: {
    color: '#79c0ff',
  },
  noticeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 14,
    marginTop: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#23863622',
    borderWidth: 1,
    borderColor: '#3fb950',
  },
  noticeText: {
    color: '#56d364',
    fontSize: 13,
    flex: 1,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
    gap: 12,
  },
  emptyTitle: {
    color: '#e6edf3',
    fontSize: 18,
    fontWeight: '600',
    textAlign: 'center',
  },
  emptyDesc: {
    color: '#8b949e',
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  primaryBtn: {
    marginTop: 8,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: '#238636',
  },
  primaryBtnText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '600',
  },
  list: {
    flex: 1,
  },
  listContent: {
    padding: 14,
    gap: 16,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#f8514922',
    borderWidth: 1,
    borderColor: '#f85149',
  },
  errorText: {
    color: '#ff7b72',
    fontSize: 13,
    flex: 1,
  },
  errorBannerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  errorActionBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  errorActionText: {
    color: '#e6edf3',
    fontSize: 12,
    fontWeight: '600',
  },
  errorStateDesc: {
    color: '#ff7b72',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  errorStateActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 8,
  },
  secondaryBtn: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  secondaryBtnText: {
    color: '#e6edf3',
    fontSize: 15,
    fontWeight: '600',
  },
  instanceSection: {
    gap: 10,
  },
  instanceHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
  },
  instanceHeader: {
    color: '#8b949e',
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    flex: 1,
  },
  launchTabBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: '#1f6feb22',
    borderWidth: 1,
    borderColor: '#388bfd55',
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    backgroundColor: '#161b22',
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#30363d',
    gap: 6,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  badges: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  procBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#21262d',
  },
  procBadgeAI: {
    backgroundColor: '#1f6feb22',
    borderWidth: 1,
    borderColor: '#388bfd66',
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  dotRunning: {
    backgroundColor: '#3fb950',
  },
  dotAttention: {
    backgroundColor: '#d29922',
  },
  dotIdle: {
    backgroundColor: '#6e7681',
  },
  procBadgeText: {
    color: '#c9d1d9',
    fontSize: 12,
    fontWeight: '600',
  },
  procBadgeTextAI: {
    color: '#79c0ff',
  },
  focusedTag: {
    color: '#3fb950',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  dims: {
    color: '#6e7681',
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  cardTitle: {
    color: '#e6edf3',
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 20,
  },
  previewBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#21262d',
  },
  previewPrefix: {
    color: '#58a6ff',
    fontSize: 12,
    fontWeight: '700',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  previewText: {
    flex: 1,
    color: '#9da7b3',
    fontSize: 12,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  cardBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 2,
  },
  cardCwd: {
    color: '#8b949e',
    fontSize: 12,
    flex: 1,
  },
  cardActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  cardActionBtn: {
    width: 28,
    height: 28,
    borderRadius: 7,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: '#000000aa',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: '#161b22',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#30363d',
    gap: 14,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalTitle: {
    color: '#e6edf3',
    fontSize: 16,
    fontWeight: '700',
  },
  switcherList: {
    gap: 8,
  },
  switcherItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  switcherItemActive: {
    borderColor: '#238636',
  },
  switcherItemName: {
    color: '#e6edf3',
    fontSize: 14,
    fontWeight: '600',
  },
  switcherItemUrl: {
    color: '#8b949e',
    fontSize: 12,
    marginTop: 2,
  },
  modalLinkBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#1f6feb22',
    borderWidth: 1,
    borderColor: '#388bfd55',
  },
  modalLinkText: {
    color: '#79c0ff',
    fontSize: 14,
    fontWeight: '600',
  },
  modalField: {
    gap: 6,
  },
  modalLabel: {
    color: '#c9d1d9',
    fontSize: 13,
    fontWeight: '600',
  },
  modalInput: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
    color: '#e6edf3',
    fontSize: 14,
  },
  segmentedRow: {
    flexDirection: 'row',
    gap: 8,
  },
  segmentedBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 8,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
    alignItems: 'center',
  },
  segmentedBtnActive: {
    backgroundColor: '#1f6feb22',
    borderColor: '#388bfd',
  },
  segmentedText: {
    color: '#8b949e',
    fontSize: 13,
    fontWeight: '600',
  },
  segmentedTextActive: {
    color: '#79c0ff',
  },
  modalFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 4,
  },
  modalCancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#21262d',
  },
  modalCancelText: {
    color: '#c9d1d9',
    fontSize: 14,
    fontWeight: '600',
  },
  modalConfirmBtn: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#238636',
    minWidth: 72,
    alignItems: 'center',
  },
  modalConfirmText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '700',
  },
});
