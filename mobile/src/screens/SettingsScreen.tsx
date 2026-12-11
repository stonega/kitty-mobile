import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  KeyboardAvoidingView,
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
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import {
  checkHealth,
  fetchMetrics,
  fetchSessions,
  isLanUrl,
  resolveBestEndpoint,
} from '../lib/api';
import { deriveAppPalette, useAppTheme } from '../lib/appTheme';
import { ConfirmDialog } from '../components/ConfirmDialog';
import {
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  TERMINAL_FONT_SIZE_PRESETS,
  TERMINAL_THEMES,
  type TerminalThemeId,
} from '../lib/promptStore';
import type {
  HomeLayoutMode,
  ServerConfig,
  ServerMetrics,
  ServerProfile,
  SessionDisplayMode,
  TerminalThemeColors,
} from '../types/kitty';

interface SettingsScreenProps {
  profiles: ServerProfile[];
  activeProfileId: string | null;
  onSaveProfiles: (profiles: ServerProfile[], activeId: string | null) => Promise<void>;
  homeLayout: HomeLayoutMode;
  onChangeHomeLayout: (mode: HomeLayoutMode) => void;
  displayMode: SessionDisplayMode;
  onChangeDisplayMode: (mode: SessionDisplayMode) => void;
  appThemeSync: boolean;
  onToggleAppThemeSync: (enabled: boolean) => void;
  terminalTheme: TerminalThemeId;
  onChangeTerminalTheme: (theme: TerminalThemeId) => void;
  terminalFontSize: number;
  onChangeTerminalFontSize: (size: number) => void;
  keepAwake: boolean;
  onToggleKeepAwake: (enabled: boolean) => void;
  notificationsEnabled: boolean;
  onToggleNotifications: (enabled: boolean) => void;
  kittyColors: TerminalThemeColors | null;
  onBack: () => void;
}

const DESKTOP_INSTALL_CMD =
  'curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --with-cloudflared --configure-kitty';
