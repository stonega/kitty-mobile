import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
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
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  checkHealth,
  fetchMetrics,
  fetchSessions,
  resolveBestEndpoint,
  resolveForPairing,
  type ResolvedEndpoint,
} from '../lib/api';
import { getBackendLabel } from '../lib/backendCapabilities';
import { DeviceUnreachableError, refreshScannedLan } from '../lib/deviceRoutes';
import {
  applyPairingQr,
  isTailnet,
  normalizeServerConfig,
  requiresTailscale,
  serverDraft,
} from '../lib/serverProfiles';
import {
  APP_THEME_PRESETS,
  MONO_FONT,
  useAppTheme,
} from '../lib/appTheme';
import { AppSheet, SheetFooter } from '../components/AppSheet';
import type { Credit } from '../components/OpenSourceCredits';
import { TailscaleGuide } from '../components/TailscaleGuide';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { confirmDialog, dismissActiveFeedback, showToast } from '../lib/feedback';
import { VoiceInputIcon } from '../components/VoiceInputIcon';
import { useI18n } from '../lib/i18n';
import { dictation } from '../lib/speechModels';
import { ConnectionRows, ServerCard } from '../components/ServerCard';

let cachedOpenSourceCredits: typeof import('../components/OpenSourceCredits').OpenSourceCredits | null = null;
function getOpenSourceCredits() {
  if (!cachedOpenSourceCredits) {
    cachedOpenSourceCredits = (
      require('../components/OpenSourceCredits') as typeof import('../components/OpenSourceCredits')
    ).OpenSourceCredits;
  }
  return cachedOpenSourceCredits;
}

let cachedExpoCamera: typeof import('expo-camera') | null = null;
function getExpoCamera() {
  if (!cachedExpoCamera) {
    cachedExpoCamera = require('expo-camera') as typeof import('expo-camera');
  }
  return cachedExpoCamera;
}

let cachedPrivacyPolicy: string | null = null;
function getPrivacyPolicy(): string {
  if (cachedPrivacyPolicy === null) {
    cachedPrivacyPolicy = (
      require('../lib/preview/generated/privacyPolicy') as typeof import('../lib/preview/generated/privacyPolicy')
    ).privacyPolicy;
  }
  return cachedPrivacyPolicy;
}

let cachedCaptureImages: typeof import('../lib/captureImages') | null = null;
function getCaptureImages() {
  if (!cachedCaptureImages) {
    cachedCaptureImages = require('../lib/captureImages') as typeof import('../lib/captureImages');
  }
  return cachedCaptureImages;
}
import { ButtonLoader } from '../components/ButtonLoader';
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
  onSaveProfiles: (profiles: ServerProfile[], activeId: string | null, tested?: ResolvedEndpoint | null) => Promise<void>;
  onEditingChange: (editing: boolean) => void;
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
  shortcutCount: number;
  onOpenShortcuts: () => void;
  kittyColors: TerminalThemeColors | null;
  onBack: () => void;
}

