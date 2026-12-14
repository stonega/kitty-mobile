import React, { useEffect, useState } from 'react';
import {
  Alert,
  BackHandler,
  Linking,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { DevSettings } from '../components/DevPreviews';
import { PreviewAccessSettings } from '../components/preview/PreviewAccess';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import {
  checkHealth,
  fetchMetrics,
  fetchSessions,
  resolveBestEndpoint,
} from '../lib/api';
import {
  applyPairingQr,
  getServerUrls,
  normalizeServerConfig,
  serverDraft,
} from '../lib/serverProfiles';
import {
  APP_THEME_PRESETS,
  MONO_FONT,
  useAppTheme,
} from '../lib/appTheme';
import { AppSheet, SheetFooter } from '../components/AppSheet';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useI18n } from '../lib/i18n';
import { hasPhotoAccess } from '../lib/captureImages';
import { dictation } from '../lib/speechModels';
import { StatusLed } from '../components/StatusLed';
import { KittyLoader } from '../components/KittyLoader';
import { SegmentedMeter } from '../components/SegmentedMeter';
import {
  loadCaptureSince,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  saveCaptureSince,
  TERMINAL_FONT_SIZE_PRESETS,
  TERMINAL_THEMES,
  type TerminalThemeId,
} from '../lib/promptStore';
import type {
  AppThemePreset,
  HomeLayoutMode,
  ServerMetrics,
  ServerConfig,
  ServerProfile,
  SessionDisplayMode,
  TerminalThemeColors,
} from '../types/kitty';