const DESKTOP_START_CMD = 'kitty-bridge -tunnel';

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
  appThemeSync,
  onToggleAppThemeSync,
  terminalTheme,
  onChangeTerminalTheme,
  terminalFontSize,
  onChangeTerminalFontSize,
  keepAwake,
  onToggleKeepAwake,
  notificationsEnabled,
  onToggleNotifications,
  kittyColors,
  onBack,
}: SettingsScreenProps) {
  const palette = useAppTheme();
  const previewPalette = React.useMemo(() => deriveAppPalette(kittyColors), [kittyColors]);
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
  const [editorOpen, setEditorOpen] = useState(profiles.length === 0);
  const [setupGuideOpen, setSetupGuideOpen] = useState(profiles.length === 0);
  const [manualInputOpen, setManualInputOpen] = useState(profiles.length > 0);
  const [copiedCmd, setCopiedCmd] = useState<'install' | 'start' | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (scannerOpen) {
        setScannerOpen(false);
        return true;
      }
      if (editorOpen) {
        setEditorOpen(false);
        return true;
      }
      onBack();
      return true;
    });
    return () => sub.remove();
  }, [scannerOpen, editorOpen, onBack]);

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
    setSetupGuideOpen(true);
    setManualInputOpen(false);
    setEditorOpen(true);
  };

  const startEditProfile = (profile: ServerProfile) => {
    const urls = extractProfileUrls(profile);
    setEditingId(profile.id);
    setName(profile.name);
    setRemoteUrl(urls.remoteUrl);
    setLocalUrl(urls.localUrl);
    setToken(profile.token);
    setStatusMsg(null);
    setSetupGuideOpen(false);
    setManualInputOpen(true);
    setEditorOpen(true);
  };

  const handleCopyCommand = async (key: 'install' | 'start', text: string) => {
    await Clipboard.setStringAsync(text);
    Haptics.selectionAsync().catch(() => {});
    setCopiedCmd(key);
    setTimeout(() => {
      setCopiedCmd((curr) => (curr === key ? null : curr));
    }, 1800);
  };

  const handleSelectProfile = async (profile: ServerProfile) => {
    await onSaveProfiles(profiles, profile.id);
    setStatusMsg({ ok: true, text: `已切换到「${profile.name}」` });
  };

  const [deleteTarget, setDeleteTarget] = useState<ServerProfile | null>(null);
  const [deletingProfile, setDeletingProfile] = useState(false);

  const handleDeleteProfile = (profile: ServerProfile) => {
    setDeleteTarget(profile);
  };

  const handleConfirmDeleteProfile = async () => {
    if (!deleteTarget) return;
    const profile = deleteTarget;
    setDeletingProfile(true);
    try {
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
    } finally {
      setDeletingProfile(false);
      setDeleteTarget(null);
    }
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
      setManualInputOpen(true);
      setSetupGuideOpen(false);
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
      setTimeout(() => {
        setEditorOpen(false);
        if (profiles.length === 0) {
          onBack();
        }
      }, 600);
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
    <View style={[styles.container, { backgroundColor: palette.bg }]}>
      <View style={[styles.header, { backgroundColor: palette.surface, borderBottomColor: palette.border }]}>
        <TouchableOpacity onPress={onBack} style={styles.backBtn}>
          <Ionicons name="chevron-back" size={22} color={palette.text} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, { color: palette.text }]}>服务器连接</Text>
        <View style={{ width: 34 }} />
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {profiles.length === 0 ? (
          <TouchableOpacity
            onPress={startNewProfile}
            activeOpacity={0.8}
            style={[
              styles.qrBtn,
              { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
            ]}
          >
            <Ionicons name="add-circle-outline" size={20} color={palette.accent} />
            <Text style={[styles.qrBtnText, { color: palette.accent }]}>添加服务器连接</Text>
          </TouchableOpacity>
        ) : (
          <View style={styles.profilesSection}>
            <View style={styles.sectionHeaderRow}>
              <Text style={[styles.sectionTitle, { color: palette.textMuted }]}>
                已保存的服务器 ({profiles.length})
              </Text>
              <TouchableOpacity
                onPress={startNewProfile}
                style={[
                  styles.addProfileBtn,
                  { backgroundColor: `${palette.accent}22`, borderColor: `${palette.accent}55` },
                ]}
              >
                <Ionicons name="add" size={16} color={palette.accent} />
                <Text style={[styles.addProfileBtnText, { color: palette.accent }]}>新增</Text>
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
                      { backgroundColor: palette.surface, borderColor: palette.border },
                      isActive && { borderColor: palette.success },
                      isEditing && { borderColor: palette.accent },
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
                        color={isActive ? palette.success : palette.textMuted}
                      />
                      <View style={styles.profileInfo}>
                        <View style={styles.profileNameRow}>
                          <Text style={[styles.profileName, { color: palette.text }]} numberOfLines={1}>
                            {profile.name}
                          </Text>
                          {isActive && (
                            <Text
                              style={[
                                styles.activePill,
                                { color: palette.success, backgroundColor: `${palette.success}22` },
                              ]}
                            >
                              当前
                            </Text>
                          )}
                        </View>
                        <Text style={[styles.profileUrl, { color: palette.textMuted }]} numberOfLines={1}>
                          {profile.remoteUrl || profile.url}
                        </Text>
                        {Boolean(profile.localUrl && profile.localUrl !== (profile.remoteUrl || profile.url)) && (
                          <Text style={[styles.profileLocalUrl, { color: palette.success }]} numberOfLines={1}>
                            LAN: {profile.localUrl}
                          </Text>
                        )}
                      </View>
                    </TouchableOpacity>

                    <View style={styles.profileActions}>
                      <TouchableOpacity
                        onPress={() => startEditProfile(profile)}
                        style={[styles.profileActionBtn, { backgroundColor: palette.surfaceElevated }]}
                        accessibilityLabel={`Edit ${profile.name}`}
                      >
                        <Ionicons
                          name="create-outline"
                          size={18}
                          color={isEditing ? palette.accent : palette.textMuted}
                        />
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => handleDeleteProfile(profile)}
                        style={[styles.profileActionBtn, { backgroundColor: palette.surfaceElevated }]}
                        accessibilityLabel={`Delete ${profile.name}`}
                      >
                        <Ionicons name="trash-outline" size={18} color={palette.danger} />
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              })}
            </View>
          </View>
        )}

        <View
          style={[
            styles.layoutCard,
            { backgroundColor: palette.surface, borderColor: palette.border },
          ]}
        >
          <View style={styles.diagTitleRow}>
            <Ionicons name="layers-outline" size={16} color={palette.accent} />
            <Text style={[styles.diagTitle, { color: palette.text }]}>外观与首页布局</Text>
            <Text style={[styles.diagSubtitle, { color: palette.textMuted }]}>· Home Layout</Text>
          </View>

          <View style={styles.prefGroup}>
            <Text style={[styles.prefLabel, { color: palette.textMuted }]}>App 主题色跟随 Kitty</Text>
            <View style={styles.segmentedRow}>
              <TouchableOpacity
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    Haptics.selectionAsync().catch(() => {});
                  }
                  onToggleAppThemeSync(true);
                }}
                style={[
                  styles.segmentedBtn,
                  { backgroundColor: palette.bg, borderColor: palette.border },
                  appThemeSync && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
                ]}
              >
                <Ionicons
                  name="color-palette-outline"
                  size={15}
                  color={appThemeSync ? palette.accent : palette.textMuted}
                />
                <Text
                  style={[
                    styles.segmentedText,
                    { color: appThemeSync ? palette.accent : palette.textMuted },
                  ]}
                >
                  开启 (默认)
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    Haptics.selectionAsync().catch(() => {});
                  }
                  onToggleAppThemeSync(false);
                }}
                style={[
                  styles.segmentedBtn,
                  { backgroundColor: palette.bg, borderColor: palette.border },
                  !appThemeSync && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
                ]}
              >
                <Ionicons
                  name="moon-outline"
                  size={15}
                  color={!appThemeSync ? palette.accent : palette.textMuted}
                />
                <Text
                  style={[
                    styles.segmentedText,
                    { color: !appThemeSync ? palette.accent : palette.textMuted },
                  ]}
                >
                  关闭
                </Text>
              </TouchableOpacity>
            </View>
            <View style={styles.swatchRow}>
              <View style={styles.swatchDots}>
                {[
                  { key: 'bg', color: previewPalette.bg },
                  { key: 'surface', color: previewPalette.surface },
                  { key: 'accent', color: previewPalette.accent },
                  { key: 'success', color: previewPalette.success },
                  { key: 'warning', color: previewPalette.warning },
                  { key: 'danger', color: previewPalette.danger },
                ].map((s) => (
                  <View
                    key={s.key}
                    style={[
                      styles.swatchDot,
                      { backgroundColor: s.color, borderColor: palette.border },
                    ]}
                  />
                ))}
              </View>
              <Text style={[styles.swatchHint, { color: palette.textMuted }]} numberOfLines={1}>
                {kittyColors
                  ? `${previewPalette.isDark ? 'Dark' : 'Light'} · ${previewPalette.bg} / ${previewPalette.accent}`
                  : '等待同步桌面 Kitty 配色'}
              </Text>
            </View>
          </View>

          <View style={styles.prefGroup}>
            <Text style={[styles.prefLabel, { color: palette.textMuted }]}>终端显示主题</Text>
            <View style={styles.themeGrid}>
              {TERMINAL_THEMES.map((item) => {
                const active = terminalTheme === item.id;
                const dotColor =
                  item.id === 'kitty-sync'
                    ? kittyColors?.background || item.background
                    : item.background;
                return (
                  <TouchableOpacity
                    key={item.id}
                    onPress={() => {
                      if (Platform.OS !== 'web') {
                        Haptics.selectionAsync().catch(() => {});
                      }
                      onChangeTerminalTheme(item.id);
                    }}
                    style={[
                      styles.themeChip,
                      { backgroundColor: palette.bg, borderColor: palette.border },
                      active && {
                        backgroundColor: `${palette.accent}22`,
                        borderColor: palette.accent,
                      },
                    ]}
                    accessibilityLabel={`Select terminal theme ${item.label}`}
                  >
                    <View
                      style={[
                        styles.themeDot,
                        { backgroundColor: dotColor, borderColor: palette.border },
                      ]}
                    />
                    <Text
                      style={[
                        styles.themeChipText,
                        { color: active ? palette.accent : palette.textMuted },
                      ]}
                      numberOfLines={1}
                    >
                      {item.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          <View style={styles.prefGroup}>
            <View style={styles.prefLabelRow}>
              <Text style={[styles.prefLabel, { color: palette.textMuted }]}>
                终端默认字号 · {terminalFontSize} pt
              </Text>
              <Text style={[styles.prefLabelHint, { color: palette.textMuted }]}>
                终端页支持双指缩放
              </Text>
            </View>
            <View style={styles.fontSizeRow}>
              <TouchableOpacity
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    Haptics.selectionAsync().catch(() => {});
                  }
                  onChangeTerminalFontSize(Math.max(MIN_TERMINAL_FONT_SIZE, terminalFontSize - 1));
                }}
                disabled={terminalFontSize <= MIN_TERMINAL_FONT_SIZE}
                style={[
                  styles.fontStepBtn,
                  { backgroundColor: palette.bg, borderColor: palette.border },
                  terminalFontSize <= MIN_TERMINAL_FONT_SIZE && styles.btnDisabled,
                ]}
                accessibilityLabel="Decrease terminal font size"
              >
                <Text style={[styles.fontStepText, { color: palette.text }]}>A-</Text>
              </TouchableOpacity>
              {TERMINAL_FONT_SIZE_PRESETS.map((preset) => {
                const active = terminalFontSize === preset;
                return (
                  <TouchableOpacity
                    key={preset}
                    onPress={() => {
                      if (Platform.OS !== 'web') {
                        Haptics.selectionAsync().catch(() => {});
                      }
                      onChangeTerminalFontSize(preset);
                    }}
                    style={[
                      styles.fontPresetBtn,
                      { backgroundColor: palette.bg, borderColor: palette.border },
                      active && {
                        backgroundColor: `${palette.accent}22`,
                        borderColor: palette.accent,
                      },
                    ]}
                    accessibilityLabel={`Set terminal font size to ${preset}`}
                  >
                    <Text
                      style={[
                        styles.fontPresetText,
                        { color: active ? palette.accent : palette.textMuted },
                      ]}
                    >
                      {preset}
                    </Text>
                  </TouchableOpacity>
                );
              })}
              <TouchableOpacity
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    Haptics.selectionAsync().catch(() => {});
                  }
                  onChangeTerminalFontSize(Math.min(MAX_TERMINAL_FONT_SIZE, terminalFontSize + 1));
                }}
                disabled={terminalFontSize >= MAX_TERMINAL_FONT_SIZE}
                style={[
                  styles.fontStepBtn,
                  { backgroundColor: palette.bg, borderColor: palette.border },
                  terminalFontSize >= MAX_TERMINAL_FONT_SIZE && styles.btnDisabled,
                ]}
                accessibilityLabel="Increase terminal font size"
              >
                <Text style={[styles.fontStepText, { color: palette.text }]}>A+</Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.prefGroup}>
            <Text style={[styles.prefLabel, { color: palette.textMuted }]}>终端屏幕常亮 (Keep Awake)</Text>
            <View style={styles.segmentedRow}>
              <TouchableOpacity
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    Haptics.selectionAsync().catch(() => {});
                  }
                  onToggleKeepAwake(true);
                }}
                style={[
                  styles.segmentedBtn,
                  { backgroundColor: palette.bg, borderColor: palette.border },
                  keepAwake && { backgroundColor: `${palette.warning}22`, borderColor: palette.warning },
                ]}
              >
                <Ionicons
                  name="bulb"
                  size={15}
                  color={keepAwake ? palette.warning : palette.textMuted}
                />
                <Text
                  style={[
                    styles.segmentedText,
                    { color: keepAwake ? palette.warning : palette.textMuted },
                  ]}
                >
                  开启
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    Haptics.selectionAsync().catch(() => {});
                  }
                  onToggleKeepAwake(false);
                }}
                style={[
                  styles.segmentedBtn,
                  { backgroundColor: palette.bg, borderColor: palette.border },
                  !keepAwake && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
                ]}
              >
                <Ionicons
                  name="bulb-outline"
                  size={15}
                  color={!keepAwake ? palette.accent : palette.textMuted}
                />
                <Text
                  style={[
                    styles.segmentedText,
                    { color: !keepAwake ? palette.accent : palette.textMuted },
                  ]}
                >
                  关闭 (默认)
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.prefGroup}>
            <Text style={[styles.prefLabel, { color: palette.textMuted }]}>AI 任务完成 / 审批系统通知</Text>
            <View style={styles.segmentedRow}>
              <TouchableOpacity
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    Haptics.selectionAsync().catch(() => {});
                  }
                  onToggleNotifications(true);
                }}
                style={[
                  styles.segmentedBtn,
                  { backgroundColor: palette.bg, borderColor: palette.border },
                  notificationsEnabled && {
                    backgroundColor: `${palette.accent}22`,
                    borderColor: palette.accent,
                  },
                ]}
              >
                <Ionicons
                  name="notifications-outline"
                  size={15}
                  color={notificationsEnabled ? palette.accent : palette.textMuted}
                />
                <Text
                  style={[
                    styles.segmentedText,
                    { color: notificationsEnabled ? palette.accent : palette.textMuted },
                  ]}
                >
                  开启 (默认)
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    Haptics.selectionAsync().catch(() => {});
                  }
                  onToggleNotifications(false);
                }}
                style={[
                  styles.segmentedBtn,
                  { backgroundColor: palette.bg, borderColor: palette.border },
                  !notificationsEnabled && {
                    backgroundColor: `${palette.accent}22`,
                    borderColor: palette.accent,
                  },
                ]}
              >
                <Ionicons
                  name="notifications-off-outline"
                  size={15}
                  color={!notificationsEnabled ? palette.accent : palette.textMuted}
                />
                <Text
                  style={[
                    styles.segmentedText,
                    { color: !notificationsEnabled ? palette.accent : palette.textMuted },
                  ]}
                >
                  关闭
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.prefGroup}>
            <Text style={[styles.prefLabel, { color: palette.textMuted }]}>Home Layout</Text>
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
                  { backgroundColor: palette.bg, borderColor: palette.border },
                  homeLayout === 'tabs' && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
                ]}
              >
                <Ionicons
                  name="browsers-outline"
                  size={15}
                  color={homeLayout === 'tabs' ? palette.accent : palette.textMuted}
                />
                <Text
                  style={[
                    styles.segmentedText,
                    { color: homeLayout === 'tabs' ? palette.accent : palette.textMuted },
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
                  { backgroundColor: palette.bg, borderColor: palette.border },
                  homeLayout === 'classic' && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
                ]}
              >
                <Ionicons
                  name="albums-outline"
                  size={15}
                  color={homeLayout === 'classic' ? palette.accent : palette.textMuted}
                />
                <Text
                  style={[
                    styles.segmentedText,
                    { color: homeLayout === 'classic' ? palette.accent : palette.textMuted },
                  ]}
                >
                  经典分组列表
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.prefGroup}>
            <Text style={[styles.prefLabel, { color: palette.textMuted }]}>Kitty Tab 显示样式</Text>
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
                  { backgroundColor: palette.bg, borderColor: palette.border },
                  displayMode === 'list' && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
                ]}
              >
                <Ionicons
                  name="list-outline"
                  size={15}
                  color={displayMode === 'list' ? palette.accent : palette.textMuted}
                />
                <Text
                  style={[
                    styles.segmentedText,
                    { color: displayMode === 'list' ? palette.accent : palette.textMuted },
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
                  { backgroundColor: palette.bg, borderColor: palette.border },
                  displayMode === 'grid' && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
                ]}
              >
                <Ionicons
                  name="grid-outline"
                  size={15}
                  color={displayMode === 'grid' ? palette.accent : palette.textMuted}
                />
                <Text
                  style={[
                    styles.segmentedText,
                    { color: displayMode === 'grid' ? palette.accent : palette.textMuted },
                  ]}
                >
                  网格 (Grid)
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>

        {initialActive && (
          <View
            style={[
              styles.diagCard,
              { backgroundColor: palette.surface, borderColor: palette.border },
            ]}
          >
            <View style={styles.sectionHeaderRow}>
              <View style={styles.diagTitleRow}>
                <Ionicons name="pulse-outline" size={16} color={palette.success} />
                <Text style={[styles.diagTitle, { color: palette.text }]}>Server Diagnostics</Text>
                <Text style={[styles.diagSubtitle, { color: palette.textMuted }]} numberOfLines={1}>
                  · {initialActive.name}
                </Text>
              </View>
              <TouchableOpacity
                onPress={loadMetrics}
                disabled={metricsLoading}
                style={[
                  styles.diagRefreshBtn,
                  { backgroundColor: `${palette.accent}22`, borderColor: `${palette.accent}55` },
                ]}
                accessibilityLabel="Refresh server diagnostics"
              >
                {metricsLoading ? (
                  <ActivityIndicator size="small" color={palette.accent} />
                ) : (
                  <Ionicons name="refresh" size={16} color={palette.accent} />
                )}
              </TouchableOpacity>
            </View>

            {metricsError && (
              <View
                style={[
                  styles.diagErrorBox,
                  { backgroundColor: `${palette.danger}22`, borderColor: palette.danger },
                ]}
              >
                <Ionicons name="alert-circle-outline" size={15} color={palette.danger} />
                <Text style={[styles.diagErrorText, { color: palette.danger }]}>{metricsError}</Text>
              </View>
            )}

            {metrics ? (
              <View style={styles.diagGrid}>
                <View
                  style={[
                    styles.diagStat,
                    { backgroundColor: palette.bg, borderColor: palette.border },
                  ]}
                >
                  <Text style={[styles.diagStatLabel, { color: palette.textMuted }]}>Version</Text>
                  <Text style={[styles.diagStatValue, { color: palette.text }]}>v{metrics.version}</Text>
                </View>
                <View
                  style={[
                    styles.diagStat,
                    { backgroundColor: palette.bg, borderColor: palette.border },
                  ]}
                >
                  <Text style={[styles.diagStatLabel, { color: palette.textMuted }]}>Uptime</Text>
                  <Text style={[styles.diagStatValue, { color: palette.text }]}>
                    {formatUptime(metrics.uptime_sec)}
                  </Text>
                </View>
                <View
                  style={[
                    styles.diagStat,
                    { backgroundColor: palette.bg, borderColor: palette.border },
                  ]}
                >
                  <Text style={[styles.diagStatLabel, { color: palette.textMuted }]}>Active WS</Text>
                  <Text style={[styles.diagStatValue, { color: palette.text }]}>{metrics.active_ws_clients}</Text>
                </View>
                <View
                  style={[
                    styles.diagStat,
                    { backgroundColor: palette.bg, borderColor: palette.border },
                  ]}
                >
                  <Text style={[styles.diagStatLabel, { color: palette.textMuted }]}>Kitty Sockets</Text>
                  <Text style={[styles.diagStatValue, { color: palette.text }]}>{metrics.discovered_sockets}</Text>
                </View>
              </View>
            ) : metricsLoading ? (
              <Text style={[styles.diagLoadingText, { color: palette.textMuted }]}>正在加载服务器指标...</Text>
            ) : null}
          </View>
        )}
      </ScrollView>

      {/* Edit / Add Server Bottom Sheet */}
      <Modal
        visible={editorOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setEditorOpen(false)}
      >
        <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.58)' }}>
          <TouchableOpacity
            style={{ flex: 1 }}
            activeOpacity={1}
            onPress={() => setEditorOpen(false)}
          />
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          >
            <View
              style={{
                backgroundColor: palette.surface,
                borderTopLeftRadius: 20,
                borderTopRightRadius: 20,
                borderTopWidth: 1,
                borderColor: palette.border,
                maxHeight: '88%',
                paddingBottom: 16,
              }}
            >
              <View style={{ alignItems: 'center', paddingTop: 10, paddingBottom: 4 }}>
                <View
                  style={{
                    width: 38,
                    height: 4,
                    borderRadius: 2,
                    backgroundColor: palette.border,
                  }}
                />
              </View>
              <View
                style={[
                  styles.sectionHeaderRow,
                  { paddingHorizontal: 18, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.border },
                ]}
              >
                <Text style={[styles.formTitle, { color: palette.text }]}>
                  {editingId ? '编辑服务器' : '新增服务器'}
                </Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  {editingId && profiles.length > 0 && (
                    <TouchableOpacity onPress={startNewProfile}>
                      <Text style={[styles.resetFormText, { color: palette.accent }]}>切换为新增</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    onPress={() => setEditorOpen(false)}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Ionicons name="close" size={22} color={palette.textMuted} />
                  </TouchableOpacity>
                </View>
              </View>

              <ScrollView
                contentContainerStyle={{ padding: 18, gap: 14 }}
                keyboardShouldPersistTaps="handled"
              >
                <TouchableOpacity
                  onPress={handleOpenScanner}
                  style={[
                    styles.qrBtn,
                    { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
                  ]}
                >
                  <Ionicons name="qr-code-outline" size={20} color={palette.accent} />
                  <Text style={[styles.qrBtnText, { color: palette.accent }]}>扫描 kitty-bridge 配对二维码</Text>
                </TouchableOpacity>

                <View
                  style={[
                    styles.setupGuideCard,
                    { backgroundColor: palette.bg, borderColor: palette.border },
                  ]}
                >
                  <TouchableOpacity
                    activeOpacity={0.75}
                    onPress={() => setSetupGuideOpen((v) => !v)}
                    style={styles.setupGuideHeader}
                  >
                    <View style={styles.setupGuideHeaderLeft}>
                      <Ionicons name="terminal-outline" size={15} color={palette.accent} />
                      <Text style={[styles.setupGuideTitle, { color: palette.text }]}>
                        电脑端配置说明
                      </Text>
                    </View>
                    <Ionicons
                      name={setupGuideOpen ? 'chevron-up' : 'chevron-down'}
                      size={16}
                      color={palette.textMuted}
                    />
                  </TouchableOpacity>

                  {setupGuideOpen && (
                    <View style={styles.setupGuideBody}>
                      <View style={styles.setupStep}>
                        <Text style={[styles.setupStepTitle, { color: palette.text }]}>
                          1. 在电脑终端一键安装并开启 Kitty 远程控制
                        </Text>
                        <View
                          style={[
                            styles.codeBox,
                            { backgroundColor: palette.surface, borderColor: palette.border },
                          ]}
                        >
                          <Text
                            selectable
                            style={[styles.codeText, { color: palette.text }]}
                            numberOfLines={2}
                          >
                            {DESKTOP_INSTALL_CMD}
                          </Text>
                          <TouchableOpacity
                            onPress={() => handleCopyCommand('install', DESKTOP_INSTALL_CMD)}
                            style={[
                              styles.copyMiniBtn,
                              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                            ]}
                          >
                            <Ionicons
                              name={copiedCmd === 'install' ? 'checkmark' : 'copy-outline'}
                              size={13}
                              color={copiedCmd === 'install' ? palette.success : palette.textMuted}
                            />
                            <Text
                              style={[
                                styles.copyMiniText,
                                { color: copiedCmd === 'install' ? palette.success : palette.textMuted },
                              ]}
                            >
                              {copiedCmd === 'install' ? '已复制' : '复制'}
                            </Text>
                          </TouchableOpacity>
                        </View>
                        <Text style={[styles.setupStepHint, { color: palette.textMuted }]}>
                          安装完成后请重启电脑端 Kitty 使配置生效
                        </Text>
                      </View>

                      <View style={styles.setupStep}>
                        <Text style={[styles.setupStepTitle, { color: palette.text }]}>
                          2. 启动桥接服务并生成配对二维码
                        </Text>
                        <View
                          style={[
                            styles.codeBox,
                            { backgroundColor: palette.surface, borderColor: palette.border },
                          ]}
                        >
                          <Text selectable style={[styles.codeText, { color: palette.text }]}>
                            {DESKTOP_START_CMD}
                          </Text>
                          <TouchableOpacity
                            onPress={() => handleCopyCommand('start', DESKTOP_START_CMD)}
                            style={[
                              styles.copyMiniBtn,
                              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                            ]}
                          >
                            <Ionicons
                              name={copiedCmd === 'start' ? 'checkmark' : 'copy-outline'}
                              size={13}
                              color={copiedCmd === 'start' ? palette.success : palette.textMuted}
                            />
                            <Text
                              style={[
                                styles.copyMiniText,
                                { color: copiedCmd === 'start' ? palette.success : palette.textMuted },
                              ]}
                            >
                              {copiedCmd === 'start' ? '已复制' : '复制'}
                            </Text>
                          </TouchableOpacity>
                        </View>
                        <Text style={[styles.setupStepHint, { color: palette.textMuted }]}>
                          仅在局域网内使用可直接运行 kitty-bridge
                        </Text>
                      </View>

                      <Text style={[styles.setupStepTitle, { color: palette.text }]}>
                        3. 点击上方扫码按钮扫描终端二维码，或手动填入地址与 Token
                      </Text>
                    </View>
                  )}
                </View>

                {!editingId && !manualInputOpen ? (
                  <>
                    {statusMsg && (
                      <View
                        style={[
                          styles.statusBox,
                          statusMsg.ok
                            ? { backgroundColor: `${palette.success}22`, borderColor: palette.success }
                            : { backgroundColor: `${palette.danger}22`, borderColor: palette.danger },
                        ]}
                      >
                        <Text
                          style={
                            statusMsg.ok
                              ? { color: palette.success, fontSize: 13 }
                              : { color: palette.danger, fontSize: 13 }
                          }
                        >
                          {statusMsg.text}
                        </Text>
                      </View>
                    )}

                    <TouchableOpacity
                      activeOpacity={0.75}
                      onPress={() => {
                        setManualInputOpen(true);
                        setSetupGuideOpen(false);
                      }}
                      style={[
                        styles.manualToggleBtn,
                        { backgroundColor: palette.bg, borderColor: palette.border },
                      ]}
                    >
                      <Ionicons name="create-outline" size={17} color={palette.text} />
                      <Text style={[styles.manualToggleText, { color: palette.text }]}>
                        手动输入连接信息
                      </Text>
                    </TouchableOpacity>
                  </>
                ) : (
                  <>
                    <View style={styles.field}>
                      <Text style={[styles.label, { color: palette.text }]}>名称</Text>
                      <TextInput
                        value={name}
                        onChangeText={setName}
                        placeholder="例如：Work Mac / Home Linux"
                        placeholderTextColor={palette.textMuted}
                        autoCorrect={false}
                        style={[
                          styles.input,
                          { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text },
                        ]}
                      />
                    </View>

                    <View style={styles.field}>
                      <Text style={[styles.label, { color: palette.text }]}>Remote URL (外网隧道地址)</Text>
                      <TextInput
                        value={remoteUrl}
                        onChangeText={setRemoteUrl}
                        placeholder="https://kitty.example.com"
                        placeholderTextColor={palette.textMuted}
                        autoCapitalize="none"
                        autoCorrect={false}
                        keyboardType="url"
                        style={[
                          styles.input,
                          { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text },
                        ]}
                      />
                    </View>

                    <View style={styles.field}>
                      <Text style={[styles.label, { color: palette.text }]}>LAN URL (局域网地址，可选)</Text>
                      <TextInput
                        value={localUrl}
                        onChangeText={setLocalUrl}
                        placeholder="http://192.168.1.10:8787"
                        placeholderTextColor={palette.textMuted}
                        autoCapitalize="none"
                        autoCorrect={false}
                        keyboardType="url"
                        style={[
                          styles.input,
                          { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text },
                        ]}
                      />
                      <Text style={[styles.hint, { color: palette.textMuted }]}>
                        两者至少填写一项；同时配置时在局域网内自动直连，切换 4G/5G 时自动回落外网隧道
                      </Text>
                    </View>

                    <View style={styles.field}>
                      <Text style={[styles.label, { color: palette.text }]}>Auth Token</Text>
                      <TextInput
                        value={token}
                        onChangeText={setToken}
                        placeholder="粘贴 kitty-bridge 启动时输出的 token"
                        placeholderTextColor={palette.textMuted}
                        autoCapitalize="none"
                        autoCorrect={false}
                        secureTextEntry
                        style={[
                          styles.input,
                          { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text },
                        ]}
                      />
                    </View>

                    {statusMsg && (
                      <View
                        style={[
                          styles.statusBox,
                          statusMsg.ok
                            ? { backgroundColor: `${palette.success}22`, borderColor: palette.success }
                            : { backgroundColor: `${palette.danger}22`, borderColor: palette.danger },
                        ]}
                      >
                        <Text
                          style={
                            statusMsg.ok
                              ? { color: palette.success, fontSize: 13 }
                              : { color: palette.danger, fontSize: 13 }
                          }
                        >
                          {statusMsg.text}
                        </Text>
                      </View>
                    )}

                    <TouchableOpacity
                      onPress={handleTestAndSave}
                      disabled={testing}
                      style={[
                        styles.saveBtn,
                        { backgroundColor: palette.accent },
                        testing && { opacity: 0.6 },
                      ]}
                    >
                      {testing ? (
                        <ActivityIndicator color={palette.accentText} />
                      ) : (
                        <Text style={[styles.saveBtnText, { color: palette.accentText }]}>
                          {editingId ? '测试并更新' : '测试并添加'}
                        </Text>
                      )}
                    </TouchableOpacity>
                  </>
                )}
              </ScrollView>
            </View>
          </KeyboardAvoidingView>
        </View>
      </Modal>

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

      <ConfirmDialog
        visible={deleteTarget !== null}
        title="删除服务器"
        message={deleteTarget ? `确定要删除「${deleteTarget.name}」吗？` : ''}
        confirmText="删除"
        icon="trash-outline"
        destructive
        busy={deletingProfile}
        onCancel={() => {
          if (!deletingProfile) setDeleteTarget(null);
        }}
        onConfirm={() => {
          void handleConfirmDeleteProfile();
        }}
      />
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
    borderColor: '#059669',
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
    color: '#34d399',
    fontSize: 10,
    fontWeight: '700',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
    backgroundColor: '#05966922',
    overflow: 'hidden',
  },
  profileUrl: {
    color: '#8b949e',
    fontSize: 12,
  },
  profileLocalUrl: {
    color: '#34d399',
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
  swatchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingTop: 2,
  },
  swatchDots: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  swatchDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 1,
  },
  swatchHint: {
    fontSize: 11,
    flex: 1,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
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
    backgroundColor: '#05966922',
    borderColor: '#34d399',
  },
  statusErr: {
    backgroundColor: '#f8514922',
    borderColor: '#f85149',
  },
  statusTextOk: {
    color: '#6ee7b7',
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
    backgroundColor: '#059669',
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
  setupGuideCard: {
    borderRadius: 10,
    borderWidth: 1,
    overflow: 'hidden',
  },
  setupGuideHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  setupGuideHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  setupGuideTitle: {
    fontSize: 13,
    fontWeight: '600',
  },
  setupGuideBody: {
    paddingHorizontal: 12,
    paddingBottom: 12,
    gap: 10,
  },
  setupStep: {
    gap: 5,
  },
  setupStepTitle: {
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 17,
  },
  setupStepHint: {
    fontSize: 11,
    lineHeight: 15,
  },
  codeBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
  },
  codeText: {
    flex: 1,
    fontSize: 11,
    lineHeight: 16,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  copyMiniBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
  },
  copyMiniText: {
    fontSize: 11,
    fontWeight: '600',
  },
  manualToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
  },
  manualToggleText: {
    fontSize: 14,
    fontWeight: '600',
  },
  themeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  themeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
  },
  themeDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 1,
  },
  themeChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  prefLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  prefLabelHint: {
    fontSize: 11,
  },
  fontSizeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  fontStepBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fontStepText: {
    fontSize: 13,
    fontWeight: '700',
  },
  fontPresetBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fontPresetText: {
    fontSize: 13,
    fontWeight: '600',
  },
  btnDisabled: {
    opacity: 0.4,
  },
});