const PROJECT_URL = 'https://github.com/stonega/kitty-mobile';
const APP_STORE_REVIEW_URL = 'itms-apps://apps.apple.com/app/id6847439976?action=write-review';
const APP_STORE_REVIEW_FALLBACK_URL = 'https://apps.apple.com/app/id6847439976?action=write-review';
const DESKTOP_INSTALL_CMD =
  'curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --setup';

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
  onEditingChange,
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
  shortcutCount,
  onOpenShortcuts,
  kittyColors,
  onBack,
}: SettingsScreenProps) {
  const palette = useAppTheme();
  const { t } = useI18n();
  const initialActive =
    profiles.find((p) => p.id === activeProfileId) ?? profiles[0] ?? null;
  const [draft, setDraft] = useState(() => serverDraft(initialActive));
  const { id: editingId, name, remoteUrl, localUrls, token } = draft;
  const needsTailscale = requiresTailscale(draft);
  const hasTailscale = draft.remoteUrls?.some(isTailnet);
  const localFields = localUrls.length ? localUrls : [''];
  const [testing, setTesting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string; retryTailnet?: boolean; synced?: boolean } | null>(null);
  const [editorOpen, setEditorOpen] = useState(profiles.length === 0);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [credits, setCredits] = useState<'list' | Credit | null>(null);
  const [setupGuideOpen, setSetupGuideOpen] = useState(profiles.length === 0);
  const [manualInputOpen, setManualInputOpen] = useState(profiles.length > 0);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [cameraPermissionOpen, setCameraPermissionOpen] = useState(false);
  const scanRef = useRef<{ received: boolean } | null>(null);
  const [autoCapture, setAutoCapture] = useState(false);

  useEffect(() => {
    if (!editorOpen) return;
    onEditingChange(true);
    return () => {
      scanRef.current = null;
      setCameraPermissionOpen(false);
      onEditingChange(false);
    };
  }, [editorOpen, onEditingChange]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    void loadCaptureSince().then(async since => {
      if (since) setAutoCapture(await getCaptureImages().hasPhotoAccess().catch(() => false));
    });
  }, []);

  const toggleAutoCapture = async (enabled: boolean) => {
    if (enabled && !(await getCaptureImages().hasPhotoAccess(true).catch(() => false))) {
      const openSettings = await confirmDialog({
        title: t('settings.autoCapture'),
        message: t('settings.capturePermission'),
        cancelLabel: t('common.cancel'),
        confirmLabel: t('sessions.openSettings'),
      });
      if (openSettings) void Linking.openSettings().catch(() => {});
      return;
    }
    setAutoCapture(enabled);
    await saveCaptureSince(enabled ? Date.now() : 0);
  };

  const goBack = useCallback(() => {
    if (credits) setCredits(credits === 'list' ? null : 'list');
    else onBack();
  }, [credits, onBack]);

  function openGitHub() {
    void Linking.openURL(PROJECT_URL).catch(() =>
      showToast({
        tone: 'danger',
        code: 'ERR',
        title: t('common.linkError'),
        detail: PROJECT_URL,
      })
    );
  }

  function openAppStoreReview() {
    void Linking.openURL(APP_STORE_REVIEW_URL).catch(() =>
      Linking.openURL(APP_STORE_REVIEW_FALLBACK_URL).catch(() =>
        showToast({
          tone: 'danger',
          code: 'ERR',
          title: t('common.linkError'),
          detail: APP_STORE_REVIEW_FALLBACK_URL,
        })
      )
    );
  }

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (dismissActiveFeedback()) {
        return true;
      }
      if (privacyOpen) {
        setPrivacyOpen(false);
        return true;
      }
      if (cameraPermissionOpen) {
        setCameraPermissionOpen(false);
        return true;
      }
      if (scannerOpen) {
        setScannerOpen(false);
        return true;
      }
      if (editorOpen) {
        setEditorOpen(false);
        return true;
      }
      goBack();
      return true;
    });
    return () => sub.remove();
  }, [privacyOpen, cameraPermissionOpen, scannerOpen, editorOpen, goBack]);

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
        const error = err instanceof Error ? err.message : t('settings.metricsFailed');
        if (!cancelled) setDiagnostics({ ...request, error });
      });
    return () => { cancelled = true; };
  }, [initialActive, metricsRevision, t]);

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

  const handleCopyCommand = async (text: string) => {
    await Clipboard.setStringAsync(text);
    Haptics.selectionAsync().catch(() => {});
    setCopiedCmd(text);
    setTimeout(() => {
      setCopiedCmd((curr) => (curr === text ? null : curr));
    }, 1800);
  };

  const handleSelectProfile = async (profile: ServerProfile) => {
    await onSaveProfiles(profiles, profile.id);
    setStatusMsg({ ok: true, text: t('settings.switchedProfile', { name: profile.name }) });
  };

  const handleSelectRoute = async (profile: ServerProfile, preferredUrl: string | undefined) => {
    if (Platform.OS !== 'web') {
      Haptics.selectionAsync().catch(() => {});
    }
    const updatedProfile: ServerProfile = {
      id: profile.id,
      name: profile.name,
      ...normalizeServerConfig({ ...profile, preferredUrl }),
    };
    const nextProfiles = profiles.map(p => (p.id === profile.id ? updatedProfile : p));
    await onSaveProfiles(nextProfiles, profile.id);
    if (editingId === profile.id) {
      setDraft(serverDraft(updatedProfile));
    }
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
      setStatusMsg({ ok: true, text: t('settings.deletedProfile', { name: profile.name }) });
    } finally {
      setDeletingProfile(false);
      setDeleteTarget(null);
    }
  };

  const handleOpenScanner = async () => {
    const scan = { received: false };
    scanRef.current = scan;
    const { Camera } = getExpoCamera();
    const existing = await Camera.getCameraPermissionsAsync().catch(() => null);
    if (scanRef.current !== scan) return;
    if (!existing?.granted) {
      const res = await Camera.requestCameraPermissionsAsync().catch(() => null);
      if (scanRef.current !== scan) return;
      if (!res?.granted) {
        if (res?.canAskAgain === false) {
          setCameraPermissionOpen(true);
        } else {
          setStatusMsg({ ok: false, text: t('settings.cameraRequired') });
        }
        return;
      }
    }
    setScannerOpen(true);
  };

  const handleBarcodeScanned = async ({ data }: { data: string }) => {
    const scan = scanRef.current;
    if (!scan || scan.received || !scannerOpen) return;
    scan.received = true;
    setScannerOpen(false);
    let parsed: ReturnType<typeof applyPairingQr>;
    try {
      parsed = applyPairingQr(data, profiles, draft);
    } catch {
      setStatusMsg({ ok: false, text: t('settings.qrInvalid') });
      return;
    }
    const { merged, ...next } = parsed;
    if (!next.name && !next.deviceId) next.name = deriveNameFromUrl(next.remoteUrl || next.localUrls[0]);
    setDraft(next);
    setManualInputOpen(true);
    setSetupGuideOpen(false);
    const saved = profiles.find(p => p.id === next.id);
    const refresh = refreshScannedLan(saved, next);
    if (!refresh) {
      setStatusMsg({
        ok: true,
        text: merged ? t('settings.qrMerged', { name: next.name }) : t('settings.qrFilled'),
      });
      return;
    }
    setTesting(true);
    setStatusMsg(null);
    try {
      const { profile, result } = await refresh;
      if (scanRef.current !== scan) return;
      if (profile !== saved) {
        const updated = profiles.map(p => p.id === profile.id ? profile : p);
        await onSaveProfiles(updated, activeProfileId, profile.id === activeProfileId ? result : undefined);
      }
      if (scanRef.current !== scan) return;
      setDraft({ ...serverDraft(profile), name: next.name, preferredUrl: next.preferredUrl });
      setStatusMsg({
        ok: true,
        synced: profile.name === next.name && profile.preferredUrl === next.preferredUrl,
        text: t('settings.routesSynced', { name: profile.name, address: profile.localUrl ?? '' }).trim(),
      });
    } catch (error) {
      if (scanRef.current === scan) {
        setStatusMsg({ ok: false, text: t(error instanceof DeviceUnreachableError
          ? 'settings.bridgeUnreachable' : 'settings.deviceOffline') });
      }
    } finally {
      setTesting(false);
    }
  };

  const handleTestAndSave = async () => {
    let candidate: ServerConfig | null = null;
    setTesting(true);
    setStatusMsg(null);
    try {
      if (draft.deviceId && !draft.token.trim()) {
        setStatusMsg({ ok: false, text: t('settings.tokenRequired') });
        return;
      }
      candidate = normalizeServerConfig(draft);
      if (!candidate.url) {
        setStatusMsg({ ok: false, text: t('settings.urlRequired') });
        return;
      }
      const resolved = await resolveForPairing(candidate, !editingId).catch(err => {
        if (err instanceof DeviceUnreachableError) throw err;
        if (candidate?.deviceId) throw new Error(t('settings.deviceOffline'));
        throw err;
      });
      if (resolved && resolved.latencyMs === undefined) await checkHealth(resolved.url);
      const sessions = resolved ? await fetchSessions({ url: resolved.url, token: candidate.token }) : null;
      const profile: ServerProfile = {
        id: editingId ?? generateProfileId(),
        name: name.trim() || resolved?.verified?.name || deriveNameFromUrl(candidate.url),
        ...(resolved?.verified?.config ?? candidate),
      };
      const nextProfiles = editingId
        ? profiles.map((p) => p.id === editingId ? profile : p)
        : [...profiles, profile];

      await onSaveProfiles(nextProfiles, profile.id, resolved);
      setDraft(serverDraft(profile));
      setStatusMsg({
        ok: true,
        text: resolved && sessions ? t('settings.connectSuccess', {
          route: resolved.route.toUpperCase(),
          count: sessions.instances.length,
        }) : t('settings.tailnetSaved'),
      });
      setTimeout(() => {
        setEditorOpen(false);
        if (profiles.length === 0) {
          onBack();
        }
      }, resolved ? 600 : 2200);
    } catch (err) {
      if (err instanceof DeviceUnreachableError) {
        const retryTailnet = requiresTailscale(candidate ?? draft);
        setStatusMsg({
          ok: false,
          retryTailnet,
          text: t(retryTailnet ? 'settings.tailnetOffline' : 'settings.bridgeUnreachable'),
        });
        return;
      }
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : t('sessions.errConnect'),
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: palette.bg }]}>
      <View style={[styles.header, { backgroundColor: palette.surface, borderBottomColor: palette.border }]}>
        <TouchableOpacity onPress={goBack} style={styles.backBtn} hitSlop={6}
          accessibilityRole="button" accessibilityLabel={t('common.back')}>
          <Ionicons name="chevron-back" size={22} color={palette.text} />
        </TouchableOpacity>
        <Text accessibilityRole="header" style={[styles.headerTitle, { color: palette.text }]}>
          {!credits ? t('settings.title') : credits === 'list' ? t('settings.credits') : credits.name}
        </Text>
        {credits === 'list' ? (
          <TouchableOpacity onPress={openGitHub} style={styles.backBtn} hitSlop={6}
            accessibilityRole="link" accessibilityLabel={t('settings.github')}>
            <Ionicons name="logo-github" size={22} color={palette.accent} />
          </TouchableOpacity>
        ) : <View style={{ width: 34 }} />}
      </View>

      <ScrollView style={credits && styles.hidden} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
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
              {profiles.map(profile => (
                <ServerCard
                  key={profile.id}
                  profile={profile}
                  selected={profile.id === initialActive?.id}
                  currentUrl={connection?.url}
                  onSelect={() => handleSelectProfile(profile)}
                  onSelectRoute={(preferredUrl) => handleSelectRoute(profile, preferredUrl)}
                  onEdit={() => startEditProfile(profile)}
                  onDelete={() => handleDeleteProfile(profile)}
                />
              ))}
            </View>
          </View>
        )}

        <DevSettings />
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
            {terminalTheme === 'kitty-sync' && (
              <Text style={[styles.themeHint, { color: palette.textMuted }]}>
                {t('settings.kittySyncFallbackHint')}
              </Text>
            )}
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
                {icon === 'mic-outline' ? (
                  <VoiceInputIcon size={18} color={value ? color : palette.textMuted} />
                ) : (
                  <Ionicons name={icon} size={17} color={value ? color : palette.textMuted} />
                )}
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

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => {
              if (Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              onOpenShortcuts();
            }}
            style={[
              styles.manageRowBtn,
              { backgroundColor: palette.bg, borderColor: palette.border },
            ]}
            accessibilityLabel={t('shortcuts.manageTitle')}
          >
            <Ionicons name="keypad-outline" size={17} color={palette.accent} />
            <Text style={[styles.manageRowLabel, { color: palette.text }]}>
              {t('shortcuts.manageTitle')}
            </Text>
            <Text style={[styles.manageRowCount, { color: palette.textMuted }]}>
              {shortcutCount}
            </Text>
            <Ionicons name="chevron-forward" size={16} color={palette.textMuted} />
          </TouchableOpacity>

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
                  <ButtonLoader />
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
                  <Text style={[styles.diagStatValue, { color: palette.text }]}>
                    {metrics.version ? `v${metrics.version.replace(/^v+/i, '')}` : '—'}
                  </Text>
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
                  <Text style={[styles.diagStatLabel, { color: palette.textMuted }]}>
                    {t('settings.diagSockets')}
                  </Text>
                  <Text style={[styles.diagStatValue, { color: palette.text }]}>{metrics.discovered_sockets}</Text>
                  <SegmentedMeter value={metrics.discovered_sockets} max={8} segments={8} tone="accent" />
                </View>
                {Array.isArray(metrics.backends) && metrics.backends.length > 0 && (
                  <View
                    style={[
                      styles.diagStatWide,
                      { backgroundColor: palette.bg, borderColor: palette.border },
                    ]}
                  >
                    <Text style={[styles.diagStatLabel, { color: palette.textMuted }]}>
                      {t('settings.diagBackends')}
                    </Text>
                    <Text style={[styles.diagStatValue, { color: palette.text }]} numberOfLines={1}>
                      {metrics.backends.map((name) => getBackendLabel(name)).join(' · ')}
                    </Text>
                  </View>
                )}
              </View>
            ) : metricsLoading ? (
              <Text style={[styles.diagLoadingText, { color: palette.textMuted }]}>{t('settings.metricsLoading')}</Text>
            ) : null}
          </View>
        )}
        <TouchableOpacity
          accessibilityRole="button"
          onPress={() => setPrivacyOpen(true)}
          style={[styles.qrBtn, { backgroundColor: palette.surface, borderColor: palette.border }]}
        >
          <Ionicons name="shield-checkmark-outline" size={18} color={palette.accent} />
          <Text style={[styles.qrBtnText, { color: palette.accent }]}>{t('settings.privacyPolicy')}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          onPress={() => setCredits('list')}
          style={[styles.qrBtn, { backgroundColor: palette.surface, borderColor: palette.border }]}
        >
          <Ionicons name="code-slash-outline" size={18} color={palette.accent} />
          <Text style={[styles.qrBtnText, { color: palette.accent }]}>{t('settings.credits')}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="link"
          onPress={openGitHub}
          style={[styles.qrBtn, { backgroundColor: palette.surface, borderColor: palette.border }]}
        >
          <Ionicons name="logo-github" size={18} color={palette.accent} />
          <Text style={[styles.qrBtnText, { color: palette.accent }]}>{t('settings.github')}</Text>
          <Ionicons name="open-outline" size={15} color={palette.accent} />
        </TouchableOpacity>
        {Platform.OS === 'ios' && (
          <TouchableOpacity
            accessibilityRole="link"
            onPress={openAppStoreReview}
            style={[styles.qrBtn, { backgroundColor: palette.surface, borderColor: palette.border }]}
          >
            <Ionicons name="star-outline" size={18} color={palette.accent} />
            <Text style={[styles.qrBtnText, { color: palette.accent }]}>{t('settings.rateApp')}</Text>
            <Ionicons name="open-outline" size={15} color={palette.accent} />
          </TouchableOpacity>
        )}
      </ScrollView>

      {credits && (() => {
        const OpenSourceCredits = getOpenSourceCredits();
        return <OpenSourceCredits selected={credits === 'list' ? null : credits} onSelect={setCredits} />;
      })()}

      {privacyOpen && (
      <AppSheet
        visible
        onClose={() => setPrivacyOpen(false)}
        title={t('settings.privacyPolicy')}
      >
        <ScrollView style={styles.editorScroll} contentContainerStyle={styles.content} nestedScrollEnabled>
          {getPrivacyPolicy().split(/\r?\n\r?\n/).slice(1).map((block, index) => {
            const heading = block.startsWith('## ');
            return (
              <Text
                key={index}
                accessibilityRole={heading ? 'header' : undefined}
                selectable
                style={[heading ? styles.diagTitle : styles.policyText, { color: palette.text }]}
              >
                {heading ? block.slice(3) : block}
              </Text>
            );
          })}
        </ScrollView>
      </AppSheet>
      )}

      <AppSheet
        visible={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={t(editingId ? 'settings.editServer' : 'settings.addServer')}
        action={editingId && profiles.length > 0 ? (
          <TouchableOpacity onPress={startNewProfile} disabled={testing} hitSlop={6}>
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
            disabled={testing}
            style={[
              styles.qrBtn,
              { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
            ]}
          >
            <Ionicons name="qr-code-outline" size={20} color={palette.accent} />
            <Text style={[styles.qrBtnText, { color: palette.accent }]}>{t('settings.scanQr')}</Text>
          </TouchableOpacity>

          {hasTailscale && (
            <TailscaleGuide key={draft.deviceId} offline={!!statusMsg?.retryTailnet} />
          )}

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
                <Text style={[styles.setupStepHint, { color: palette.textMuted }]}>
                  {t('settings.setupOptions')}
                </Text>
                {[
                  {
                    title: t('settings.setupStep1'),
                    command: DESKTOP_INSTALL_CMD,
                    hint: t('settings.setupStep2'),
                  },
                ].map(({ title, command, hint }) => {
                  const copied = copiedCmd === command;
                  const copyColor = copied ? palette.success : palette.textMuted;
                  return (
                    <View key={command} style={styles.setupStep}>
                      <Text style={[styles.setupStepTitle, { color: palette.text }]}>{title}</Text>
                      <View style={[styles.codeBox, { backgroundColor: palette.surface, borderColor: palette.border }]}>
                        <Text selectable style={[styles.codeText, { color: palette.text }]}>
                          {command}
                        </Text>
                        <TouchableOpacity
                          onPress={() => handleCopyCommand(command)}
                          style={[
                            styles.copyMiniBtn,
                            { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                          ]}
                        >
                          <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={13} color={copyColor} />
                          <Text style={[styles.copyMiniText, { color: copyColor }]}>
                            {copied ? t('common.copied') : t('common.copy')}
                          </Text>
                        </TouchableOpacity>
                      </View>
                      {hint && <Text style={[styles.setupStepHint, { color: palette.textMuted }]}>{hint}</Text>}
                    </View>
                  );
                })}
              </View>
            )}
          </View>

          {(editingId || manualInputOpen) && (
            <>
              <View style={styles.field}>
                <Text style={[styles.label, { color: palette.text }]}>{t('settings.nameLabel')}</Text>
                <TextInput
                  value={name}
                  editable={!testing}
                  onChangeText={(name) => {
                    setDraft({ ...draft, name });
                    if (statusMsg?.synced) setStatusMsg(null);
                  }}
                  placeholder={t('settings.namePlaceholder')}
                  placeholderTextColor={palette.textMuted}
                  autoCorrect={false}
                  style={[
                    styles.input,
                    { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text },
                  ]}
                />
              </View>

              {draft.deviceId ? (
                <View style={styles.field}>
                  <Text style={[styles.label, { color: palette.text }]}>
                    {t('settings.deviceRoutes')} · {draft.deviceId.slice(0, 12)}
                  </Text>
                  <ConnectionRows
                    config={draft}
                    selectable
                    onSelectRoute={(preferredUrl) => {
                      setDraft({ ...draft, preferredUrl });
                      setStatusMsg(null);
                    }}
                  />
                  {!needsTailscale && (
                    <Text style={[styles.hint, { color: palette.textMuted }]}>{t('settings.deviceRecovery')}</Text>
                  )}
                </View>
              ) : (
              <>
              <View style={styles.field}>
                <Text style={[styles.label, { color: palette.text }]}>{t('settings.remoteUrlLabel')}</Text>
                <TextInput
                  value={remoteUrl}
                  onChangeText={(remoteUrl) => {
                    setDraft({ ...draft, remoteUrl });
                    if (statusMsg?.synced) setStatusMsg(null);
                  }}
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
                        if (statusMsg?.synced) setStatusMsg(null);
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
                        onPress={() => {
                          setDraft({
                            ...draft,
                            localUrls: localFields.filter((_, i) => i !== index),
                          });
                          if (statusMsg?.synced) setStatusMsg(null);
                        }}
                        style={styles.profileActionBtn}
                      >
                        <Ionicons name="remove-circle-outline" size={20} color={palette.danger} />
                      </TouchableOpacity>
                    )}
                  </View>
                ))}
                <TouchableOpacity
                  accessibilityRole="button"
                  onPress={() => {
                    setDraft({ ...draft, localUrls: [...localFields, ''] });
                    if (statusMsg?.synced) setStatusMsg(null);
                  }}
                  style={[styles.lanRow, { alignSelf: 'flex-start', paddingVertical: 6 }]}
                >
                  <Ionicons name="add-circle-outline" size={18} color={palette.accent} />
                  <Text style={[styles.label, { color: palette.accent }]}>{t('settings.addLanUrl')}</Text>
                </TouchableOpacity>
                <Text style={[styles.hint, { color: palette.textMuted }]}>
                  {t('settings.urlHint')}
                </Text>
              </View>
              </>
              )}

              <View style={styles.field}>
                <Text style={[styles.label, { color: palette.text }]}>Auth Token</Text>
                <TextInput
                  value={token}
                  editable={!testing}
                  onChangeText={(token) => {
                    setDraft({ ...draft, token });
                    if (statusMsg?.synced) setStatusMsg(null);
                  }}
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
              numberOfLines={statusMsg.retryTailnet ? undefined : 2}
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
              onPress={statusMsg?.synced ? () => setEditorOpen(false) : handleTestAndSave}
              disabled={testing}
              style={[
                styles.saveBtn,
                { backgroundColor: palette.accent },
                testing && { opacity: 0.6 },
              ]}
            >
              {testing ? (
                <ButtonLoader color={palette.accentText} />
              ) : (
                <Text style={[styles.saveBtnText, { color: palette.accentText }]}>
                  {t(statusMsg?.synced ? 'common.close' : statusMsg?.retryTailnet ? 'settings.retrySave' : editingId ? 'settings.testUpdate' : 'settings.testAdd')}
                </Text>
              )}
            </TouchableOpacity>
          )}
        </SheetFooter>

        {/* On iOS the native sheet already occupies the screen's presenter.
            Keep the modal inside it so the sheet presents the scanner. */}
        {scannerOpen && (() => {
          const { CameraView } = getExpoCamera();
          return (
          <Modal
            visible
            animationType="slide"
            presentationStyle="overFullScreen"
            onRequestClose={() => setScannerOpen(false)}
          >
            <View style={styles.scannerContainer}>
              <CameraView
                style={StyleSheet.absoluteFill}
                facing="back"
                barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onBarcodeScanned={handleBarcodeScanned}
                onMountError={({ message }) => {
                  setScannerOpen(false);
                  setStatusMsg({ ok: false, text: message });
                }}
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
          );
        })()}

        <ConfirmDialog
          visible={cameraPermissionOpen}
          title={t('settings.scanQr')}
          message={t('settings.cameraRequired')}
          cancelText={t('common.cancel')}
          confirmText={t('sessions.openSettings')}
          onCancel={() => setCameraPermissionOpen(false)}
          onConfirm={() => {
            setCameraPermissionOpen(false);
            void Linking.openSettings().catch(() => {});
          }}
        />
      </AppSheet>

      <ConfirmDialog
        visible={deleteTarget !== null}
        title={t('settings.deleteServerTitle')}
        message={deleteTarget ? t('settings.deleteServerMsg', { name: deleteTarget.name }) : ''}
        confirmText={t('common.delete')}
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
  hidden: { display: 'none' },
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
    gap: 12,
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
  manageRowBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 6,
    borderWidth: 1,
    marginBottom: 14,
  },
  manageRowLabel: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
  },
  manageRowCount: {
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: '600',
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
  policyText: {
    fontSize: 15,
    lineHeight: 22,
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
  themeHint: {
    fontSize: 11,
    lineHeight: 16,
  },
  diagStatWide: {
    flexBasis: '100%',
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 4,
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
