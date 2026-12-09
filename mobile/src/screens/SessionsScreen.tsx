import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { fetchSessions, formatCwd, getPrimaryProcessName, launchWindow } from '../lib/api';
import type { KittyInstance, KittyWindow, SelectedWindow, ServerConfig } from '../types/kitty';

interface SessionsScreenProps {
  config: ServerConfig | null;
  onSelectWindow: (selected: SelectedWindow) => void;
  onOpenSettings: () => void;
}

const AI_APPS = new Set(['codex', 'agy', 'claude', 'opencode', 'gemini', 'aider']);

function getWindowBadge(win: KittyWindow): { label: string; isRunning: boolean; isAI: boolean } {
  const proc = getPrimaryProcessName(win.foreground_processes, win.cmdline);
  const ps = win.program_status?.[0];
  const app = ps?.app || proc;
  const isAI = AI_APPS.has(app.toLowerCase()) || AI_APPS.has(proc.toLowerCase());
  const state = (ps?.state || '').toLowerCase();
  const isRunning =
    state === 'running' || state === 'busy' || state === 'working' || state === 'thinking';
  return { label: app, isRunning, isAI };
}

export function SessionsScreen({
  config,
  onSelectWindow,
  onOpenSettings,
}: SessionsScreenProps) {
  const [instances, setInstances] = useState<KittyInstance[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [launchingSocket, setLaunchingSocket] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (isRefresh = false) => {
      if (!config) return;
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await fetchSessions(config);
        setInstances(res.instances || []);
      } catch (err) {
        setError(err instanceof Error ? err.message : '连接失败');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [config]
  );

  useEffect(() => {
    load(false);
  }, [load]);

  const handleLaunchTab = useCallback(
    async (socket: string) => {
      if (!config || launchingSocket) return;
      setLaunchingSocket(socket);
      setError(null);
      try {
        await launchWindow(config, socket, { type: 'tab' });
        await load(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : '新建标签页失败');
      } finally {
        setLaunchingSocket(null);
      }
    },
    [config, launchingSocket, load]
  );

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View>
          <Text style={styles.headerTitle}>Kitty Sessions</Text>
          <Text style={styles.headerSubtitle} numberOfLines={1}>
            {config ? config.url : '未配置服务器'}
          </Text>
        </View>
        <View style={styles.headerActions}>
          {config && (
            <TouchableOpacity onPress={() => load(true)} style={styles.iconBtn}>
              <Ionicons name="refresh" size={20} color="#e6edf3" />
            </TouchableOpacity>
          )}
          <TouchableOpacity onPress={onOpenSettings} style={styles.iconBtn}>
            <Ionicons name="settings-outline" size={20} color="#e6edf3" />
          </TouchableOpacity>
        </View>
      </View>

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

          {instances.map((inst) => (
            <View key={inst.socket} style={styles.instanceSection}>
              <View style={styles.instanceHeaderRow}>
                <Text style={styles.instanceHeader} numberOfLines={1}>
                  {inst.name}
                </Text>
                <TouchableOpacity
                  onPress={() => handleLaunchTab(inst.socket)}
                  disabled={launchingSocket !== null}
                  style={[
                    styles.launchTabBtn,
                    launchingSocket !== null && styles.launchTabBtnDisabled,
                  ]}
                  accessibilityLabel={`New tab in ${inst.name}`}
                >
                  {launchingSocket === inst.socket ? (
                    <ActivityIndicator size="small" color="#79c0ff" />
                  ) : (
                    <Ionicons name="add" size={18} color="#79c0ff" />
                  )}
                </TouchableOpacity>
              </View>
              {inst.os_windows.map((osw) =>
                osw.tabs.map((tab) =>
                  tab.windows.map((win) => {
                    const badge = getWindowBadge(win);
                    return (
                      <TouchableOpacity
                        key={`${inst.socket}-${win.id}`}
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

                        {!!win.cwd && (
                          <Text style={styles.cardCwd} numberOfLines={1}>
                            {formatCwd(win.cwd)}
                          </Text>
                        )}
                      </TouchableOpacity>
                    );
                  })
                )
              )}
            </View>
          ))}
        </ScrollView>
      )}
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
  headerActions: {
    flexDirection: 'row',
    gap: 8,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#21262d',
    alignItems: 'center',
    justifyContent: 'center',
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
  launchTabBtnDisabled: {
    opacity: 0.5,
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
  cardCwd: {
    color: '#8b949e',
    fontSize: 12,
  },
});