interface SettingsScreenProps {
  connection: ServerConfig | null;
  profiles: ServerProfile[];
  activeProfileId: string | null;
  onSaveProfiles: (profiles: ServerProfile[], activeId: string | null) => Promise<void>;
  homeLayout: HomeLayoutMode;
  onChangeHomeLayout: (mode: HomeLayoutMode) => void;
  displayMode: SessionDisplayMode;
  onChangeDisplayMode: (mode: SessionDisplayMode) => void;
  appThemePreset: AppThemePreset;
  onChangeAppThemePreset: (preset: AppThemePreset) => void;
  terminalTheme: TerminalThemeId;
  onChangeTerminalTheme: (theme: TerminalThemeId) => void;
  terminalFontSize: number;
  onChangeTerminalFontSize: (size: number) => void;
  keepAwake: boolean;
  onToggleKeepAwake: (enabled: boolean) => void;
  voiceFirst: boolean;
  onToggleVoiceFirst: (enabled: boolean) => void;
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

export function SettingsScreen({
  connection,
  profiles,
  activeProfileId,
  onSaveProfiles,
  homeLayout,
  onChangeHomeLayout,
  displayMode,
  onChangeDisplayMode,
  appThemePreset,
  onChangeAppThemePreset,
  terminalTheme,
  onChangeTerminalTheme,
  terminalFontSize,
  onChangeTerminalFontSize,
  keepAwake,
  onToggleKeepAwake,
  voiceFirst,
  onToggleVoiceFirst,
  notificationsEnabled,
  onToggleNotifications,
  kittyColors,
  onBack,
}: SettingsScreenProps) {
  const palette = useAppTheme();
  const { t } = useI18n();
  const initialActive =
    profiles.find((p) => p.id === activeProfileId) ?? profiles[0] ?? null;
  const [draft, setDraft] = useState(() => serverDraft(initialActive));
  const { id: editingId, name, remoteUrl, localUrls, token } = draft;
  const localFields = localUrls.length ? localUrls : [''];
  const [testing, setTesting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editorOpen, setEditorOpen] = useState(profiles.length === 0);
  const [setupGuideOpen, setSetupGuideOpen] = useState(profiles.length === 0);
  const [manualInputOpen, setManualInputOpen] = useState(profiles.length > 0);
  const [copiedCmd, setCopiedCmd] = useState<'install' | 'start' | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const [autoCapture, setAutoCapture] = useState(false);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    void loadCaptureSince().then(async since => {
      if (since) setAutoCapture(await hasPhotoAccess().catch(() => false));
    });
  }, []);

  const toggleAutoCapture = async (enabled: boolean) => {
    if (enabled && !(await hasPhotoAccess(true).catch(() => false))) {
      Alert.alert(t('settings.autoCapture'), t('settings.capturePermission'), [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('sessions.openSettings'), onPress: () => void Linking.openSettings().catch(() => {}) },
      ]);
      return;
    }
    setAutoCapture(enabled);
    await saveCaptureSince(enabled ? Date.now() : 0);
  };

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

  const [metricsRevision, setMetricsRevision] = useState(0);
  const [diagnostics, setDiagnostics] = useState<{
    profile: ServerProfile;
    revision: number;
    data?: ServerMetrics;
    error?: string;
  } | null>(null);
  const current = diagnostics?.profile === initialActive ? diagnostics : null;
  const metricsLoading = current?.revision !== metricsRevision;
  const metrics = current?.data;
  const metricsError = !metricsLoading && current?.error;

  useEffect(() => {
    if (!initialActive) return;
    let cancelled = false;
    const request = { profile: initialActive, revision: metricsRevision };
    resolveBestEndpoint(initialActive)
      .then((resolved) => fetchMetrics({ url: resolved.url, token: initialActive.token }))
      .then((data) => {
        if (!cancelled) setDiagnostics({ ...request, data });
      })
      .catch((err) => {
        const error = err instanceof Error ? err.message : '获取诊断信息失败';
        if (!cancelled) setDiagnostics({ ...request, error });
      });
    return () => { cancelled = true; };
  }, [initialActive, metricsRevision]);

  const startNewProfile = () => {
    setDraft(serverDraft(null));
    setStatusMsg(null);
    setSetupGuideOpen(true);
    setManualInputOpen(false);
    setEditorOpen(true);
  };

  const startEditProfile = (profile: ServerProfile) => {
    setDraft(serverDraft(profile));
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
          setDraft(serverDraft(fallback));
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
        setStatusMsg({ ok: false, text: t('settings.cameraRequired') });
        return;
      }
    }
    setScannerOpen(true);
  };

  const handleBarcodeScanned = ({ data }: { data: string }) => {
    setScannerOpen(false);
    try {
      const { merged, ...next } = applyPairingQr(data, profiles, draft);
      if (!next.name) next.name = deriveNameFromUrl(next.remoteUrl || next.localUrls[0]);
      setDraft(next);
      setManualInputOpen(true);
      setSetupGuideOpen(false);
      setStatusMsg({
        ok: true,
        text: merged ? t('settings.qrMerged', { name: next.name }) : t('settings.qrFilled'),
      });
    } catch {
      setStatusMsg({ ok: false, text: t('settings.qrInvalid') });
    }
  };

  const handleTestAndSave = async () => {
    const candidate = normalizeServerConfig(draft);
    if (!candidate.url) {
      setStatusMsg({ ok: false, text: t('settings.urlRequired') });
      return;
    }
    setTesting(true);
    setStatusMsg(null);
    try {
      const resolved = await resolveBestEndpoint(candidate);
      if (resolved.latencyMs === undefined) await checkHealth(resolved.url);
      const sessions = await fetchSessions({ url: resolved.url, token: candidate.token });
      const profile: ServerProfile = {
        id: editingId ?? generateProfileId(),
        name: name.trim() || deriveNameFromUrl(candidate.url),
        ...candidate,
      };
      const nextProfiles = editingId
        ? profiles.map((p) => p.id === editingId ? profile : p)
        : [...profiles, profile];

      await onSaveProfiles(nextProfiles, profile.id);
      setDraft(serverDraft(profile));
      setStatusMsg({
        ok: true,
        text: t('settings.connectSuccess', {
          route: resolved.route.toUpperCase(),
          count: sessions.instances.length,
        }),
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
        <Text style={[styles.headerTitle, { color: palette.text }]}>{t('settings.title')}</Text>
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
            <Text style={[styles.qrBtnText, { color: palette.accent }]}>{t('settings.addConnection')}</Text>
          </TouchableOpacity>
        ) : (
          <View style={styles.profilesSection}>
            <View style={styles.sectionHeaderRow}>
              <Text style={[styles.sectionTitle, { color: palette.textMuted }]}>
                {t('settings.savedServers', { count: profiles.length })}
              </Text>
              <TouchableOpacity
                onPress={startNewProfile}
                style={[
                  styles.addProfileBtn,
                  { backgroundColor: `${palette.accent}22`, borderColor: `${palette.accent}55` },
                ]}
              >
                <Ionicons name="add" size={16} color={palette.accent} />
                <Text style={[styles.addProfileBtnText, { color: palette.accent }]}>{t('common.add')}</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.profilesList}>
              {profiles.map((profile) => {
                const { remoteUrl: remote, localUrls: locals } = getServerUrls(profile);
                const isActive = profile.id === activeProfileId;
                const isEditing = editorOpen && profile.id === editingId;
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
                      <StatusLed
                        tone={isActive ? 'success' : 'idle'}
                        size={8}
                      />
                      <View style={styles.profileInfo}>
                        <View style={styles.profileNameRow}>
                          <Text style={[styles.profileName, { color: palette.text }]} numberOfLines={1}>
                            {profile.name}
                          </Text>
                          {isActive && (
                            <View
                              style={[
                                styles.activePillBox,
                                {
                                  backgroundColor: palette.recessed,
                                  borderColor: `${palette.success}66`,
                                },
                              ]}
                            >
                              <Text style={[styles.activePill, { color: palette.success }]}>
                                ACTIVE
                              </Text>
                            </View>
                          )}
                        </View>
                        {remote ? (
                          <Text style={[styles.profileUrl, { color: palette.textMuted }]} numberOfLines={1}>
                            {remote}
                          </Text>
                        ) : null}
                        {locals.map((url) => (
                          <Text key={url} style={[styles.profileLocalUrl, { color: palette.success }]} numberOfLines={1}>
                            LAN · {url}
                          </Text>
                        ))}
                      </View>
                    </TouchableOpacity>

                    <View style={styles.profileActions}>
                      <TouchableOpacity
                        onPress={() => startEditProfile(profile)}
                        style={[
                          styles.profileActionBtn,
                          {
                            backgroundColor: palette.surfaceElevated,
                            borderColor: isEditing ? palette.accent : palette.border,
                          },
                        ]}
                        accessibilityLabel={`Edit ${profile.name}`}
                      >
                        <Ionicons
                          name="create-outline"
                          size={16}
                          color={isEditing ? palette.accent : palette.textMuted}
                        />
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => handleDeleteProfile(profile)}
                        style={[
                          styles.profileActionBtn,
                          {
                            backgroundColor: palette.surfaceElevated,
                            borderColor: palette.border,
                          },
                        ]}
                        accessibilityLabel={`Delete ${profile.name}`}
                      >
                        <Ionicons name="trash-outline" size={16} color={palette.danger} />
                      </TouchableOpacity>
                    </View>
                  </View>
                );
              })}
            </View>
          </View>
        )}

        <DevSettings />
        {connection && Platform.OS !== 'web' && (
          <PreviewAccessSettings key={activeProfileId + connection.url} base={connection.url} token={connection.token} />
        )}
        <View style={[styles.preferences, { borderTopColor: palette.border }]}>
          <View style={styles.appearanceTitle}>
            <Ionicons name="layers-outline" size={16} color={palette.accent} />
            <Text style={[styles.diagTitle, { color: palette.text }]}>{t('settings.appearanceTitle')}</Text>
          </View>

          <View style={styles.prefGroup}>
            <Text style={[styles.prefLabel, { color: palette.textMuted }]}>
              {t('settings.rackThemeLabel')}
            </Text>
            <View style={styles.rackThemeGrid}>
              {APP_THEME_PRESETS.map((preset) => {
                const isSelected = appThemePreset === preset.id;
                return (
                  <TouchableOpacity
                    key={preset.id}
                    accessibilityRole="radio"
                    aria-checked={isSelected}
                    accessibilityLabel={t(preset.labelKey)}
                    activeOpacity={0.78}
                    onPress={() => {
                      if (Platform.OS !== 'web') {
                        Haptics.selectionAsync().catch(() => {});
                      }
                      onChangeAppThemePreset(preset.id);
                    }}
                    style={[
                      styles.rackThemeCard,
                      {
                        backgroundColor: preset.palette.surface,
                        borderColor: isSelected ? preset.palette.accent : preset.palette.border,
                      },
                    ]}
                  >
                    <View style={styles.rackThemeTop}>
                      <Text
                        style={[
                          styles.rackThemeCode,
                          { color: isSelected ? preset.palette.accent : preset.palette.textMuted },
                        ]}
                      >
                        {preset.code}
                      </Text>
                      {isSelected ? (
                        <Ionicons name="checkmark-circle" size={16} color={preset.palette.accent} />
                      ) : (
                        <View style={[styles.rackIndicator, { backgroundColor: preset.palette.ledOff }]} />
                      )}
                    </View>
                    <Text style={[styles.rackThemeName, { color: preset.palette.text }]}>
                      {t(preset.labelKey)}
                    </Text>
                    <Text
                      style={[styles.rackThemeDesc, { color: preset.palette.textMuted }]}
                    >
                      {t(preset.descKey)}
                    </Text>
                    <View style={styles.rackSwatchStrip}>
                      {[
                        preset.palette.bg,
                        preset.palette.surfaceElevated,
                        preset.palette.accent,
                        preset.palette.success,
                        preset.palette.warning,
                        preset.palette.danger,
                      ].map((hex, i) => (
                        <View
                          key={`${preset.id}-${i}`}
                          style={[
                            styles.rackSwatchBar,
                            { backgroundColor: hex, borderColor: preset.palette.border },
                          ]}
                        />
                      ))}
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          <View style={styles.prefGroup}>
            <Text style={[styles.prefLabel, { color: palette.textMuted }]}>{t('settings.terminalThemeLabel')}</Text>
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
                      { backgroundColor: palette.surface, borderColor: palette.border },
                      active && {
                        backgroundColor: `${palette.accent}22`,
                        borderColor: palette.accent,
                      },
                    ]}
                    accessibilityLabel={`Select terminal theme ${item.label}`}
                    accessibilityRole="radio"
                    aria-checked={active}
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
                {t('settings.fontSizeLabel', { size: terminalFontSize })}
              </Text>
              <Text style={[styles.prefLabelHint, { color: palette.textMuted }]}>
                {t('settings.pinchHint')}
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

          <View style={[styles.toggleGroup, { borderColor: palette.border }]}>
            {([
              { label: t('settings.keepAwakeLabel'), icon: 'bulb-outline', value: keepAwake, onChange: onToggleKeepAwake, color: palette.warning },
              ...(dictation ? [{
                label: t('settings.voiceFirst'), icon: 'mic-outline' as const, value: voiceFirst,
                onChange: onToggleVoiceFirst, color: palette.accent,
              }] : []),
              ...(Platform.OS !== 'web' ? [{
                label: t('settings.autoCapture'), icon: 'images-outline' as const, value: autoCapture,
                onChange: toggleAutoCapture, color: palette.accent,
              }] : []),
              { label: t('settings.notificationsLabel'), icon: 'notifications-outline', value: notificationsEnabled, onChange: onToggleNotifications, color: palette.accent },
            ] as const).map(({ label, icon, value, onChange, color }) => (
              <View key={icon} style={styles.toggleRow}>
                <Ionicons name={icon} size={17} color={value ? color : palette.textMuted} />
                <Text style={[styles.toggleLabel, { color: palette.text }]}>{label}</Text>
                <Switch
                  accessibilityLabel={label}
                  value={value}
                  onValueChange={(enabled) => {
                    if (Platform.OS !== 'web') Haptics.selectionAsync().catch(() => {});
                    onChange(enabled);
                  }}
                  trackColor={{ false: palette.border, true: color }}
                  ios_backgroundColor={palette.border}
                />
              </View>
            ))}
          </View>

          <View style={styles.prefGroup}>
            <Text style={[styles.prefLabel, { color: palette.textMuted }]}>{t('settings.homeLayoutLabel')}</Text>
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
                  {t('settings.layoutTabs')}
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
                  {t('settings.layoutClassic')}
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.prefGroup}>
            <Text style={[styles.prefLabel, { color: palette.textMuted }]}>{t('settings.displayModeLabel')}</Text>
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
                  {t('settings.displayList')}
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
                  {t('settings.displayGrid')}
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
                onPress={() => setMetricsRevision((value) => value + 1)}
                disabled={metricsLoading}
                style={[
                  styles.diagRefreshBtn,
                  { backgroundColor: `${palette.accent}22`, borderColor: `${palette.accent}55` },
                ]}
                accessibilityLabel="Refresh server diagnostics"
              >
                {metricsLoading ? (
                  <KittyLoader size="xs" />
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
                    {
                      backgroundColor: palette.recessed,
                      borderColor: palette.border,
                      borderTopColor: palette.bezelDark,
                    },
                  ]}
                >
                  <Text style={[styles.diagStatLabel, { color: palette.textMuted }]}>ACTIVE WS</Text>
                  <Text style={[styles.diagStatValue, { color: palette.text }]}>{metrics.active_ws_clients}</Text>
                  <SegmentedMeter value={metrics.active_ws_clients} max={8} segments={8} tone="success" />
                </View>
                <View
                  style={[
                    styles.diagStat,
                    {
                      backgroundColor: palette.recessed,
                      borderColor: palette.border,
                      borderTopColor: palette.bezelDark,
                    },
                  ]}
                >
                  <Text style={[styles.diagStatLabel, { color: palette.textMuted }]}>KITTY SOCKETS</Text>
                  <Text style={[styles.diagStatValue, { color: palette.text }]}>{metrics.discovered_sockets}</Text>
                  <SegmentedMeter value={metrics.discovered_sockets} max={8} segments={8} tone="accent" />
                </View>
              </View>
            ) : metricsLoading ? (
              <Text style={[styles.diagLoadingText, { color: palette.textMuted }]}>正在加载服务器指标...</Text>
            ) : null}
          </View>
        )}
      </ScrollView>

      <AppSheet
        visible={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={t(editingId ? 'settings.editServer' : 'settings.addServer')}
        icon="server-outline"
        action={editingId && profiles.length > 0 ? (
          <TouchableOpacity onPress={startNewProfile} hitSlop={6}>
            <Text style={[styles.resetFormText, { color: palette.accent }]}>{t('settings.switchToAdd')}</Text>
          </TouchableOpacity>
        ) : null}
      >
        <ScrollView
          style={styles.editorScroll}
          nestedScrollEnabled
          keyboardDismissMode="on-drag"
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
            <Text style={[styles.qrBtnText, { color: palette.accent }]}>{t('settings.scanQr')}</Text>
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
                  {t('settings.setupGuide')}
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
                    {t('settings.setupStep1')}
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
                        {copiedCmd === 'install' ? t('common.copied') : t('common.copy')}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  <Text style={[styles.setupStepHint, { color: palette.textMuted }]}>
                    {t('settings.setupStep1Hint')}
                  </Text>
                </View>

                <View style={styles.setupStep}>
                  <Text style={[styles.setupStepTitle, { color: palette.text }]}>
                    {t('settings.setupStep2')}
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
                        {copiedCmd === 'start' ? t('common.copied') : t('common.copy')}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  <Text style={[styles.setupStepHint, { color: palette.textMuted }]}>
                    {t('settings.setupStep2Hint')}
                  </Text>
                </View>

                <Text style={[styles.setupStepTitle, { color: palette.text }]}>
                  {t('settings.setupStep3')}
                </Text>
              </View>
            )}
          </View>

          {(editingId || manualInputOpen) && (
            <>
              <View style={styles.field}>
                <Text style={[styles.label, { color: palette.text }]}>{t('settings.nameLabel')}</Text>
                <TextInput
                  value={name}
                  onChangeText={(name) => setDraft({ ...draft, name })}
                  placeholder={t('settings.namePlaceholder')}
                  placeholderTextColor={palette.textMuted}
                  autoCorrect={false}
                  style={[
                    styles.input,
                    { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text },
                  ]}
                />
              </View>

              <View style={styles.field}>
                <Text style={[styles.label, { color: palette.text }]}>{t('settings.remoteUrlLabel')}</Text>
                <TextInput
                  value={remoteUrl}
                  onChangeText={(remoteUrl) => setDraft({ ...draft, remoteUrl })}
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
                <Text style={[styles.label, { color: palette.text }]}>{t('settings.lanUrlLabel')}</Text>
                {localFields.map((url, index) => (
                  <View key={index} style={styles.lanRow}>
                    <TextInput
                      value={url}
                      onChangeText={(value) => {
                        const updated = [...localFields];
                        updated[index] = value;
                        setDraft({ ...draft, localUrls: updated });
                      }}
                      accessibilityLabel={`${t('settings.lanUrlLabel')} ${index + 1}`}
                      placeholder="http://192.168.1.10:8787"
                      placeholderTextColor={palette.textMuted}
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="url"
                      style={[
                        styles.input,
                        { flex: 1, backgroundColor: palette.bg, borderColor: palette.border, color: palette.text },
                      ]}
                    />
                    {localFields.length > 1 && (
                      <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityLabel={t('settings.removeLanUrl', { index: index + 1 })}
                        onPress={() => setDraft({
                          ...draft,
                          localUrls: localFields.filter((_, i) => i !== index),
                        })}
                        style={styles.profileActionBtn}
                      >
                        <Ionicons name="remove-circle-outline" size={20} color={palette.danger} />
                      </TouchableOpacity>
                    )}
                  </View>
                ))}
                <TouchableOpacity
                  accessibilityRole="button"
                  onPress={() => setDraft({ ...draft, localUrls: [...localFields, ''] })}
                  style={[styles.lanRow, { alignSelf: 'flex-start', paddingVertical: 6 }]}
                >
                  <Ionicons name="add-circle-outline" size={18} color={palette.accent} />
                  <Text style={[styles.label, { color: palette.accent }]}>{t('settings.addLanUrl')}</Text>
                </TouchableOpacity>
                <Text style={[styles.hint, { color: palette.textMuted }]}>
                  {t('settings.urlHint')}
                </Text>
              </View>

              <View style={styles.field}>
                <Text style={[styles.label, { color: palette.text }]}>Auth Token</Text>
                <TextInput
                  value={token}
                  onChangeText={(token) => setDraft({ ...draft, token })}
                  placeholder={t('settings.tokenPlaceholder')}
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
            </>
          )}
        </ScrollView>
        <SheetFooter>
          {statusMsg && (
            <Text
              accessibilityLiveRegion="polite"
              style={[styles.editorStatus, { color: statusMsg.ok ? palette.success : palette.danger }]}
              numberOfLines={2}
            >
              {statusMsg.text}
            </Text>
          )}
          {!editingId && !manualInputOpen ? (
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
                {t('settings.manualInput')}
              </Text>
            </TouchableOpacity>
          ) : (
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
                <KittyLoader size="xs" color={palette.accentText} />
              ) : (
                <Text style={[styles.saveBtnText, { color: palette.accentText }]}>
                  {t(editingId ? 'settings.testUpdate' : 'settings.testAdd')}
                </Text>
              )}
            </TouchableOpacity>
          )}
        </SheetFooter>
      </AppSheet>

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
            <Text style={styles.scannerHint}>{t('settings.scannerHint')}</Text>
            <TouchableOpacity
              onPress={() => setScannerOpen(false)}
              style={styles.cancelScanBtn}
            >
              <Text style={styles.cancelScanText}>{t('common.cancel')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <ConfirmDialog
        visible={deleteTarget !== null}
        title={t('settings.deleteServerTitle')}
        message={deleteTarget ? t('settings.deleteServerMsg', { name: deleteTarget.name }) : ''}
        confirmText={t('common.delete')}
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
    flexShrink: 1,
    textAlign: 'center',
    color: '#e6edf3',
    fontSize: 17,
    fontWeight: '700',
  },
  content: {
    padding: 14,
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
    flexShrink: 1,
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
    borderRadius: 4,
    backgroundColor: '#1f6feb22',
    borderWidth: 1,
    borderColor: '#388bfd55',
  },
  addProfileBtnText: {
    color: '#79c0ff',
    fontFamily: MONO_FONT,
    fontSize: 11,
    fontWeight: '700',
  },
  profilesList: {
    gap: 8,
  },
  profileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 12,
    borderRadius: 6,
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
  activePillBox: {
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    borderRadius: 3,
    borderWidth: 1,
  },
  activePill: {
    color: '#34d399',
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.7,
  },
  profileUrl: {
    color: '#8b949e',
    fontFamily: MONO_FONT,
    fontSize: 11,
  },
  profileLocalUrl: {
    color: '#34d399',
    fontFamily: MONO_FONT,
    fontSize: 10,
  },
  profileActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  profileActionBtn: {
    width: 36,
    height: 36,
    borderRadius: 4,
    borderWidth: 1,
    backgroundColor: '#21262d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  preferences: {
    gap: 16,
    paddingTop: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  appearanceTitle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  rackThemeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  rackThemeCard: {
    flexBasis: '48%',
    flexGrow: 1,
    borderRadius: 5,
    borderWidth: 1,
    padding: 10,
    gap: 4,
  },
  rackThemeTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
    minHeight: 16,
  },
  rackIndicator: {
    width: 7,
    height: 7,
    marginHorizontal: 4,
    borderRadius: 4,
  },
  rackThemeCode: {
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.0,
  },
  rackThemeName: {
    fontSize: 14,
    fontWeight: '700',
  },
  rackThemeDesc: {
    fontSize: 12,
    lineHeight: 17,
    flexGrow: 1,
  },
  rackSwatchStrip: {
    flexDirection: 'row',
    gap: 3,
    marginTop: 4,
  },
  rackSwatchBar: {
    flex: 1,
    height: 7,
    borderRadius: 1.5,
    borderWidth: 0.5,
  },
  prefGroup: {
    gap: 7,
  },
  prefLabel: {
    color: '#8b949e',
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: '700',
  },
  segmentedRow: {
    flexDirection: 'row',
    gap: 8,
  },
  toggleGroup: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 4,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    gap: 10,
  },
  toggleLabel: {
    flex: 1,
    fontWeight: '600',
    fontSize: 13,
  },
  segmentedBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    paddingHorizontal: 8,
    borderRadius: 4,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  segmentedBtnActive: {
    backgroundColor: '#1f6feb22',
    borderColor: '#388bfd',
  },
  segmentedText: {
    flexShrink: 1,
    textAlign: 'center',
    color: '#8b949e',
    fontFamily: MONO_FONT,
    fontSize: 11,
    fontWeight: '700',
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
    borderRadius: 6,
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
    borderRadius: 4,
    gap: 4,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#21262d',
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
  editorScroll: {
    flexGrow: 0,
    flexShrink: 1,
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
    flexShrink: 1,
    color: '#79c0ff',
    fontSize: 14,
    fontWeight: '600',
  },
  lanRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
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
  editorStatus: {
    fontSize: 13,
    lineHeight: 18,
  },
  saveBtn: {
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
    flexBasis: '48%',
    flexGrow: 1,
    minHeight: 38,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 4,
    borderWidth: 1,
  },
  themeDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 1,
  },
  themeChipText: {
    flexShrink: 1,
    fontSize: 12,
    fontWeight: '600',
  },
  prefLabelRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    rowGap: 4,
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
    gap: 6,
  },
  fontStepBtn: {
    flex: 1,
    minHeight: 38,
    paddingVertical: 8,
    borderRadius: 4,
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
    minHeight: 38,
    paddingVertical: 8,
    borderRadius: 4,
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
