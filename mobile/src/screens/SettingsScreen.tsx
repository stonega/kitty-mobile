import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import {
  checkHealth,
  fetchMetrics,
  fetchSessions,
  isLanUrl,
  resolveBestEndpoint,
} from '../lib/api';
import type {
  HomeLayoutMode,
  ServerConfig,
  ServerMetrics,
  ServerProfile,
  SessionDisplayMode,
} from '../types/kitty';

interface SettingsScreenProps {
  profiles: ServerProfile[];
  activeProfileId: string | null;
  onSaveProfiles: (profiles: ServerProfile[], activeId: string | null) => Promise<void>;
  homeLayout: HomeLayoutMode;
  onChangeHomeLayout: (mode: HomeLayoutMode) => void;
  displayMode: SessionDisplayMode;
  onChangeDisplayMode: (mode: SessionDisplayMode) => void;
  onBack: () => void;
}

function generateProfileId(): string {
  return `profile_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function deriveNameFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.hostname || 'Default';
  } catch {
    return 'Default';
  }
}

function formatUptime(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function extractProfileUrls(profile: ServerProfile | null): {
  remoteUrl: string;
  localUrl: string;
} {
  if (!profile) return { remoteUrl: '', localUrl: '' };
  const remote =
    profile.remoteUrl?.trim() ||
    (profile.url && !isLanUrl(profile.url) ? profile.url.trim() : '');
  const local =
    profile.localUrl?.trim() ||
    (profile.url && isLanUrl(profile.url) ? profile.url.trim() : '');
  return { remoteUrl: remote, localUrl: local };
}

export function SettingsScreen({
  profiles,
  activeProfileId,
  onSaveProfiles,
  homeLayout,
  onChangeHomeLayout,
  displayMode,
  onChangeDisplayMode,
  onBack,
}: SettingsScreenProps) {
  const initialActive =
    profiles.find((p) => p.id === activeProfileId) ?? profiles[0] ?? null;
  const initialUrls = extractProfileUrls(initialActive);

  const [editingId, setEditingId] = useState<string | null>(initialActive?.id ?? null);
  const [name, setName] = useState(initialActive?.name ?? '');
  const [remoteUrl, setRemoteUrl] = useState(initialUrls.remoteUrl);
  const [localUrl, setLocalUrl] = useState(initialUrls.localUrl);
  const [token, setToken] = useState(initialActive?.token ?? '');
  const [testing, setTesting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (scannerOpen) {
        setScannerOpen(false);
        return true;
      }
      onBack();
      return true;
    });
    return () => sub.remove();
  }, [scannerOpen, onBack]);

  const [metrics, setMetrics] = useState<ServerMetrics | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [metricsError, setMetricsError] = useState<string | null>(null);

  const loadMetrics = useCallback(async () => {
    if (!initialActive) {
      setMetrics(null);
      setMetricsError(null);
      return;
    }
    setMetricsLoading(true);
    setMetricsError(null);
    try {
      const resolved = await resolveBestEndpoint(initialActive);
      const data = await fetchMetrics({ url: resolved.url, token: initialActive.token });
      setMetrics(data);
    } catch (err) {
      setMetricsError(err instanceof Error ? err.message : '获取诊断信息失败');
    } finally {
      setMetricsLoading(false);
    }
  }, [
    initialActive?.id,
    initialActive?.url,
    initialActive?.localUrl,
    initialActive?.remoteUrl,
    initialActive?.token,
  ]);

  useEffect(() => {
    let cancelled = false;
    if (!initialActive) {
      setMetrics(null);
      setMetricsError(null);
      return;
    }
    setMetricsLoading(true);
    setMetricsError(null);
    resolveBestEndpoint(initialActive)
      .then((resolved) => fetchMetrics({ url: resolved.url, token: initialActive.token }))
      .then((data) => {
        if (!cancelled) setMetrics(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setMetricsError(err instanceof Error ? err.message : '获取诊断信息失败');
        }
      })
      .finally(() => {
        if (!cancelled) setMetricsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    initialActive?.id,
    initialActive?.url,
    initialActive?.localUrl,
    initialActive?.remoteUrl,
    initialActive?.token,
  ]);

  const startNewProfile = () => {
    setEditingId(null);
    setName('');
    setRemoteUrl('');
    setLocalUrl('');
    setToken('');
    setStatusMsg(null);
  };

  const startEditProfile = (profile: ServerProfile) => {
    const urls = extractProfileUrls(profile);
    setEditingId(profile.id);
    setName(profile.name);
    setRemoteUrl(urls.remoteUrl);
    setLocalUrl(urls.localUrl);
    setToken(profile.token);
    setStatusMsg(null);
  };

  const handleSelectProfile = async (profile: ServerProfile) => {
    await onSaveProfiles(profiles, profile.id);
    setStatusMsg({ ok: true, text: `已切换到「${profile.name}」` });
  };

  const handleDeleteProfile = (profile: ServerProfile) => {
    Alert.alert('删除服务器', `确定要删除「${profile.name}」吗？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          const remaining = profiles.filter((p) => p.id !== profile.id);
          const nextActiveId =
            activeProfileId === profile.id ? remaining[0]?.id ?? null : activeProfileId;
          await onSaveProfiles(remaining, nextActiveId);
          if (editingId === profile.id) {
            const fallback = remaining.find((p) => p.id === nextActiveId) ?? null;
            if (fallback) {
              const fallbackUrls = extractProfileUrls(fallback);
              setEditingId(fallback.id);
              setName(fallback.name);
              setRemoteUrl(fallbackUrls.remoteUrl);
              setLocalUrl(fallbackUrls.localUrl);
              setToken(fallback.token);
            } else {
              startNewProfile();
            }
          }
          setStatusMsg({ ok: true, text: `已删除「${profile.name}」` });
        },
      },
    ]);
  };

  const handleOpenScanner = async () => {
    if (!permission?.granted) {
      const res = await requestPermission();
      if (!res.granted) {
        setStatusMsg({ ok: false, text: '需要相机权限才能扫描配对二维码' });
        return;
      }
    }
    setScannerOpen(true);
  };

  const handleBarcodeScanned = ({ data }: { data: string }) => {
    try {
      const parsed = JSON.parse(data);
      const qrUrl = typeof parsed.url === 'string' ? parsed.url.trim() : '';
      const qrLocalUrl = typeof parsed.local_url === 'string' ? parsed.local_url.trim() : '';

      if (qrLocalUrl) {
        setLocalUrl(qrLocalUrl);
      }
      if (qrUrl) {
        if (isLanUrl(qrUrl)) {
          if (!qrLocalUrl) {
            setLocalUrl(qrUrl);
          }
          setRemoteUrl('');
        } else {
          setRemoteUrl(qrUrl);
          if (!qrLocalUrl) {
            setLocalUrl('');
          }
        }
      }

      const nameSourceUrl = qrUrl || qrLocalUrl;
      if (nameSourceUrl && !name.trim()) {
        const suggested =
          (typeof parsed.name === 'string' && parsed.name.trim()) ||
          (typeof parsed.host === 'string' && parsed.host.trim()) ||
          deriveNameFromUrl(nameSourceUrl);
        setName(suggested);
      }

      if (parsed.token && typeof parsed.token === 'string') {
        setToken(parsed.token);
      }
      setScannerOpen(false);
      setStatusMsg({ ok: true, text: '已从二维码填入连接信息，请点击测试并保存' });
    } catch {
      setScannerOpen(false);
      setStatusMsg({ ok: false, text: '二维码格式无法识别' });
    }
  };

  const handleTestAndSave = async () => {
    const trimmedRemoteUrl = remoteUrl.trim().replace(/\/+$/, '');
    const trimmedLocalUrl = localUrl.trim().replace(/\/+$/, '');
    const primaryUrl = trimmedRemoteUrl || trimmedLocalUrl;
    const trimmedToken = token.trim();
    const trimmedName = name.trim() || deriveNameFromUrl(primaryUrl);

    if (!primaryUrl) {
      setStatusMsg({ ok: false, text: '请至少填写外网隧道地址或局域网地址' });
      return;
    }
    setTesting(true);
    setStatusMsg(null);
    try {
      const candidate: ServerConfig = {
        url: primaryUrl,
        token: trimmedToken,
        ...(trimmedLocalUrl ? { localUrl: trimmedLocalUrl } : {}),
        ...(trimmedRemoteUrl ? { remoteUrl: trimmedRemoteUrl } : {}),
      };
      const resolved = await resolveBestEndpoint(candidate);
      await checkHealth(resolved.url);
      const sessions = await fetchSessions({ url: resolved.url, token: trimmedToken });

      let nextProfiles: ServerProfile[];
      let nextActiveId: string;

      if (editingId && profiles.some((p) => p.id === editingId)) {
        nextActiveId = editingId;
        nextProfiles = profiles.map((p) =>
          p.id === editingId
            ? {
                ...p,
                name: trimmedName,
                url: primaryUrl,
                token: trimmedToken,
                localUrl: trimmedLocalUrl || undefined,
                remoteUrl: trimmedRemoteUrl || undefined,
              }
            : p
        );
      } else {
        const newProfile: ServerProfile = {
          id: generateProfileId(),
          name: trimmedName,
          url: primaryUrl,
          token: trimmedToken,
          ...(trimmedLocalUrl ? { localUrl: trimmedLocalUrl } : {}),
          ...(trimmedRemoteUrl ? { remoteUrl: trimmedRemoteUrl } : {}),
        };
        nextActiveId = newProfile.id;
        nextProfiles = [...profiles, newProfile];
        setEditingId(newProfile.id);
      }

      await onSaveProfiles(nextProfiles, nextActiveId);
      setName(trimmedName);
      setRemoteUrl(trimmedRemoteUrl);
      setLocalUrl(trimmedLocalUrl);
      setToken(trimmedToken);
      setStatusMsg({
        ok: true,
        text: `连接成功 (${resolved.route === 'lan' ? 'LAN' : 'REMOTE'})！发现 ${sessions.instances.length} 个 Kitty 实例`,
      });
      setTimeout(onBack, 600);
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : '连接失败',
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.backBtn}>
          <Ionicons name="chevron-back" size={22} color="#e6edf3" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>服务器连接</Text>
        <View style={{ width: 34 }} />
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {profiles.length > 0 && (
          <View style={styles.profilesSection}>
            <View style={styles.sectionHeaderRow}>
              <Text style={styles.sectionTitle}>已保存的服务器 ({profiles.length})</Text>
              <TouchableOpacity onPress={startNewProfile} style={styles.addProfileBtn}>
                <Ionicons name="add" size={16} color="#79c0ff" />
                <Text style={styles.addProfileBtnText}>新增</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.profilesList}>
              {profiles.map((profile) => {
                const isActive = profile.id === activeProfileId;
                const isEditing = profile.id === editingId;
                return (
                  <View
                    key={profile.id}
                    style={[
                      styles.profileCard,
                      isActive && styles.profileCardActive,
                      isEditing && styles.profileCardEditing,
                    ]}
                  >
                    <TouchableOpacity
                      style={styles.profileSelectArea}
                      onPress={() => handleSelectProfile(profile)}
                      activeOpacity={0.75}
                    >
                      <Ionicons
                        name={isActive ? 'checkmark-circle' : 'ellipse-outline'}
                        size={20}
                        color={isActive ? '#3fb950' : '#6e7681'}
                      />
                      <View style={styles.profileInfo}>
                        <View style={styles.profileNameRow}>
                          <Text style={styles.profileName} numberOfLines={1}>
                            {profile.name}
                          </Text>
                          {isActive && <Text style={styles.activePill}>当前</Text>}
                        </View>
                        <Text style={styles.profileUrl} numberOfLines={1}>
                          {profile.remoteUrl || profile.url}
                        </Text>
                        {Boolean(profile.localUrl && profile.localUrl !== (profile.remoteUrl || profile.url)) && (
                          <Text style={styles.profileLocalUrl} numberOfLines={1}>
                            LAN: {profile.localUrl}
                          </Text>
                        )}
                      </View>
                    </TouchableOpacity>

                    <View style={styles.profileActions}>
                      <TouchableOpacity
                        onPress={() => startEditProfile(profile)}
                        style={styles.profileActionBtn}
                        accessibilityLabel={`Edit ${profile.name}`}
                      >
                        <Ionicons
                          name="create-outline"
                          size={18}
                          color={isEditing ? '#79c0ff' : '#8b949e'}
                        />
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => handleDeleteProfile(profile)}
                        style={styles.profileActionBtn}
                        accessibilityLabel={`Delete ${profile.name}`}
                      >
                        <Ionicons name="trash-outline" size={18} color="#f85149" />
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              })}
            </View>
          </View>
        )}

        <View style={styles.layoutCard}>
          <View style={styles.diagTitleRow}>
            <Ionicons name="layers-outline" size={16} color="#58a6ff" />
            <Text style={styles.diagTitle}>外观与首页布局</Text>
            <Text style={styles.diagSubtitle}>· Home Layout</Text>
          </View>

          <View style={styles.prefGroup}>
            <Text style={styles.prefLabel}>Home Layout</Text>
            <View style={styles.segmentedRow}>
              <TouchableOpacity
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    Haptics.selectionAsync().catch(() => {});
                  }
                  onChangeHomeLayout('tabs');
                }}
                style={[
                  styles.segmentedBtn,
                  homeLayout === 'tabs' && styles.segmentedBtnActive,
                ]}
              >
                <Ionicons
                  name="browsers-outline"
                  size={15}
                  color={homeLayout === 'tabs' ? '#79c0ff' : '#8b949e'}
                />
                <Text
                  style={[
                    styles.segmentedText,
                    homeLayout === 'tabs' && styles.segmentedTextActive,
                  ]}
                >
                  窗口标签页 (默认)
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    Haptics.selectionAsync().catch(() => {});
                  }
                  onChangeHomeLayout('classic');
                }}
                style={[
                  styles.segmentedBtn,
                  homeLayout === 'classic' && styles.segmentedBtnActive,
                ]}
              >
                <Ionicons
                  name="albums-outline"
                  size={15}
                  color={homeLayout === 'classic' ? '#79c0ff' : '#8b949e'}
                />
                <Text
                  style={[
                    styles.segmentedText,
                    homeLayout === 'classic' && styles.segmentedTextActive,
                  ]}
                >
                  经典分组列表
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.prefGroup}>
            <Text style={styles.prefLabel}>Kitty Tab 显示样式</Text>
            <View style={styles.segmentedRow}>
              <TouchableOpacity
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    Haptics.selectionAsync().catch(() => {});
                  }
                  onChangeDisplayMode('list');
                }}
                style={[
                  styles.segmentedBtn,
                  displayMode === 'list' && styles.segmentedBtnActive,
                ]}
              >
                <Ionicons
                  name="list-outline"
                  size={15}
                  color={displayMode === 'list' ? '#79c0ff' : '#8b949e'}
                />
                <Text
                  style={[
                    styles.segmentedText,
                    displayMode === 'list' && styles.segmentedTextActive,
                  ]}
                >
                  列表 (List)
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    Haptics.selectionAsync().catch(() => {});
                  }
                  onChangeDisplayMode('grid');
                }}
                style={[
                  styles.segmentedBtn,
                  displayMode === 'grid' && styles.segmentedBtnActive,
                ]}
              >
                <Ionicons
                  name="grid-outline"
                  size={15}
                  color={displayMode === 'grid' ? '#79c0ff' : '#8b949e'}
                />
                <Text
                  style={[
                    styles.segmentedText,
                    displayMode === 'grid' && styles.segmentedTextActive,
                  ]}
                >
                  网格 (Grid)
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>

        {initialActive && (
          <View style={styles.diagCard}>
            <View style={styles.sectionHeaderRow}>
              <View style={styles.diagTitleRow}>
                <Ionicons name="pulse-outline" size={16} color="#3fb950" />
                <Text style={styles.diagTitle}>Server Diagnostics</Text>
                <Text style={styles.diagSubtitle} numberOfLines={1}>
                  · {initialActive.name}
                </Text>
              </View>
              <TouchableOpacity
                onPress={loadMetrics}
                disabled={metricsLoading}
                style={styles.diagRefreshBtn}
                accessibilityLabel="Refresh server diagnostics"
              >
                {metricsLoading ? (
                  <ActivityIndicator size="small" color="#79c0ff" />
                ) : (
                  <Ionicons name="refresh" size={16} color="#79c0ff" />
                )}
              </TouchableOpacity>
            </View>

            {metricsError && (
              <View style={styles.diagErrorBox}>
                <Ionicons name="alert-circle-outline" size={15} color="#ff7b72" />
                <Text style={styles.diagErrorText}>{metricsError}</Text>
              </View>
            )}

            {metrics ? (
              <View style={styles.diagGrid}>
                <View style={styles.diagStat}>
                  <Text style={styles.diagStatLabel}>Version</Text>
                  <Text style={styles.diagStatValue}>v{metrics.version}</Text>
                </View>
                <View style={styles.diagStat}>
                  <Text style={styles.diagStatLabel}>Uptime</Text>
                  <Text style={styles.diagStatValue}>
                    {formatUptime(metrics.uptime_sec)}
                  </Text>
                </View>
                <View style={styles.diagStat}>
                  <Text style={styles.diagStatLabel}>Active WS</Text>
                  <Text style={styles.diagStatValue}>{metrics.active_ws_clients}</Text>
                </View>
                <View style={styles.diagStat}>
                  <Text style={styles.diagStatLabel}>Kitty Sockets</Text>
                  <Text style={styles.diagStatValue}>{metrics.discovered_sockets}</Text>
                </View>
              </View>
            ) : metricsLoading ? (
              <Text style={styles.diagLoadingText}>正在加载服务器指标...</Text>
            ) : null}
          </View>
        )}

        <View style={styles.formCard}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.formTitle}>
              {editingId ? '编辑服务器' : '新增服务器'}
            </Text>
            {editingId && profiles.length > 0 && (
              <TouchableOpacity onPress={startNewProfile}>
                <Text style={styles.resetFormText}>切换为新增</Text>
              </TouchableOpacity>
            )}
          </View>

          <TouchableOpacity onPress={handleOpenScanner} style={styles.qrBtn}>
            <Ionicons name="qr-code-outline" size={20} color="#79c0ff" />
            <Text style={styles.qrBtnText}>扫描 kitty-bridge 配对二维码</Text>
          </TouchableOpacity>

          <View style={styles.field}>
            <Text style={styles.label}>名称</Text>
            <TextInput
              value={name}
              onChangeText={setName}
              placeholder="例如：Work Mac / Home Linux"
              placeholderTextColor="#6e7681"
              autoCorrect={false}
              style={styles.input}
            />
          </View>

          <View style={styles.field}>
            <Text style={styles.label}>Remote URL (外网隧道地址)</Text>
            <TextInput
              value={remoteUrl}
              onChangeText={setRemoteUrl}
              placeholder="https://kitty.example.com"
              placeholderTextColor="#6e7681"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              style={styles.input}
            />
          </View>

          <View style={styles.field}>
            <Text style={styles.label}>LAN URL (局域网地址，可选)</Text>
            <TextInput
              value={localUrl}
              onChangeText={setLocalUrl}
              placeholder="http://192.168.1.10:8787"
              placeholderTextColor="#6e7681"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              style={styles.input}
            />
            <Text style={styles.hint}>
              两者至少填写一项；同时配置时在局域网内自动直连，切换 4G/5G 时自动回落外网隧道
            </Text>
          </View>

          <View style={styles.field}>
            <Text style={styles.label}>Auth Token</Text>
            <TextInput
              value={token}
              onChangeText={setToken}
              placeholder="粘贴 kitty-bridge 启动时输出的 token"
              placeholderTextColor="#6e7681"
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              style={styles.input}
            />
          </View>

          {statusMsg && (
            <View
              style={[
                styles.statusBox,
                statusMsg.ok ? styles.statusOk : styles.statusErr,
              ]}
            >
              <Text style={statusMsg.ok ? styles.statusTextOk : styles.statusTextErr}>
                {statusMsg.text}
              </Text>
            </View>
          )}

          <TouchableOpacity
            onPress={handleTestAndSave}
            disabled={testing}
            style={[styles.saveBtn, testing && { opacity: 0.6 }]}
          >
            {testing ? (
              <ActivityIndicator color="#ffffff" />
            ) : (
              <Text style={styles.saveBtnText}>
                {editingId ? '测试并更新' : '测试并添加'}
              </Text>
            )}
          </TouchableOpacity>
        </View>
      </ScrollView>

      <Modal
        visible={scannerOpen}
        animationType="slide"
        onRequestClose={() => setScannerOpen(false)}
      >
        <View style={styles.scannerContainer}>
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={handleBarcodeScanned}
          />
          <View style={styles.scannerOverlay}>
            <Text style={styles.scannerHint}>对准电脑终端中 kitty-bridge 打印的二维码</Text>
            <TouchableOpacity
              onPress={() => setScannerOpen(false)}
              style={styles.cancelScanBtn}
            >
              <Text style={styles.cancelScanText}>取消</Text>
            </TouchableOpacity>
          </View>
        </View>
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
    paddingHorizontal: 10,
    paddingVertical: 12,
    backgroundColor: '#161b22',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#30363d',
  },
  backBtn: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    color: '#e6edf3',
    fontSize: 17,
    fontWeight: '700',
  },
  content: {
    padding: 16,
    gap: 18,
    paddingBottom: 32,
  },
  profilesSection: {
    gap: 10,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitle: {
    color: '#8b949e',
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  addProfileBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#1f6feb22',
    borderWidth: 1,
    borderColor: '#388bfd55',
  },
  addProfileBtnText: {
    color: '#79c0ff',
    fontSize: 12,
    fontWeight: '600',
  },
  profilesList: {
    gap: 8,
  },
  profileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 12,
    borderRadius: 12,
    backgroundColor: '#161b22',
    borderWidth: 1,
    borderColor: '#30363d',
    gap: 8,
  },
  profileCardActive: {
    borderColor: '#238636',
  },
  profileCardEditing: {
    borderColor: '#388bfd',
  },
  profileSelectArea: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  profileInfo: {
    flex: 1,
    gap: 2,
  },
  profileNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  profileName: {
    color: '#e6edf3',
    fontSize: 15,
    fontWeight: '600',
    flexShrink: 1,
  },
  activePill: {
    color: '#3fb950',
    fontSize: 10,
    fontWeight: '700',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
    backgroundColor: '#23863622',
    overflow: 'hidden',
  },
  profileUrl: {
    color: '#8b949e',
    fontSize: 12,
  },
  profileLocalUrl: {
    color: '#3fb950',
    fontSize: 11,
  },
  profileActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  profileActionBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: '#21262d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  layoutCard: {
    gap: 12,
    padding: 14,
    borderRadius: 12,
    backgroundColor: '#161b22',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  prefGroup: {
    gap: 7,
  },
  prefLabel: {
    color: '#8b949e',
    fontSize: 12,
    fontWeight: '600',
  },
  segmentedRow: {
    flexDirection: 'row',
    gap: 8,
  },
  segmentedBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderRadius: 9,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  segmentedBtnActive: {
    backgroundColor: '#1f6feb22',
    borderColor: '#388bfd',
  },
  segmentedText: {
    color: '#8b949e',
    fontSize: 12,
    fontWeight: '600',
  },
  segmentedTextActive: {
    color: '#79c0ff',
  },
  diagCard: {
    gap: 12,
    padding: 14,
    borderRadius: 12,
    backgroundColor: '#161b22',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  diagTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    paddingRight: 8,
  },
  diagTitle: {
    color: '#e6edf3',
    fontSize: 14,
    fontWeight: '700',
  },
  diagSubtitle: {
    color: '#8b949e',
    fontSize: 12,
    flexShrink: 1,
  },
  diagRefreshBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: '#1f6feb22',
    borderWidth: 1,
    borderColor: '#388bfd55',
    alignItems: 'center',
    justifyContent: 'center',
  },
  diagErrorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#f8514922',
    borderWidth: 1,
    borderColor: '#f85149',
  },
  diagErrorText: {
    color: '#ff7b72',
    fontSize: 12,
    flex: 1,
  },
  diagGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  diagStat: {
    flexBasis: '48%',
    flexGrow: 1,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 8,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#21262d',
    gap: 2,
  },
  diagStatLabel: {
    color: '#8b949e',
    fontSize: 11,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  diagStatValue: {
    color: '#e6edf3',
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  diagLoadingText: {
    color: '#8b949e',
    fontSize: 12,
  },
  formCard: {
    gap: 14,
    padding: 14,
    borderRadius: 12,
    backgroundColor: '#161b22',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  formTitle: {
    color: '#e6edf3',
    fontSize: 15,
    fontWeight: '700',
  },
  resetFormText: {
    color: '#79c0ff',
    fontSize: 13,
    fontWeight: '600',
  },
  qrBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: '#1f6feb22',
    borderWidth: 1,
    borderColor: '#388bfd',
  },
  qrBtnText: {
    color: '#79c0ff',
    fontSize: 14,
    fontWeight: '600',
  },
  field: {
    gap: 6,
  },
  label: {
    color: '#e6edf3',
    fontSize: 13,
    fontWeight: '600',
  },
  input: {
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
    color: '#e6edf3',
    fontSize: 15,
  },
  hint: {
    color: '#8b949e',
    fontSize: 12,
    lineHeight: 17,
  },
  statusBox: {
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
  },
  statusOk: {
    backgroundColor: '#23863622',
    borderColor: '#3fb950',
  },
  statusErr: {
    backgroundColor: '#f8514922',
    borderColor: '#f85149',
  },
  statusTextOk: {
    color: '#56d364',
    fontSize: 13,
  },
  statusTextErr: {
    color: '#ff7b72',
    fontSize: 13,
  },
  saveBtn: {
    marginTop: 4,
    paddingVertical: 13,
    borderRadius: 10,
    backgroundColor: '#238636',
    alignItems: 'center',
  },
  saveBtnText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '700',
  },
  scannerContainer: {
    flex: 1,
    backgroundColor: '#000',
  },
  scannerOverlay: {
    position: 'absolute',
    bottom: 48,
    left: 20,
    right: 20,
    alignItems: 'center',
    gap: 16,
  },
  scannerHint: {
    color: '#ffffff',
    fontSize: 14,
    backgroundColor: '#000000aa',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    overflow: 'hidden',
  },
  cancelScanBtn: {
    paddingHorizontal: 28,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: '#21262d',
  },
  cancelScanText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '600',
  },
});
