import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  AppState,
  BackHandler,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { useDevLinks } from '../components/DevPreviews';
import * as Haptics from 'expo-haptics';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  buildWindowWsUrl,
  closeWindow,
  fetchSessions,
  fetchWindowText,
  formatByteSize,
  formatCwd,
  isLanUrl,
  launchWindow,
  resolveBestEndpoint,
  type ResolvedEndpoint,
  sendWindowImage,
  sendWindowText,
} from '../lib/api';
import { sendWindowFile } from '../lib/fileUpload';
import {
  getBackendShortBadge,
  getInstanceCapabilities,
  isNonKittyBackend,
} from '../lib/backendCapabilities';
import {
  getCachedEndpoint,
  invalidateCachedEndpoint,
  rememberVerifiedEndpoint,
} from '../lib/endpointCache';
import { terminalFrameCache } from '../lib/terminalFrameCache';
import {
  flattenSessionWindows,
  resolveSwipeSwitch,
  shouldRefreshSiblings,
} from '../lib/siblingSwitch';
import {
  detectApprovalPrompt,
  type ApprovalPromptMatch,
} from '../lib/approvalPrompt';
import { detectTerminalAgent } from '../lib/agentDetect';
import {
  isScrollbackRequestCurrent,
  resolveScrollbackAnchor,
  resolveScrollbackOutcome,
  SCROLLBACK_EMPTY_PULL_COOLDOWN_MS,
  SCROLLBACK_MAX_LINES,
  SCROLLBACK_WS_TIMEOUT_MS,
  type ScrollbackTrigger,
} from '../lib/scrollbackState';
import { findLaunchedWindow } from '../lib/sessionLaunch';
import { switchWhenLanOpens } from '../lib/terminalLan';
import { MONO_FONT, useAppTheme } from '../lib/appTheme';
import { draftKey, isPendingFile, promptDrafts, type PendingAttachment } from '../lib/promptDrafts';
import { translate, useI18n } from '../lib/i18n';
import { StatusLed } from '../components/StatusLed';
import { RackAlertBanner } from '../components/RackAlertBanner';
import { notifyAgentCompleted, notifyApprovalNeeded } from '../lib/notifications';
import {
  recordCommandHistory,
  type TerminalThemeId,
} from '../lib/promptStore';
import {
  TerminalView,
  type TerminalScrollAnchor,
  type TerminalScrollState,
} from '../components/TerminalView';
import { parseTerminalTarget, validLinks, type LinkRequest, type PreviewTarget } from '../lib/fileLinks';
import type { Context as PreviewContext } from '../lib/preview/client';
import { previewLabels } from '../lib/preview/labels';
import { ButtonLoader } from '../components/ButtonLoader';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { dismissActiveFeedback } from '../lib/feedback';
import { DialogActions } from '../components/DialogActions';
import { KittyLoader } from '../components/KittyLoader';
import { ShortcutBar } from '../components/ShortcutBar';
import type { ShortcutItem } from '../lib/shortcuts';
import { PromptInputBar, type PromptInputBarHandle } from '../components/PromptInputBar';

let cachedFilePreview: typeof import('../components/preview/FilePreview').FilePreview | null = null;
function getFilePreview() {
  if (!cachedFilePreview) {
    cachedFilePreview = (
      require('../components/preview/FilePreview') as typeof import('../components/preview/FilePreview')
    ).FilePreview;
  }
  return cachedFilePreview;
}

let cachedFileBrowser: typeof import('../components/preview/FileBrowser').FileBrowser | null = null;
function getFileBrowser() {
  if (!cachedFileBrowser) {
    cachedFileBrowser = (
      require('../components/preview/FileBrowser') as typeof import('../components/preview/FileBrowser')
    ).FileBrowser;
  }
  return cachedFileBrowser;
}

let cachedTerminalLinksSheet: typeof import('../components/TerminalLinksSheet').TerminalLinksSheet | null = null;
function getTerminalLinksSheet() {
  if (!cachedTerminalLinksSheet) {
    cachedTerminalLinksSheet = (
      require('../components/TerminalLinksSheet') as typeof import('../components/TerminalLinksSheet')
    ).TerminalLinksSheet;
  }
  return cachedTerminalLinksSheet;
}

let cachedPlainTextReader: typeof import('../components/PlainTextReader').PlainTextReader | null = null;
function getPlainTextReader() {
  if (!cachedPlainTextReader) {
    cachedPlainTextReader = (
      require('../components/PlainTextReader') as typeof import('../components/PlainTextReader')
    ).PlainTextReader;
  }
  return cachedPlainTextReader;
}

let cachedPromptTemplatesSheet: typeof import('../components/PromptTemplatesSheet').PromptTemplatesSheet | null = null;
function getPromptTemplatesSheet() {
  if (!cachedPromptTemplatesSheet) {
    cachedPromptTemplatesSheet = (
      require('../components/PromptTemplatesSheet') as typeof import('../components/PromptTemplatesSheet')
    ).PromptTemplatesSheet;
  }
  return cachedPromptTemplatesSheet;
}

let cachedHistorySheet: typeof import('../components/HistorySheet').HistorySheet | null = null;
function getHistorySheet() {
  if (!cachedHistorySheet) {
    cachedHistorySheet = (
      require('../components/HistorySheet') as typeof import('../components/HistorySheet')
    ).HistorySheet;
  }
  return cachedHistorySheet;
}

let cachedSessionSwitcherSheet: typeof import('../components/SessionSwitcherSheet').SessionSwitcherSheet | null = null;
function getSessionSwitcherSheet() {
  if (!cachedSessionSwitcherSheet) {
    cachedSessionSwitcherSheet = (
      require('../components/SessionSwitcherSheet') as typeof import('../components/SessionSwitcherSheet')
    ).SessionSwitcherSheet;
  }
  return cachedSessionSwitcherSheet;
}
import type {
  ForegroundProcess,
  ProgramStatus,
  RouteType,
  ScreenFrameMessage,
  SelectedWindow,
  ServerConfig,
  TerminalGraphics,
  TerminalThemeColors,
} from '../types/kitty';

function useLatest<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => { ref.current = value; }, [value]);
  return ref;
}

interface TerminalScreenProps {
  config: ServerConfig;
  profileId: string;
  onRouteResolved?: (url: string, route: RouteType, latencyMs?: number) => void;
  terminalLan: React.RefObject<((result: ResolvedEndpoint) => void) | null>;
  selected: SelectedWindow;
  sessionWindows?: SelectedWindow[];
  terminalTheme: TerminalThemeId;
  fontSize: number;
  onChangeFontSize: (size: number) => void;
  keepAwake: boolean;
  voiceFirst: boolean;
  notificationsEnabled: boolean;
  shortcuts?: ShortcutItem[];
  onManageShortcuts?: () => void;
  onKittyColorsUpdate?: (colors: TerminalThemeColors) => void;
  initialCommand?: string;
  onConsumeInitialCommand?: () => void;
  onBack: () => void;
  onWindowClosed?: () => void;
  onSelectWindow: (next: SelectedWindow) => void;
}

export function TerminalScreen({
  config,
  profileId,
  terminalLan,
  onRouteResolved,
  selected: activeSelected,
  sessionWindows,
  terminalTheme: theme,
  fontSize,
  onChangeFontSize,
  keepAwake,
  voiceFirst,
  notificationsEnabled,
  shortcuts,
  onManageShortcuts,
  onKittyColorsUpdate,
  initialCommand,
  onConsumeInitialCommand,
  onBack,
  onWindowClosed,
  onSelectWindow,
}: TerminalScreenProps) {
  const palette = useAppTheme();
  const { t, resolvedLanguage } = useI18n();
  const listLinksRef = useRef<(() => void) | null>(null);
  const promptRef = useRef<PromptInputBarHandle>(null);
  const [linkSheet, setLinkSheet] = useState<{
    session: string; cwd: string; request: LinkRequest;
  } | null>(null);
  const [preview, setPreview] = useState<{
    session: string; target: PreviewTarget; ctx: PreviewContext;
  } | null>(null);
  const [fileBrowser, setFileBrowser] = useState<{
    session: string; ctx: PreviewContext;
  } | null>(null);
  const sessionKey = draftKey(profileId, activeSelected.socket, activeSelected.window);
  const { width, height, fontScale } = useWindowDimensions();
  const compactTools = width < 436 * fontScale;
  const isLandscape = width > height;

  const wsRef = useRef<WebSocket | null>(null);
  const wsCanSwitchRef = useRef(false);
  const wsGraphicsEnabledRef = useRef(true);
  const wsHasLiveMetaRef = useRef(false);
  const wsTargetRef = useRef({
    socket: activeSelected.socket,
    id: activeSelected.window.id,
    sessionKey,
  });
  const capabilities = useMemo(
    () => getInstanceCapabilities(activeSelected),
    [activeSelected]
  );
  const capabilitiesRef = useLatest(capabilities);
  const nonKittyBackend = useMemo(
    () => isNonKittyBackend(activeSelected),
    [activeSelected]
  );
  const cancelLanSwitch = useRef<(() => void) | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectedRef = useRef(false);
  const prevStatusRef = useRef<'running' | 'idle'>('idle');
  const connectSeqRef = useRef(0);
  const configRef = useLatest(config);
  const onRouteResolvedRef = useLatest(onRouteResolved);
  const onKittyColorsUpdateRef = useLatest(onKittyColorsUpdate);
  const activeUrlRef = useLatest(config.url);
  const sessionKeyRef = useLatest(sessionKey);
  const initialFrame = terminalFrameCache.get(sessionKey);
  const [connectedKey, setConnectedKey] = useState<string | null>(null);
  const connected = connectedKey === sessionKey;
  const [reconnecting, setReconnecting] = useState(false);
  const [liveAnsi, setLiveAnsi] = useState(initialFrame?.ansi ?? '');
  const [hasScreenFrame, setHasScreenFrame] = useState(Boolean(initialFrame));
  const [graphics, setGraphics] = useState<TerminalGraphics | null>(initialFrame?.graphics ?? null);
  const [cols, setCols] = useState(initialFrame?.cols ?? (activeSelected.window.columns || 120));
  const [rows, setRows] = useState(initialFrame?.rows ?? (activeSelected.window.lines || 40));
  const [title, setTitle] = useState(initialFrame?.title || activeSelected.window.title || activeSelected.tabTitle);
  const [cwd, setCwd] = useState(initialFrame?.cwd || activeSelected.window.cwd || '');
  const cwdRef = useLatest(cwd);
  const mountedRef = useRef(true);
  const [status, setStatus] = useState<'running' | 'idle'>(initialFrame?.status ?? 'idle');
  const [atPrompt, setAtPrompt] = useState<boolean>(
    initialFrame?.atPrompt ?? activeSelected.window.at_prompt ?? false
  );
  const [inAlternateScreen, setInAlternateScreen] = useState<boolean>(
    initialFrame?.inAlternateScreen ?? activeSelected.window.in_alternate_screen ?? false
  );
  const [foregroundProcesses, setForegroundProcesses] = useState<ForegroundProcess[]>(
    initialFrame?.foregroundProcesses ?? activeSelected.window.foreground_processes ?? []
  );
  const [cmdline, setCmdline] = useState<string[]>(
    initialFrame?.cmdline ?? activeSelected.window.cmdline ?? []
  );
  const [programStatus, setProgramStatus] = useState<ProgramStatus[]>(
    initialFrame?.programStatus ?? activeSelected.window.program_status ?? []
  );
  const [terminalReady, setTerminalReady] = useState(false);
  const [kittyColors, setKittyColors] = useState<TerminalThemeColors | null>(initialFrame?.colors ?? null);
  const [zoomToastSize, setZoomToastSize] = useState<number | null>(null);
  const zoomToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const notificationsEnabledRef = useLatest(notificationsEnabled);
  const activeSelectedRef = useLatest(activeSelected);
  const titleRef = useLatest(title);
  const lastNotifiedApprovalRef = useRef<string | null>(null);
  const [scrollControlsOpen, setScrollControlsOpen] = useState(false);
  const [scrollback, setScrollback] = useState<string | null>(null);
  const [scrollbackLoading, setScrollbackLoading] = useState(false);
  const [scrollAnchor, setScrollAnchor] = useState<TerminalScrollAnchor>('live');
  const [scrollEpoch, setScrollEpoch] = useState(0);
  const [pullDeltaY, setPullDeltaY] = useState<number | undefined>(undefined);
  const [hasNewLiveOutput, setHasNewLiveOutput] = useState(false);
  const [scrollbackToast, setScrollbackToast] = useState<string | null>(null);
  const scrollbackMode = scrollback !== null;
  const scrollbackModeRef = useLatest(scrollbackMode);
  const liveAnsiRef = useLatest(liveAnsi);
  const inAlternateScreenRef = useLatest(inAlternateScreen);
  const scrollbackLoadingRef = useRef(false);
  const scrollbackReqIdRef = useRef(0);
  const pendingScrollbackReqRef = useRef<{
    reqId: number;
    sessionKey: string;
    trigger: ScrollbackTrigger;
    deltaY: number;
  } | null>(null);
  const scrollbackTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollbackAbortRef = useRef<AbortController | null>(null);
  const scrollEpochRef = useRef(0);
  const pendingScrollbackEpochRef = useRef<number | null>(null);
  const lastEmptyPullAtRef = useRef(0);
  const scrollbackToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ansi = scrollback ?? liveAnsi;
  const [readerMode, setReaderMode] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [templatesMounted, setTemplatesMounted] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyMounted, setHistoryMounted] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switcherMounted, setSwitcherMounted] = useState(false);

  useEffect(() => {
    if (templatesOpen && !templatesMounted) setTemplatesMounted(true);
  }, [templatesOpen, templatesMounted]);

  useEffect(() => {
    if (historyOpen && !historyMounted) setHistoryMounted(true);
  }, [historyOpen, historyMounted]);

  useEffect(() => {
    if (switcherOpen && !switcherMounted) setSwitcherMounted(true);
  }, [switcherOpen, switcherMounted]);
  const [agentFinishedBanner, setAgentFinishedBanner] = useState(false);
  const [stableApprovalMatch, setStableApprovalMatch] = useState<ApprovalPromptMatch | null>(null);
  const [dismissedApprovalKey, setDismissedApprovalKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [uploadToast, setUploadToast] = useState<{ code: 'IMG' | 'FILE'; message: string } | null>(null);
  const uploadToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [closingWindow, setClosingWindow] = useState(false);
  const [launchingTab, setLaunchingTab] = useState(false);
  const launchingTabRef = useRef(false);
  const ranInitialCommandRef = useRef<string | null>(null);
  const onConsumeInitialCommandRef = useLatest(onConsumeInitialCommand);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const hasLiveOutput = liveAnsi.trim().length > 0;

  useEffect(() => {
    if (!initialCommand || !connected) return;
    const runToken = `${sessionKey}::${initialCommand}`;
    if (ranInitialCommandRef.current === runToken) return;

    let cancelled = false;
    const execute = () => {
      if (cancelled || ranInitialCommandRef.current === runToken) return;
      ranInitialCommandRef.current = runToken;
      onConsumeInitialCommandRef.current?.();
      const target = { ...configRef.current, url: activeUrlRef.current || configRef.current.url };
      const { socket, window } = activeSelectedRef.current;
      void sendWindowText(target, socket, window.id, initialCommand, true)
        .then(() => {
          void recordCommandHistory(initialCommand).catch(() => {});
        })
        .catch((err) => {
          if (mountedRef.current && sessionKeyRef.current === sessionKey) {
            setErrorMsg(err instanceof Error ? err.message : t('sessions.errLaunch'));
          }
        });
    };

    // Wait for the shell to render its initial prompt, with a short fallback for blank screens.
    const delayMs = hasLiveOutput ? 80 : 450;
    const timer = setTimeout(execute, delayMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    initialCommand,
    connected,
    hasLiveOutput,
    sessionKey,
    onConsumeInitialCommandRef,
    configRef,
    activeUrlRef,
    activeSelectedRef,
    sessionKeyRef,
    t,
  ]);

  useEffect(() => {
    return () => {
      if (zoomToastTimerRef.current) {
        clearTimeout(zoomToastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (keepAwake) {
      try {
        Promise.resolve(activateKeepAwakeAsync('kitty-terminal')).catch(() => {});
      } catch {
        // ignore keep-awake errors on unsupported platforms
      }
    } else {
      try {
        Promise.resolve(deactivateKeepAwake('kitty-terminal')).catch(() => {});
      } catch {
        // ignore keep-awake errors on unsupported platforms
      }
    }
    return () => {
      if (keepAwake) {
        try {
          Promise.resolve(deactivateKeepAwake('kitty-terminal')).catch(() => {});
        } catch {
          // ignore keep-awake errors on unsupported platforms
        }
      }
    };
  }, [keepAwake]);

  const clearPendingScrollbackRequest = useCallback(() => {
    scrollbackReqIdRef.current += 1;
    pendingScrollbackReqRef.current = null;
    scrollbackLoadingRef.current = false;
    if (scrollbackTimeoutRef.current) {
      clearTimeout(scrollbackTimeoutRef.current);
      scrollbackTimeoutRef.current = null;
    }
    if (scrollbackAbortRef.current) {
      scrollbackAbortRef.current.abort();
      scrollbackAbortRef.current = null;
    }
  }, []);

  const showScrollbackToast = useCallback((message: string) => {
    if (scrollbackToastTimerRef.current) {
      clearTimeout(scrollbackToastTimerRef.current);
    }
    setScrollbackToast(message);
    scrollbackToastTimerRef.current = setTimeout(() => {
      setScrollbackToast(null);
      scrollbackToastTimerRef.current = null;
    }, 2400);
  }, []);

  const exitScrollback = useCallback(() => {
    clearPendingScrollbackRequest();
    pendingScrollbackEpochRef.current = null;
    setScrollbackLoading(false);
    setScrollback(null);
    setScrollAnchor('live');
    setPullDeltaY(undefined);
    setHasNewLiveOutput(false);
  }, [clearPendingScrollbackRequest]);

  const applyScrollbackSnapshot = useCallback(
    (
      reqId: number,
      reqSessionKey: string,
      trigger: ScrollbackTrigger,
      deltaY: number,
      text: string
    ) => {
      if (
        !mountedRef.current ||
        !isScrollbackRequestCurrent(
          reqId,
          scrollbackReqIdRef.current,
          reqSessionKey,
          sessionKeyRef.current
        )
      ) {
        return;
      }
      clearPendingScrollbackRequest();
      setScrollbackLoading(false);
      setScrollback(text);
      setHasNewLiveOutput(false);
      setPullDeltaY(trigger === 'pull' ? deltaY : undefined);
      setScrollAnchor(resolveScrollbackAnchor(trigger));
      const nextEpoch = scrollEpochRef.current + 1;
      scrollEpochRef.current = nextEpoch;
      pendingScrollbackEpochRef.current = nextEpoch;
      setScrollEpoch(nextEpoch);
    },
    [clearPendingScrollbackRequest, sessionKeyRef]
  );
  const applyScrollbackSnapshotRef = useLatest(applyScrollbackSnapshot);

  useEffect(() => {
    const { window, tabTitle } = activeSelectedRef.current;
    const cached = terminalFrameCache.get(sessionKey);
    setPreview(null);
    setFileBrowser(null);
    setLinkSheet(null);
    setLiveAnsi(cached?.ansi ?? '');
    setHasScreenFrame(Boolean(cached));
    setGraphics(capabilitiesRef.current.graphics ? (cached?.graphics ?? null) : null);
    if (uploadToastTimerRef.current) {
      clearTimeout(uploadToastTimerRef.current);
      uploadToastTimerRef.current = null;
    }
    setUploadToast(null);
    setKittyColors(capabilitiesRef.current.colors ? (cached?.colors ?? null) : null);
    if (!capabilitiesRef.current.scroll) {
      setScrollControlsOpen(false);
    }
    if (!capabilitiesRef.current.window_title) {
      setRenameOpen(false);
    }
    setCols(cached?.cols ?? (window.columns || 120));
    setRows(cached?.rows ?? (window.lines || 40));
    setTitle(cached?.title || window.title || tabTitle);
    setCwd(cached?.cwd || window.cwd || '');
    const nextStatus = cached?.status ?? 'idle';
    setStatus(nextStatus);
    prevStatusRef.current = nextStatus;
    setAtPrompt(cached?.atPrompt ?? window.at_prompt ?? false);
    setInAlternateScreen(cached?.inAlternateScreen ?? window.in_alternate_screen ?? false);
    setForegroundProcesses(cached?.foregroundProcesses ?? window.foreground_processes ?? []);
    setCmdline(cached?.cmdline ?? window.cmdline ?? []);
    setProgramStatus(cached?.programStatus ?? window.program_status ?? []);
    exitScrollback();
    if (scrollbackToastTimerRef.current) {
      clearTimeout(scrollbackToastTimerRef.current);
      scrollbackToastTimerRef.current = null;
    }
    setScrollbackToast(null);
    setAgentFinishedBanner(false);
    setStableApprovalMatch(null);
    setDismissedApprovalKey(null);
    setCloseConfirmOpen(false);
    setErrorMsg(null);
  }, [activeSelectedRef, exitScrollback, sessionKey]);

  useEffect(() => {
    // Relative paths shown in an open menu belong to the original directory.
    setLinkSheet(current => current && current.cwd !== cwd ? null : current);
  }, [cwd]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (dismissActiveFeedback()) {
        return true;
      }
      if (closeConfirmOpen) {
        if (!closingWindow) setCloseConfirmOpen(false);
        return true;
      }
      if (renameOpen) {
        setRenameOpen(false);
        return true;
      }
      if (templatesOpen) {
        setTemplatesOpen(false);
        return true;
      }
      if (historyOpen) {
        setHistoryOpen(false);
        return true;
      }
      if (switcherOpen) {
        setSwitcherOpen(false);
        return true;
      }
      if (linkSheet) {
        setLinkSheet(null);
        return true;
      }
      if (readerMode) {
        setReaderMode(false);
        return true;
      }
      if (scrollbackMode || scrollbackLoading) {
        exitScrollback();
        return true;
      }
      onBack();
      return true;
    });
    return () => sub.remove();
  }, [
    closeConfirmOpen,
    closingWindow,
    renameOpen,
    templatesOpen,
    historyOpen,
    switcherOpen,
    readerMode,
    linkSheet,
    scrollbackMode,
    scrollbackLoading,
    exitScrollback,
    onBack,
  ]);

  const connect = useCallback(
    async function connectWindow(reResolve = false, preferredLan?: ResolvedEndpoint) {
      const cfg = configRef.current;
      if (preferredLan && (!connectedRef.current || isLanUrl(activeUrlRef.current) ||
          !cfg.deviceId || preferredLan.verified?.config.deviceId !== cfg.deviceId ||
          preferredLan.verified.config.token !== cfg.token)) return;
      const seq = ++connectSeqRef.current;
      cancelLanSwitch.current?.();
      cancelLanSwitch.current = null;
      if (reconnectTimer.current) {
        clearTimeout(reconnectTimer.current);
        reconnectTimer.current = null;
      }
      if (!preferredLan) {
        connectedRef.current = false;
        wsCanSwitchRef.current = false;
        wsHasLiveMetaRef.current = false;
        setConnectedKey(null);
        const prev = wsRef.current;
        wsRef.current = null;
        prev?.close();
      }

      if (reResolve && !preferredLan) {
        invalidateCachedEndpoint(cfg);
      }

      let targetUrl = preferredLan?.url ?? cfg.url;
      if (!preferredLan && (reResolve || cfg.deviceId || (cfg.remoteUrl && cfg.localUrls?.length))) {
        const cached = !reResolve ? getCachedEndpoint(cfg) : null;
        if (cached) {
          targetUrl = cached.url;
          activeUrlRef.current = cached.url;
        } else {
          const resolved = await resolveBestEndpoint(cfg).catch(() => null);
          if (seq !== connectSeqRef.current) return;
          if (!resolved) {
            setErrorMsg(translate('terminal.wsError'));
            reconnectTimer.current = setTimeout(() => { void connectWindow(true); }, 1800);
            return;
          }
          targetUrl = resolved.url;
          activeUrlRef.current = resolved.url;
          onRouteResolvedRef.current?.(resolved.url, resolved.route, resolved.latencyMs);
        }
      } else if (!preferredLan) {
        activeUrlRef.current = targetUrl;
      }

      if (seq !== connectSeqRef.current) return;

      const currentSelected = activeSelectedRef.current;
      const currentSessionKey = sessionKeyRef.current;
      wsTargetRef.current = {
        socket: currentSelected.socket,
        id: currentSelected.window.id,
        sessionKey: currentSessionKey,
      };

      const currentCaps = getInstanceCapabilities(currentSelected);
      wsGraphicsEnabledRef.current = currentCaps.graphics;
      const wsUrl = buildWindowWsUrl(
        { ...cfg, url: targetUrl },
        currentSelected.socket,
        currentSelected.window.id,
        { graphics: currentCaps.graphics }
      );
      const ws = new WebSocket(wsUrl);
      const onOpen = () => {
        if (wsRef.current !== ws) return;
        connectedRef.current = true;
        setConnectedKey(wsTargetRef.current.sessionKey);
        setReconnecting(false);
        setErrorMsg(null);
      };
      if (preferredLan) {
        cancelLanSwitch.current = switchWhenLanOpens(wsRef, ws, () => {
          activeUrlRef.current = targetUrl;
          rememberVerifiedEndpoint(cfg, preferredLan);
          onRouteResolvedRef.current?.(targetUrl, 'lan', preferredLan.latencyMs);
          onOpen();
        });
      } else {
        wsRef.current = ws;
        ws.onopen = onOpen;
      }

      ws.onmessage = (event) => {
        if (wsRef.current !== ws) return;
        try {
          const msg: ScreenFrameMessage = JSON.parse(event.data);
          const target = wsTargetRef.current;
          const isStaleWindowFrame =
            typeof msg.socket === 'string' &&
            typeof msg.window_id === 'number' &&
            (msg.socket !== target.socket || msg.window_id !== target.id);
          if (isStaleWindowFrame) return;

          if (msg.type === 'screen') {
            setHasScreenFrame(true);
            if (msg.can_switch) wsCanSwitchRef.current = true;
            if (typeof msg.ansi === 'string') {
              if (scrollbackModeRef.current && msg.ansi !== liveAnsiRef.current) {
                setHasNewLiveOutput(true);
              }
              setLiveAnsi(msg.ansi);
            }
            if (msg.cols) setCols(msg.cols);
            if (msg.rows) setRows(msg.rows);
            if (msg.title) setTitle(msg.title);
            if (msg.cwd) setCwd(msg.cwd);
            if (typeof msg.at_prompt === 'boolean' || Array.isArray(msg.foreground_processes)) {
              wsHasLiveMetaRef.current = true;
            }
            if (typeof msg.at_prompt === 'boolean') setAtPrompt(msg.at_prompt);
            else if (msg.status === 'running' && !wsHasLiveMetaRef.current) setAtPrompt(false);
            if (typeof msg.in_alternate_screen === 'boolean') {
              setInAlternateScreen(msg.in_alternate_screen);
            }
            if (Array.isArray(msg.foreground_processes)) {
              setForegroundProcesses(msg.foreground_processes);
            }
            if (Array.isArray(msg.cmdline)) setCmdline(msg.cmdline);
            if (Array.isArray(msg.program_status)) setProgramStatus(msg.program_status);
            if (msg.colors && capabilitiesRef.current.colors) {
              setKittyColors(msg.colors);
              onKittyColorsUpdateRef.current?.(msg.colors);
            }
            if (msg.status) {
              const prevStatus = prevStatusRef.current;
              if (connectedRef.current && prevStatus === 'running' && msg.status === 'idle') {
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
                setAgentFinishedBanner(true);
                if (notificationsEnabledRef.current && AppState.currentState !== 'active') {
                  const sessionTitle =
                    msg.title || titleRef.current || activeSelectedRef.current.tabTitle;
                  void notifyAgentCompleted(sessionTitle, activeSelectedRef.current, profileId);
                }
              } else if (msg.status === 'running') {
                setAgentFinishedBanner(false);
              }
              prevStatusRef.current = msg.status;
              setStatus(msg.status);
            }
            terminalFrameCache.set(target.sessionKey, {
              ...(typeof msg.ansi === 'string' ? { ansi: msg.ansi } : {}),
              ...(msg.cols ? { cols: msg.cols } : {}),
              ...(msg.rows ? { rows: msg.rows } : {}),
              ...(msg.title ? { title: msg.title } : {}),
              ...(msg.cwd ? { cwd: msg.cwd } : {}),
              ...(msg.status ? { status: msg.status } : {}),
              ...(typeof msg.at_prompt === 'boolean' ? { atPrompt: msg.at_prompt } : {}),
              ...(typeof msg.in_alternate_screen === 'boolean'
                ? { inAlternateScreen: msg.in_alternate_screen }
                : {}),
              ...(Array.isArray(msg.foreground_processes)
                ? { foregroundProcesses: msg.foreground_processes }
                : {}),
              ...(Array.isArray(msg.cmdline) ? { cmdline: msg.cmdline } : {}),
              ...(Array.isArray(msg.program_status) ? { programStatus: msg.program_status } : {}),
              ...(msg.colors && capabilitiesRef.current.colors ? { colors: msg.colors } : {}),
            });
          } else if (msg.type === 'graphics') {
            if (!capabilitiesRef.current.graphics) return;
            const nextImg = msg.image ?? null;
            setGraphics(nextImg);
            terminalFrameCache.set(target.sessionKey, { graphics: nextImg });
          } else if (msg.type === 'scrollback') {
            const history = msg.ansi;
            const pending = pendingScrollbackReqRef.current;
            if (typeof history === 'string' && pending) {
              applyScrollbackSnapshotRef.current(
                pending.reqId,
                pending.sessionKey,
                pending.trigger,
                pending.deltaY,
                history
              );
            }
          } else if (msg.type === 'error' && msg.error) {
            setErrorMsg(msg.error);
          }
        } catch {
          // ignore parse errors
        }
      };

      ws.onerror = () => {
        if (wsRef.current !== ws) return;
        setErrorMsg(translate('terminal.wsError'));
      };

      ws.onclose = () => {
        if (wsRef.current !== ws) return;
        connectedRef.current = false;
        wsCanSwitchRef.current = false;
        wsHasLiveMetaRef.current = false;
        prevStatusRef.current = 'idle';
        wsRef.current = null;
        setConnectedKey(null);
        setGraphics(null);
        setReconnecting(false);
        invalidateCachedEndpoint(configRef.current);
        reconnectTimer.current = setTimeout(() => {
          void connectWindow(true);
        }, 1800);
      };
    },
    [profileId, configRef, activeUrlRef, onRouteResolvedRef, onKittyColorsUpdateRef,
      notificationsEnabledRef, titleRef, activeSelectedRef, sessionKeyRef,
      scrollbackModeRef, liveAnsiRef, applyScrollbackSnapshotRef]
  );

  const handleManualReconnect = useCallback(() => {
    setReconnecting(true);
    setErrorMsg(null);
    void connect(true);
  }, [connect]);

  // A changed address list alone must not interrupt a live socket.
  const manualUrls = config.deviceId ? undefined : config.localUrls;
  const manualLocal = config.deviceId ? undefined : config.localUrl;
  const manualRemote = config.deviceId ? undefined : config.remoteUrl;
  useEffect(() => {
    terminalLan.current = result => { void connect(false, result); };
    void connect(false);
    return () => {
      terminalLan.current = null;
      cancelLanSwitch.current?.();
      cancelLanSwitch.current = null;
      connectSeqRef.current += 1;
      connectedRef.current = false;
      wsCanSwitchRef.current = false;
      wsHasLiveMetaRef.current = false;
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      const ws = wsRef.current;
      wsRef.current = null;
      ws?.close();
    };
  }, [connect, config.deviceId, manualUrls, manualLocal, manualRemote, config.token, terminalLan]);

  // Switch active window in-place over the existing WebSocket when the bridge supports it.
  useEffect(() => {
    if (
      wsTargetRef.current.sessionKey === sessionKey &&
      wsTargetRef.current.socket === activeSelected.socket &&
      wsTargetRef.current.id === activeSelected.window.id
    ) {
      return;
    }
    wsTargetRef.current = {
      socket: activeSelected.socket,
      id: activeSelected.window.id,
      sessionKey,
    };
    const ws = wsRef.current;
    if (
      ws &&
      ws.readyState === WebSocket.OPEN &&
      wsCanSwitchRef.current &&
      wsGraphicsEnabledRef.current === capabilities.graphics &&
      !cancelLanSwitch.current
    ) {
      ws.send(JSON.stringify({
        type: 'switch_window',
        socket: activeSelected.socket,
        id: activeSelected.window.id,
      }));
      setConnectedKey(sessionKey);
      setErrorMsg(null);
      return;
    }
    void connect(false);
  }, [sessionKey, activeSelected.socket, activeSelected.window.id, capabilities.graphics, connect]);

  const requestScrollback = useCallback(
    (trigger: ScrollbackTrigger, deltaY = 0) => {
      if (!capabilitiesRef.current.scrollback) return;
      if (trigger === 'pull') {
        if (scrollbackLoadingRef.current || scrollbackModeRef.current) return;
        if (Date.now() - lastEmptyPullAtRef.current < SCROLLBACK_EMPTY_PULL_COOLDOWN_MS) return;
      }
      clearPendingScrollbackRequest();
      const reqId = scrollbackReqIdRef.current;
      const reqSessionKey = sessionKeyRef.current;
      const { socket, window } = activeSelectedRef.current;
      pendingScrollbackReqRef.current = { reqId, sessionKey: reqSessionKey, trigger, deltaY };
      scrollbackLoadingRef.current = true;
      setScrollbackLoading(true);

      const runHttpFallback = () => {
        if (
          !mountedRef.current ||
          !isScrollbackRequestCurrent(
            reqId,
            scrollbackReqIdRef.current,
            reqSessionKey,
            sessionKeyRef.current
          )
        ) {
          return;
        }
        const controller = new AbortController();
        scrollbackAbortRef.current = controller;
        const target = {
          ...configRef.current,
          url: activeUrlRef.current || configRef.current.url,
        };
        void fetchWindowText(target, socket, window.id, {
          extent: 'all',
          ansi: true,
          cursor: false,
          maxLines: SCROLLBACK_MAX_LINES,
          signal: controller.signal,
        })
          .then((res) => {
            applyScrollbackSnapshot(reqId, reqSessionKey, trigger, deltaY, res.text);
          })
          .catch(() => {
            if (
              !mountedRef.current ||
              !isScrollbackRequestCurrent(
                reqId,
                scrollbackReqIdRef.current,
                reqSessionKey,
                sessionKeyRef.current
              )
            ) {
              return;
            }
            clearPendingScrollbackRequest();
            setScrollbackLoading(false);
            showScrollbackToast(t('terminal.scrollbackLoadFailed'));
          });
      };

      const ws = wsRef.current;
      if (connectedRef.current && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'get_scrollback', max_lines: SCROLLBACK_MAX_LINES }));
        scrollbackTimeoutRef.current = setTimeout(() => {
          scrollbackTimeoutRef.current = null;
          runHttpFallback();
        }, SCROLLBACK_WS_TIMEOUT_MS);
      } else {
        runHttpFallback();
      }
    },
    [
      activeSelectedRef,
      activeUrlRef,
      applyScrollbackSnapshot,
      clearPendingScrollbackRequest,
      configRef,
      scrollbackModeRef,
      sessionKeyRef,
      showScrollbackToast,
      t,
    ]
  );

  const handleRequestScrollback = useCallback(
    ({ deltaY }: { trigger: 'pull'; deltaY: number }) => {
      requestScrollback('pull', deltaY);
    },
    [requestScrollback]
  );

  const handleScrollStateChange = useCallback(
    (state: TerminalScrollState) => {
      if (pendingScrollbackEpochRef.current !== state.epoch) return;
      pendingScrollbackEpochRef.current = null;
      const outcome = resolveScrollbackOutcome({
        baseY: state.baseY,
        inAlternateScreen: inAlternateScreenRef.current,
      });
      if (outcome === 'empty-alternate') {
        lastEmptyPullAtRef.current = Date.now();
        exitScrollback();
        showScrollbackToast(t('terminal.scrollbackAlternateApp'));
      } else if (outcome === 'empty-normal') {
        lastEmptyPullAtRef.current = Date.now();
        exitScrollback();
        showScrollbackToast(t('terminal.scrollbackNoHistory'));
      }
    },
    [exitScrollback, inAlternateScreenRef, showScrollbackToast, t]
  );

  useEffect(() => {
    return () => {
      clearPendingScrollbackRequest();
      if (scrollbackToastTimerRef.current) {
        clearTimeout(scrollbackToastTimerRef.current);
        scrollbackToastTimerRef.current = null;
      }
    };
  }, [clearPendingScrollbackRequest]);

  const sendWS = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (!connected || !ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(payload));
    return true;
  }, [connected]);

  const handleSendText = useCallback(
    (text: string, submit: boolean) => {
      exitScrollback();
      setAgentFinishedBanner(false);
      if (!sendWS({ type: 'send_text', text, submit })) return;
      if (submit && text.trim().length > 0) {
        recordCommandHistory(text).catch(() => {});
      }
    },
    [exitScrollback, sendWS]
  );

  const handleSendRawText = useCallback(
    (text: string) => {
      handleSendText(text, false);
    },
    [handleSendText]
  );

  useEffect(() => {
    return () => {
      if (uploadToastTimerRef.current) {
        clearTimeout(uploadToastTimerRef.current);
      }
    };
  }, []);

  const showUploadToast = useCallback((code: 'IMG' | 'FILE', message: string) => {
    if (uploadToastTimerRef.current) {
      clearTimeout(uploadToastTimerRef.current);
    }
    setUploadToast({ code, message });
    uploadToastTimerRef.current = setTimeout(() => {
      setUploadToast(null);
      uploadToastTimerRef.current = null;
    }, 2400);
  }, []);

  const handleSendPrompt = async (text: string, submit: boolean, attachment: PendingAttachment | null) => {
    if (!connected || sessionKeyRef.current !== sessionKey || wsRef.current?.readyState !== WebSocket.OPEN) {
      throw new Error(t('terminal.disconnected'));
    }
    const target = { ...configRef.current, url: activeUrlRef.current };
    const { socket, window } = activeSelected;
    exitScrollback();
    setAgentFinishedBanner(false);
    if (isPendingFile(attachment)) {
      const res = await sendWindowFile(target, socket, window.id, attachment, {
        caption: text,
        submit,
      });
      if (sessionKeyRef.current === sessionKey && wsRef.current) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        showUploadToast('FILE', t('terminal.fileSent', {
          name: res.name || attachment.name,
          size: formatByteSize(res.bytes),
        }));
      }
    } else if (attachment) {
      const res = await sendWindowImage(target, socket, window.id, {
        dataBase64: attachment.dataBase64, mimeType: attachment.mimeType, caption: text, submit,
      });
      if (sessionKeyRef.current === sessionKey && wsRef.current) {
        const kb = Math.max(1, Math.round(res.bytes / 1024));
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        showUploadToast('IMG', t('terminal.imageSent', { kb }));
      }
    } else {
      await sendWindowText(target, socket, window.id, text, submit);
    }
    if (submit && text.trim()) void recordCommandHistory(text).catch(() => {});
  };

  const handleSendKey = useCallback(
    (key: string) => {
      exitScrollback();
      setAgentFinishedBanner(false);
      sendWS({ type: 'send_key', keys: [key] });
    },
    [exitScrollback, sendWS]
  );

  const toggleScrollback = useCallback(() => {
    if (!scrollbackMode) {
      requestScrollback('button');
    } else {
      exitScrollback();
    }
  }, [scrollbackMode, requestScrollback, exitScrollback]);

  const handleToggleScrollControls = useCallback(() => {
    if (!capabilitiesRef.current.scroll) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setScrollControlsOpen((current) => !current);
  }, [capabilitiesRef]);

  const handleDesktopScroll = useCallback(
    async (amount: 'home' | 'page_up' | 'page_down' | 'end') => {
      if (!capabilitiesRef.current.scroll) return;
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      try {
        const base = (activeUrlRef.current || config.url).trim().replace(/\/+$/, '');
        await fetch(`${base}/api/window/scroll`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            socket: activeSelected.socket,
            id: activeSelected.window.id,
            amount,
          }),
        });
      } catch {
        // ignore transient network errors
      }
    },
    [activeSelected.socket, activeSelected.window.id, config.token, config.url, activeUrlRef]
  );

  const buildPreviewCtx = useCallback((): PreviewContext => ({
    base: (activeUrlRef.current || config.url).replace(/\/+$/, ''),
    token: config.token,
    socket: activeSelected.socket,
    id: activeSelected.window.id,
    pid: activeSelected.window.pid,
    cwd,
  }), [activeUrlRef, config.url, config.token, activeSelected.socket, activeSelected.window.id,
    activeSelected.window.pid, cwd]);

  const switcherConfig = useMemo(
    () => ({ ...config, url: activeUrlRef.current || config.url }),
    [config, connected, activeUrlRef]
  );

  const openTerminalFile = useCallback((target: PreviewTarget) => {
    if (sessionKeyRef.current !== sessionKey) return;
    setPreview({ session: sessionKey, target, ctx: buildPreviewCtx() });
  }, [buildPreviewCtx, sessionKey, sessionKeyRef]);

  const openFileBrowser = useCallback(() => {
    if (sessionKeyRef.current !== sessionKey) return;
    setFileBrowser({ session: sessionKey, ctx: buildPreviewCtx() });
  }, [buildPreviewCtx, sessionKey, sessionKeyRef]);

  const showTerminalLinks = useCallback(({ mode, links: raw }: LinkRequest) => {
    if (sessionKeyRef.current !== sessionKey) return;
    const links = validLinks(raw);
    if (!links.length && mode !== 'list') return;
    if (mode === 'tap' && links.length === 1) {
      const link = links[0];
      const target = parseTerminalTarget(link.target);
      if (target && 'path' in target && link.label === link.target && !/^file:/i.test(link.target) &&
          (!(readerMode || scrollbackMode) || /^(?:\/|~\/)/.test(target.path))) {
        openTerminalFile(target);
        return;
      }
    }
    setLinkSheet({ session: sessionKey, cwd, request: { mode, links } });
  }, [sessionKeyRef, sessionKey, readerMode, scrollbackMode, cwd, openTerminalFile]);

  const handleLoadFullScrollback = useCallback(async (): Promise<string | null> => {
    try {
      const target = {
        ...configRef.current,
        url: activeUrlRef.current || configRef.current.url,
      };
      const data = await fetchWindowText(
        target,
        activeSelected.socket,
        activeSelected.window.id,
        { extent: 'all', ansi: true, cursor: false }
      );
      return data.text;
    } catch {
      return null;
    }
  }, [activeSelected.socket, activeSelected.window.id, configRef, activeUrlRef]);

  const handlePinchFontSize = useCallback(
    (nextSize: number) => {
      Haptics.selectionAsync().catch(() => {});
      onChangeFontSize(nextSize);
      setZoomToastSize(nextSize);
      if (zoomToastTimerRef.current) {
        clearTimeout(zoomToastTimerRef.current);
      }
      zoomToastTimerRef.current = setTimeout(() => {
        setZoomToastSize(null);
        zoomToastTimerRef.current = null;
      }, 1200);
    },
    [onChangeFontSize]
  );

  const detectedAgent = useMemo(
    () =>
      detectTerminalAgent({
        programStatus,
        foregroundProcesses,
        cmdline,
        title,
      }),
    [programStatus, foregroundProcesses, cmdline, title]
  );

  const rawApprovalMatch = useMemo<ApprovalPromptMatch | null>(() => {
    if (!connected || scrollbackMode) return null;
    return detectApprovalPrompt(ansi, { atPrompt, inAlternateScreen });
  }, [connected, scrollbackMode, ansi, atPrompt, inAlternateScreen]);

  const rawApprovalKey = rawApprovalMatch?.key ?? null;
  const rawApprovalKind = rawApprovalMatch?.kind ?? null;

  useEffect(() => {
    if (!rawApprovalKey || !rawApprovalKind) {
      setStableApprovalMatch(null);
      return;
    }
    const timer = setTimeout(() => {
      setStableApprovalMatch({ key: rawApprovalKey, kind: rawApprovalKind });
    }, 450);
    return () => clearTimeout(timer);
  }, [rawApprovalKey, rawApprovalKind]);

  useEffect(() => {
    if (rawApprovalKey !== null || dismissedApprovalKey === null) return;
    const timer = setTimeout(() => {
      setDismissedApprovalKey(null);
    }, 2000);
    return () => clearTimeout(timer);
  }, [rawApprovalKey, dismissedApprovalKey]);

  const stableApprovalKey = stableApprovalMatch?.key ?? null;
  const stableApprovalKind = stableApprovalMatch?.kind ?? null;

  useEffect(() => {
    if (!stableApprovalKey) {
      lastNotifiedApprovalRef.current = null;
      return;
    }
    if (
      notificationsEnabled &&
      AppState.currentState !== 'active' &&
      lastNotifiedApprovalRef.current !== stableApprovalKey
    ) {
      lastNotifiedApprovalRef.current = stableApprovalKey;
      void notifyApprovalNeeded(
        title || activeSelected.tabTitle,
        stableApprovalKey,
        activeSelected,
        profileId
      );
    }
  }, [activeSelected, stableApprovalKey, notificationsEnabled, profileId, title]);

  const showApprovalStrip =
    stableApprovalKey !== null && stableApprovalKey !== dismissedApprovalKey;

  const handleApprovalAction = useCallback(
    (action: 'yes' | 'no' | 'enter' | 'escape') => {
      if (action === 'yes') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
        if (stableApprovalKind === 'menu') {
          handleSendKey('enter');
        } else {
          handleSendText('y', true);
        }
      } else if (action === 'no') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        if (stableApprovalKind === 'menu') {
          handleSendKey('escape');
        } else {
          handleSendText('n', true);
        }
      } else if (action === 'enter') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        handleSendKey('enter');
      } else {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        handleSendKey('escape');
      }
      if (stableApprovalKey) {
        setDismissedApprovalKey(stableApprovalKey);
      }
    },
    [stableApprovalKey, stableApprovalKind, handleSendKey, handleSendText]
  );

  const handleDismissApproval = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    if (stableApprovalKey) {
      setDismissedApprovalKey(stableApprovalKey);
    }
  }, [stableApprovalKey]);

  const handleSelectWindow = useCallback(
    (next: SelectedWindow) => {
      setSwitcherOpen(false);
      if (draftKey(profileId, next.socket, next.window) === sessionKey) return;
      onSelectWindow(next);
    },
    [profileId, sessionKey, onSelectWindow]
  );

  const siblingWindowsRef = useRef<SelectedWindow[]>(sessionWindows ?? []);
  const lastSiblingFetchRef = useRef(sessionWindows?.length ? Date.now() : 0);
  const lastSwipeRefreshAttemptRef = useRef(0);
  const siblingFetchInFlightRef = useRef(false);
  const activeKeyRef = useLatest({ socket: activeSelected.socket, windowId: activeSelected.window.id });
  const handleSelectWindowRef = useLatest(handleSelectWindow);

  useEffect(() => {
    if (!sessionWindows || sessionWindows.length === 0) return;
    const cur = activeKeyRef.current;
    const matched = sessionWindows.find(
      (item) => item.socket === cur.socket && item.window.id === cur.windowId
    );
    if (matched && !wsHasLiveMetaRef.current) {
      // Fallback for older kitty-bridge servers that don't stream live window metadata over WS.
      const nextAtPrompt = matched.window.at_prompt ?? false;
      const nextAlt = matched.window.in_alternate_screen ?? false;
      const nextFg = matched.window.foreground_processes ?? [];
      const nextCmdline = matched.window.cmdline ?? [];
      const nextProgramStatus = matched.window.program_status ?? [];
      setAtPrompt(nextAtPrompt);
      setInAlternateScreen(nextAlt);
      setForegroundProcesses(nextFg);
      setCmdline(nextCmdline);
      setProgramStatus(nextProgramStatus);
      terminalFrameCache.set(sessionKeyRef.current, {
        atPrompt: nextAtPrompt,
        inAlternateScreen: nextAlt,
        foregroundProcesses: nextFg,
        cmdline: nextCmdline,
        programStatus: nextProgramStatus,
      });
    }
    const hasActive = (list: readonly SelectedWindow[]) =>
      list.some((item) => item.socket === cur.socket && item.window.id === cur.windowId);
    if (!matched && hasActive(siblingWindowsRef.current)) {
      return;
    }
    siblingWindowsRef.current = sessionWindows;
    lastSiblingFetchRef.current = Date.now();
  }, [sessionWindows, activeKeyRef, sessionKeyRef]);

  const refreshSiblingWindows = useCallback(async (force = false) => {
    const now = Date.now();
    if (
      !force &&
      !shouldRefreshSiblings(
        siblingWindowsRef.current,
        activeKeyRef.current,
        lastSiblingFetchRef.current,
        now
      )
    ) {
      return;
    }
    if (siblingFetchInFlightRef.current) return;
    siblingFetchInFlightRef.current = true;
    try {
      const res = await fetchSessions(
        {
          ...configRef.current,
          url: activeUrlRef.current || configRef.current.url,
        },
        { preview: false }
      );
      if (!mountedRef.current) return;
      siblingWindowsRef.current = flattenSessionWindows(res.instances);
      lastSiblingFetchRef.current = Date.now();
    } catch {
      // ignore background sibling prefetch errors
    } finally {
      siblingFetchInFlightRef.current = false;
    }
  }, [activeKeyRef, activeUrlRef, configRef]);
  const refreshSiblingWindowsRef = useLatest(refreshSiblingWindows);

  useEffect(() => {
    if (!connected) return;
    void refreshSiblingWindows();
  }, [connected, profileId, config.token, sessionKey, refreshSiblingWindows]);

  const [swipeTranslateX] = useState(() => new Animated.Value(0));
  const [swipePreview, setSwipePreview] = useState<{
    direction: 'prev' | 'next';
    title: string;
    indexLabel: string;
  } | null>(null);
  const screenWidthRef = useLatest(width);

  const [inputSwipeResponder] = useState(() => {
    const triggerSwipeSiblingRefresh = () => {
      const now = Date.now();
      if (now - lastSwipeRefreshAttemptRef.current < 2_000) return;
      lastSwipeRefreshAttemptRef.current = now;
      void refreshSiblingWindowsRef.current(true);
    };

    return PanResponder.create({
      onMoveShouldSetPanResponder: (_evt, gestureState) => {
        const absDx = Math.abs(gestureState.dx);
        const absDy = Math.abs(gestureState.dy);
        if (absDx <= 14 || absDx <= absDy * 1.3) return false;
        const list = siblingWindowsRef.current;
        const cur = activeKeyRef.current;
        const idx = list.findIndex(
          (item) => item.socket === cur.socket && item.window.id === cur.windowId
        );
        if (list.length < 2 || idx < 0) {
          triggerSwipeSiblingRefresh();
          return false;
        }
        return true;
      },
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        swipeTranslateX.stopAnimation();
      },
      onPanResponderMove: (_evt, gestureState) => {
        const list = siblingWindowsRef.current;
        const cur = activeKeyRef.current;
        const idx = list.findIndex(
          (item) => item.socket === cur.socket && item.window.id === cur.windowId
        );
        if (list.length < 2 || idx < 0) {
          triggerSwipeSiblingRefresh();
          return;
        }

        const isNext = gestureState.dx < 0;
        const targetIdx = isNext ? idx + 1 : idx - 1;
        const hasTarget = targetIdx >= 0 && targetIdx < list.length;

        // Smooth 1:1 follow when target exists, soft rubber-band at edges
        const maxDrag = Math.min(180, screenWidthRef.current * 0.48);
        const visualDx = hasTarget
          ? Math.max(-maxDrag, Math.min(maxDrag, gestureState.dx * 0.72))
          : Math.max(-36, Math.min(36, gestureState.dx * 0.2));
        swipeTranslateX.setValue(visualDx);

        if (hasTarget && Math.abs(gestureState.dx) > 18) {
          const target = list[targetIdx];
          setSwipePreview({
            direction: isNext ? 'next' : 'prev',
            title: target.window.title || target.tabTitle || `Window #${target.window.id}`,
            indexLabel: `${targetIdx + 1}/${list.length}`,
          });
        } else {
          setSwipePreview(null);
        }
      },
      onPanResponderRelease: (_evt, gestureState) => {
        setSwipePreview(null);
        const list = siblingWindowsRef.current;
        const cur = activeKeyRef.current;
        const idx = list.findIndex(
          (item) => item.socket === cur.socket && item.window.id === cur.windowId
        );
        if (list.length < 2 || idx < 0) {
          triggerSwipeSiblingRefresh();
        }
        const resolved = resolveSwipeSwitch(list, cur, {
          dx: gestureState.dx,
          vx: gestureState.vx,
        });

        if (resolved) {
          const { nextWindow, direction } = resolved;
          const slideOutTo = direction > 0 ? -screenWidthRef.current * 0.32 : screenWidthRef.current * 0.32;
          const slideInFrom = direction > 0 ? screenWidthRef.current * 0.22 : -screenWidthRef.current * 0.22;

          if (Platform.OS !== 'web') {
            Haptics.selectionAsync().catch(() => {});
          }
          Animated.timing(swipeTranslateX, {
            toValue: slideOutTo,
            duration: 95,
            useNativeDriver: true,
          }).start(({ finished }) => {
            if (!finished || !mountedRef.current) return;
            handleSelectWindowRef.current(nextWindow);
            swipeTranslateX.setValue(slideInFrom);
            Animated.spring(swipeTranslateX, {
              toValue: 0,
              speed: 22,
              bounciness: 3,
              useNativeDriver: true,
            }).start();
          });
        } else {
          Animated.spring(swipeTranslateX, {
            toValue: 0,
            speed: 24,
            bounciness: 5,
            useNativeDriver: true,
          }).start();
        }
      },
      onPanResponderTerminate: () => {
        setSwipePreview(null);
        Animated.spring(swipeTranslateX, {
          toValue: 0,
          speed: 24,
          bounciness: 5,
          useNativeDriver: true,
        }).start();
      },
    });
  });

  const openRenameModal = () => {
    if (!capabilitiesRef.current.window_title) return;
    setRenameValue(title || '');
    setRenameError(null);
    setRenameOpen(true);
  };

  const handleSaveRename = async () => {
    const trimmed = renameValue.trim();
    if (!trimmed || renaming) return;
    setRenaming(true);
    setRenameError(null);
    try {
      const base = (activeUrlRef.current || config.url).trim().replace(/\/+$/, '');
      const res = await fetch(`${base}/api/window/title`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          socket: activeSelected.socket,
          id: activeSelected.window.id,
          title: trimmed,
        }),
      });
      if (!res.ok) {
        let message = `${t('sessions.errRename')} (HTTP ${res.status})`;
        try {
          const data = (await res.json()) as { error?: string };
          if (data?.error) message = data.error;
        } catch {
          // ignore parse error
        }
        throw new Error(message);
      }
      setTitle(trimmed);
      setRenameOpen(false);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : t('sessions.errRename'));
    } finally {
      setRenaming(false);
    }
  };

  const handleConfirmCloseWindow = useCallback(async () => {
    if (closingWindow) return;
    const targetKey = sessionKeyRef.current;
    const { socket, window } = activeSelectedRef.current;
    setClosingWindow(true);
    try {
      const target = { ...configRef.current, url: activeUrlRef.current || configRef.current.url };
      await closeWindow(target, socket, window.id);
      promptDrafts.discard(targetKey);
      terminalFrameCache.delete(targetKey);
      if (Platform.OS !== 'web') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      }
      setCloseConfirmOpen(false);
      if (mountedRef.current && sessionKeyRef.current === targetKey) {
        connectSeqRef.current += 1;
        cancelLanSwitch.current?.();
        cancelLanSwitch.current = null;
        if (reconnectTimer.current) {
          clearTimeout(reconnectTimer.current);
          reconnectTimer.current = null;
        }
        const ws = wsRef.current;
        wsRef.current = null;
        ws?.close();
        if (onWindowClosed) {
          onWindowClosed();
        } else {
          onBack();
        }
      }
    } catch (err) {
      if (mountedRef.current) {
        setCloseConfirmOpen(false);
        if (sessionKeyRef.current === targetKey) {
          setErrorMsg(err instanceof Error ? err.message : t('sessions.errCloseWin'));
        }
      }
    } finally {
      if (mountedRef.current) {
        setClosingWindow(false);
      }
    }
  }, [closingWindow, activeSelectedRef, configRef, activeUrlRef, sessionKeyRef, onWindowClosed, onBack, t]);

  const handleLaunchSameDirTab = useCallback(async () => {
    if (launchingTabRef.current || closingWindow) return;
    launchingTabRef.current = true;
    setLaunchingTab(true);
    if (Platform.OS !== 'web') {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    }
    const targetKey = sessionKeyRef.current;
    const { socket, window } = activeSelectedRef.current;
    const currentCwd = (cwdRef.current || window.cwd || '').trim();
    try {
      const target = { ...configRef.current, url: activeUrlRef.current || configRef.current.url };
      const { id = 0 } = await launchWindow(target, socket, {
        sourceWindowId: window.id,
        type: 'tab',
        cwd: currentCwd || 'current',
      });
      if (!mountedRef.current) return;
      let created: SelectedWindow | null = null;
      if (id > 0) {
        const lookup = async () => {
          const sessions = await fetchSessions(target, { preview: false }).catch(() => null);
          if (sessions && mountedRef.current) {
            siblingWindowsRef.current = flattenSessionWindows(sessions.instances);
            lastSiblingFetchRef.current = Date.now();
          }
          return findLaunchedWindow(sessions?.instances ?? [], socket, id);
        };
        created = await lookup();
        if (!created && mountedRef.current) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          if (mountedRef.current) {
            created = await lookup();
          }
        }
      }
      if (!mountedRef.current) return;
      if (created && sessionKeyRef.current === targetKey) {
        if (Platform.OS !== 'web') {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        }
        onSelectWindow(created);
      }
    } catch (err) {
      if (mountedRef.current && sessionKeyRef.current === targetKey) {
        setErrorMsg(err instanceof Error ? err.message : t('sessions.errLaunch'));
      }
    } finally {
      launchingTabRef.current = false;
      if (mountedRef.current) {
        setLaunchingTab(false);
      }
    }
  }, [closingWindow, activeSelectedRef, configRef, activeUrlRef, cwdRef, sessionKeyRef, onSelectWindow, t]);

  const displayTitle = title || activeSelected.tabTitle || `Window #${activeSelected.window.id}`;

  const statusLabel = !connected ? 'OFFLINE' : status === 'running' ? 'LIVE' : 'IDLE';
  const previews = useDevLinks(activeSelected.socket, activeSelected.window.id);
  const previewStrings = previewLabels(resolvedLanguage);
  const tools = [
    { label: previewStrings.files, icon: 'folder-open-outline', onPress: openFileBrowser },
    { label: previewStrings.links, icon: 'link-outline', onPress: () => listLinksRef.current?.() },
    ...(connected && !scrollbackMode ? previews : []),
    { label: 'Templates', icon: 'flash-outline', onPress: () => setTemplatesOpen(true) },
    { label: 'History', icon: 'list-outline', onPress: () => setHistoryOpen(true) },
    { label: 'Reader', icon: 'document-text-outline', active: readerMode, onPress: () => setReaderMode(v => !v) },
    ...(capabilities.scrollback
      ? [{ label: 'Scrollback', icon: 'time-outline' as const, active: scrollbackMode, onPress: toggleScrollback }]
      : []),
  ] as const;
  const effectiveTerminalTheme =
    theme === 'kitty-sync' && !capabilities.colors
      ? (palette.isDark ? 'github-dark' : 'github-light')
      : theme;
  const effectiveCustomTheme =
    theme === 'kitty-sync' && capabilities.colors ? kittyColors : null;
  const rootBackgroundColor =
    effectiveCustomTheme?.background || palette.bg;

  return (
    <KeyboardAvoidingView
      style={[
        styles.container,
        { backgroundColor: rootBackgroundColor },
      ]}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 48 : 0}
    >
      <View
        style={[
          styles.header,
          { backgroundColor: palette.surface, borderBottomColor: palette.border },
          isLandscape && styles.headerLandscape,
        ]}
      >
        <View style={styles.headerTopRow}>
          <TouchableOpacity
            onPress={onBack}
            accessibilityLabel={t('common.back')}
            style={[styles.backBtn, isLandscape && styles.backBtnLandscape]}
          >
            <Ionicons name="chevron-back" size={22} color={palette.text} />
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={capabilities.window_title ? 0.7 : 1}
            disabled={!capabilities.window_title}
            onPress={openRenameModal}
            style={styles.titleBlock}
            accessibilityLabel={capabilities.window_title ? t('sessions.renameTitle') : displayTitle}
          >
            <View style={styles.titleRow}>
              <View
                style={[
                  styles.portBadge,
                  {
                    backgroundColor: palette.recessed,
                    borderColor: `${palette.accent}66`,
                    borderTopColor: palette.bezelDark,
                    borderBottomColor: palette.bezelLight,
                  },
                ]}
              >
                <Text style={[styles.portCode, { color: palette.accent }]}>
                  P{String(activeSelected.window.id).padStart(2, '0')}
                </Text>
              </View>
              <Text style={[styles.title, { color: palette.text }]} numberOfLines={1}>
                {title || `Window #${activeSelected.window.id}`}
              </Text>
              {capabilities.window_title && (
                <Ionicons name="pencil-outline" size={12} color={palette.textMuted} />
              )}
              <View style={styles.statusSpacer} />
              {(() => {
                const statusColor = !connected
                  ? palette.danger
                  : status === 'running'
                    ? palette.success
                    : palette.textMuted;
                const statusBorder = !connected
                  ? `${palette.danger}66`
                  : status === 'running'
                    ? `${palette.success}66`
                    : palette.border;
                return (
                  <View
                    style={[
                      styles.statusPill,
                      {
                        backgroundColor: palette.recessed,
                        borderColor: statusBorder,
                        borderTopColor: palette.bezelDark,
                        borderBottomColor: palette.bezelLight,
                      },
                    ]}
                  >
                    <StatusLed
                      tone={!connected ? 'danger' : status === 'running' ? 'success' : 'idle'}
                      pulse={connected && status === 'running'}
                      shape="bar"
                      size={4}
                      style={styles.statusLedBar}
                    />
                    <View
                      style={[
                        styles.statusDivider,
                        { backgroundColor: palette.hairline },
                      ]}
                    />
                    <Text style={[styles.statusPillText, { color: statusColor }]}>
                      {statusLabel}
                    </Text>
                  </View>
                );
              })()}
            </View>
            {!isLandscape && (
              <View style={styles.subtitleRow}>
                {nonKittyBackend && (
                  <View
                    style={[
                      styles.backendPill,
                      {
                        backgroundColor: `${palette.accent}18`,
                        borderColor: `${palette.accent}55`,
                      },
                    ]}
                  >
                    <Text style={[styles.backendPillText, { color: palette.accent }]}>
                      {getBackendShortBadge(activeSelected)}
                    </Text>
                  </View>
                )}
                <Text style={[styles.subtitle, { color: palette.textMuted }]} numberOfLines={1} ellipsizeMode="middle">
                  {formatCwd(cwd)}
                </Text>
                <Text style={[styles.dimensions, { color: palette.textMuted }]}>
                  {cols}×{rows}
                </Text>
              </View>
            )}
          </TouchableOpacity>

          <View style={styles.controls}>
            {capabilities.tabs && (
            <TouchableOpacity
              onPress={() => void handleLaunchSameDirTab()}
              disabled={launchingTab || closingWindow}
              style={[
                styles.ctrlBtn,
                isLandscape && styles.toolBtnLandscape,
                { backgroundColor: `${palette.accent}1f`, borderColor: `${palette.accent}66` },
                (launchingTab || closingWindow) && styles.ctrlBtnDisabled,
              ]}
              accessibilityLabel={t('terminal.newTabSameDir')}
            >
              {launchingTab ? (
                <ButtonLoader color={palette.accent} />
              ) : (
                <Ionicons name="add" size={18} color={palette.accent} />
              )}
            </TouchableOpacity>
            )}
            <TouchableOpacity
              onPress={() => setSwitcherOpen(true)}
              style={[
                styles.ctrlBtn,
                isLandscape && styles.toolBtnLandscape,
                { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              ]}
              accessibilityLabel="Switch session"
            >
              <Ionicons name="layers-outline" size={18} color={palette.text} />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => {
                if (Platform.OS !== 'web') {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                }
                setCloseConfirmOpen(true);
              }}
              disabled={closingWindow || launchingTab}
              style={[
                styles.ctrlBtn,
                isLandscape && styles.toolBtnLandscape,
                { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                (closingWindow || launchingTab) && styles.ctrlBtnDisabled,
              ]}
              accessibilityLabel={t('sessions.closeWindowTitle')}
            >
              <Ionicons name="close-circle-outline" size={18} color={palette.danger} />
            </TouchableOpacity>
          </View>
        </View>

        <ScrollView
          key={sessionKey}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.headerToolsRow}
        >
          {tools.map(tool => {
            const { label, icon, onPress } = tool;
            const active = 'active' in tool && tool.active;
            const color = active || 'id' in tool ? palette.accent : palette.text;
            return (
              <TouchableOpacity
                key={'id' in tool ? tool.id : label}
                activeOpacity={0.75}
                onPress={onPress}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={[
                  styles.toolBtn,
                  compactTools && styles.toolBtnCompact,
                  isLandscape && styles.toolBtnLandscape,
                  {
                    backgroundColor: active ? `${palette.accent}22` : palette.surfaceElevated,
                    borderColor: active ? palette.accent : palette.border,
                  },
                ]}
              >
                {!compactTools && <Ionicons name={icon} size={14} color={color} />}
                <Text style={[styles.toolBtnText, { color }]}>{label}</Text>
              </TouchableOpacity>
            );
          })}

          {capabilities.scroll && (
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={handleToggleScrollControls}
            style={[
              styles.toolIconBtn,
              isLandscape && styles.toolBtnLandscape,
              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              scrollControlsOpen && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
            ]}
            accessibilityLabel={
              scrollControlsOpen ? 'Hide desktop scroll controls' : 'Show desktop scroll controls'
            }
          >
            <Ionicons
              name="swap-vertical-outline"
              size={16}
              color={scrollControlsOpen ? palette.accent : palette.text}
            />
          </TouchableOpacity>
          )}
        </ScrollView>
      </View>

      {(!connected || errorMsg) && (
        <RackAlertBanner
          variant="bar"
          tone="danger"
          code="LINK"
          pulse
          message={errorMsg || t(reconnecting ? 'terminal.reconnecting' : 'terminal.disconnected')}
          actionLabel={!connected ? (reconnecting ? 'RETRYING' : 'RETRY') : undefined}
          onAction={!connected ? handleManualReconnect : undefined}
          actionDisabled={reconnecting}
          onDismiss={connected ? () => setErrorMsg(null) : undefined}
        />
      )}

      {agentFinishedBanner && (
        <RackAlertBanner
          variant="bar"
          tone="success"
          code="DONE"
          pulse
          message={t('terminal.agentFinished')}
          onDismiss={() => setAgentFinishedBanner(false)}
        />
      )}

      {scrollbackMode && (
        <RackAlertBanner
          variant="bar"
          tone="accent"
          code="LOG"
          pulse={hasNewLiveOutput}
          message={t('terminal.scrollbackBanner')}
          onPress={exitScrollback}
          actionLabel={t('terminal.scrollbackRefresh')}
          onAction={() => requestScrollback('refresh')}
          actionDisabled={scrollbackLoading}
        />
      )}

      <Animated.View style={{ flex: 1, transform: [{ translateX: swipeTranslateX }] }}>
        {readerMode ? (() => {
          const PlainTextReader = getPlainTextReader();
          return (
          <PlainTextReader
            key={sessionKey}
            ansi={ansi}
            fontSize={fontSize}
            onClose={() => setReaderMode(false)}
            onLoadFullScrollback={capabilities.scrollback ? handleLoadFullScrollback : undefined}
            onLinks={showTerminalLinks}
            listLinksRef={listLinksRef}
          />
          );
        })() : (
          <View style={{ flex: 1 }}>
            <TerminalView
              sessionKey={sessionKey}
              ansi={ansi}
              graphics={capabilities.graphics && connected && !scrollbackMode ? graphics : null}
              cols={cols}
              rows={rows}
              fontSize={fontSize}
              onFontSizeChange={handlePinchFontSize}
              onReadyChange={setTerminalReady}
              onInputTap={() => promptRef.current?.focus()}
              onLinks={showTerminalLinks}
              listLinksRef={listLinksRef}
              scrollToBottom={scrollbackMode}
              scrollAnchor={scrollAnchor}
              scrollEpoch={scrollEpoch}
              pullDeltaY={pullDeltaY}
              onRequestScrollback={capabilities.scrollback ? handleRequestScrollback : undefined}
              onScrollStateChange={handleScrollStateChange}
              theme={effectiveTerminalTheme}
              customTheme={effectiveCustomTheme}
              supportsThemeSync={capabilities.colors}
              supportsGraphics={capabilities.graphics}
            />
            {scrollbackLoading && (
              <View
                pointerEvents="none"
                style={[
                  styles.scrollbackStatusPill,
                  {
                    backgroundColor: palette.recessed,
                    borderColor: `${palette.accent}66`,
                  },
                ]}
              >
                <ButtonLoader color={palette.accent} />
                <Text style={[styles.scrollbackStatusText, { color: palette.text }]}>
                  {t('terminal.scrollbackLoading')}
                </Text>
              </View>
            )}
            {scrollbackToast && !scrollbackLoading && (
              <View
                pointerEvents="none"
                style={[
                  styles.scrollbackToastPill,
                  scrollbackMode && styles.scrollbackToastPillWithFab,
                  {
                    backgroundColor: palette.recessed,
                    borderColor: palette.border,
                  },
                ]}
              >
                <Text
                  style={[styles.scrollbackToastText, { color: palette.text }]}
                  numberOfLines={2}
                >
                  {scrollbackToast}
                </Text>
              </View>
            )}
            {scrollbackMode && (
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={exitScrollback}
                style={[
                  styles.scrollbackLiveFab,
                  {
                    backgroundColor: palette.surface,
                    borderColor: hasNewLiveOutput ? palette.accent : palette.border,
                  },
                ]}
                accessibilityLabel={t('terminal.scrollbackLiveBtn')}
              >
                {hasNewLiveOutput && (
                  <View
                    style={[
                      styles.scrollbackLiveDot,
                      { backgroundColor: palette.accent },
                    ]}
                  />
                )}
                <Ionicons
                  name="arrow-down"
                  size={13}
                  color={hasNewLiveOutput ? palette.accent : palette.text}
                />
                <Text
                  style={[
                    styles.scrollbackLiveFabText,
                    { color: hasNewLiveOutput ? palette.accent : palette.text },
                  ]}
                >
                  {t(hasNewLiveOutput ? 'terminal.scrollbackNewOutput' : 'terminal.scrollbackLiveBtn')}
                </Text>
              </TouchableOpacity>
            )}
            {zoomToastSize !== null && (
              <View
                pointerEvents="none"
                style={{
                  position: 'absolute',
                  top: 12,
                  right: 12,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 3,
                  backgroundColor: palette.recessed,
                  borderWidth: 1,
                  borderColor: `${palette.accent}88`,
                  elevation: 6,
                }}
              >
                <Text
                  style={{
                    color: palette.textMuted,
                    fontFamily: MONO_FONT,
                    fontSize: 9,
                    fontWeight: '700',
                    letterSpacing: 0.8,
                  }}
                >
                  FONT
                </Text>
                <View style={{ width: 1, height: 9, backgroundColor: palette.hairline }} />
                <Text
                  style={{
                    color: palette.accent,
                    fontFamily: MONO_FONT,
                    fontSize: 11,
                    fontWeight: '700',
                    fontVariant: ['tabular-nums'],
                  }}
                >
                  {zoomToastSize}PT
                </Text>
              </View>
            )}
            {((!hasScreenFrame && !ansi && !graphics) || !terminalReady) && (
              <View
                pointerEvents="none"
                style={[
                  StyleSheet.absoluteFill,
                  {
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor:
                      effectiveCustomTheme?.background || palette.bg,
                  },
                ]}
              >
                <KittyLoader
                  size="md"
                  label={t(connected ? 'terminal.loadingScreen' : 'terminal.connecting')}
                />
              </View>
            )}
          </View>
        )}
      </Animated.View>

      {swipePreview && (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            bottom: 118,
            left: 16,
            right: 16,
            alignItems: swipePreview.direction === 'prev' ? 'flex-start' : 'flex-end',
            zIndex: 40,
          }}
        >
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
              paddingHorizontal: 12,
              paddingVertical: 7,
              borderRadius: 999,
              borderWidth: 1,
              backgroundColor: palette.surface,
              borderColor: palette.accent,
              maxWidth: '82%',
              elevation: 8,
            }}
          >
            {swipePreview.direction === 'prev' && (
              <Ionicons name="chevron-back" size={14} color={palette.accent} />
            )}
            <Text
              style={{ color: palette.accent, fontSize: 11, fontWeight: '700' }}
            >
              {swipePreview.indexLabel}
            </Text>
            <Text
              style={{ color: palette.text, fontSize: 12, fontWeight: '600', flexShrink: 1 }}
              numberOfLines={1}
            >
              {swipePreview.title}
            </Text>
            {swipePreview.direction === 'next' && (
              <Ionicons name="chevron-forward" size={14} color={palette.accent} />
            )}
          </View>
        </View>
      )}

      {showApprovalStrip && (
        <View
          style={[
            styles.approvalStrip,
            { backgroundColor: palette.surface, borderTopColor: `${palette.warning}66` },
          ]}
        >
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="always"
            contentContainerStyle={styles.approvalActions}
            style={styles.approvalScroll}
          >
            {stableApprovalKind !== 'enter' && (
              <>
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={() => handleApprovalAction('yes')}
                  style={[
                    styles.approvalBtn,
                    { backgroundColor: `${palette.success}33`, borderColor: palette.success },
                  ]}
                  accessibilityLabel={
                    stableApprovalKind === 'menu' ? 'Confirm selection' : 'Send yes and Enter'
                  }
                >
                  <Text style={[styles.approvalBtnText, { color: palette.success }]}>
                    ✓ Yes
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={() => handleApprovalAction('no')}
                  style={[
                    styles.approvalBtn,
                    { backgroundColor: `${palette.danger}22`, borderColor: palette.danger },
                  ]}
                  accessibilityLabel={
                    stableApprovalKind === 'menu' ? 'Cancel selection' : 'Send no and Enter'
                  }
                >
                  <Text style={[styles.approvalBtnText, { color: palette.danger }]}>
                    ✗ No
                  </Text>
                </TouchableOpacity>
              </>
            )}
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => handleApprovalAction('enter')}
              style={[
                styles.approvalBtn,
                stableApprovalKind === 'enter'
                  ? { backgroundColor: `${palette.success}33`, borderColor: palette.success }
                  : { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
              ]}
              accessibilityLabel="Send Enter"
            >
              <Text
                style={[
                  styles.approvalBtnText,
                  { color: stableApprovalKind === 'enter' ? palette.success : palette.accent },
                ]}
              >
                ↵ Enter
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => handleApprovalAction('escape')}
              style={[
                styles.approvalBtn,
                { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              ]}
              accessibilityLabel="Send Escape"
            >
              <Text style={[styles.approvalBtnText, { color: palette.text }]}>Esc</Text>
            </TouchableOpacity>
          </ScrollView>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={handleDismissApproval}
            hitSlop={8}
            style={[
              styles.approvalDismissBtn,
              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
            ]}
            accessibilityLabel="Dismiss quick approval bar"
          >
            <Ionicons name="close" size={15} color={palette.textMuted} />
          </TouchableOpacity>
        </View>
      )}

      {scrollControlsOpen && capabilities.scroll && (
        <View
          style={[
            styles.scrollControlsBar,
            { backgroundColor: palette.surface, borderTopColor: palette.border },
          ]}
        >
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => void handleDesktopScroll('home')}
            disabled={!connected}
            style={[
              styles.scrollCtrlBtn,
              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              !connected && styles.scrollCtrlBtnDisabled,
            ]}
            accessibilityLabel="Scroll desktop window to top"
          >
            <Text style={[styles.scrollCtrlBtnText, { color: palette.text }]}>⤒ Top</Text>
          </TouchableOpacity>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => void handleDesktopScroll('page_up')}
            disabled={!connected}
            style={[
              styles.scrollCtrlBtn,
              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              !connected && styles.scrollCtrlBtnDisabled,
            ]}
            accessibilityLabel="Scroll desktop window page up"
          >
            <Text style={[styles.scrollCtrlBtnText, { color: palette.text }]}>↑ PgUp</Text>
          </TouchableOpacity>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => void handleDesktopScroll('page_down')}
            disabled={!connected}
            style={[
              styles.scrollCtrlBtn,
              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              !connected && styles.scrollCtrlBtnDisabled,
            ]}
            accessibilityLabel="Scroll desktop window page down"
          >
            <Text style={[styles.scrollCtrlBtnText, { color: palette.text }]}>↓ PgDn</Text>
          </TouchableOpacity>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => void handleDesktopScroll('end')}
            disabled={!connected}
            style={[
              styles.scrollCtrlBtn,
              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              !connected && styles.scrollCtrlBtnDisabled,
            ]}
            accessibilityLabel="Scroll desktop window to bottom"
          >
            <Text style={[styles.scrollCtrlBtnText, { color: palette.text }]}>⤓ Bottom</Text>
          </TouchableOpacity>
        </View>
      )}

      {uploadToast && (
        <RackAlertBanner
          variant="bar"
          tone="success"
          code={uploadToast.code}
          message={uploadToast.message}
        />
      )}

      <ShortcutBar
        shortcuts={shortcuts}
        onSendKey={handleSendKey}
        onSendText={handleSendText}
        onManageShortcuts={onManageShortcuts}
      />
      <View {...inputSwipeResponder.panHandlers}>
        <PromptInputBar
          key={sessionKey}
          ref={promptRef}
          sessionKey={sessionKey}
          voiceFirst={voiceFirst}
          cwd={cwd}
          detectedAgent={detectedAgent}
          getPreviewContext={connected ? buildPreviewCtx : undefined}
          onSend={handleSendPrompt}
          onSendRawText={handleSendRawText}
          onSendRawKey={handleSendKey}
          disabled={!connected}
        />
      </View>

      {linkSheet?.session === sessionKey && linkSheet.cwd === cwd && (() => {
        const TerminalLinksSheet = getTerminalLinksSheet();
        return (
          <TerminalLinksSheet request={linkSheet.request} cwd={cwd} services={connected ? previews : []}
            onOpenFile={openTerminalFile} onClose={() => setLinkSheet(null)} />
        );
      })()}
      {preview?.session === sessionKey && preview.ctx.token === config.token && (() => {
        const FilePreview = getFilePreview();
        return (
          <FilePreview target={preview.target} ctx={preview.ctx} onClose={() => setPreview(null)} />
        );
      })()}
      {fileBrowser?.session === sessionKey && fileBrowser.ctx.token === config.token && (() => {
        const FileBrowser = getFileBrowser();
        return (
          <FileBrowser
            ctx={fileBrowser.ctx}
            onClose={() => setFileBrowser(null)}
            onSendPath={connected ? handleSendRawText : undefined}
          />
        );
      })()}

      {(templatesMounted || templatesOpen) && (() => {
        const PromptTemplatesSheet = getPromptTemplatesSheet();
        return (
          <PromptTemplatesSheet
            visible={templatesOpen}
            onClose={() => setTemplatesOpen(false)}
            onSendTemplate={handleSendText}
            disabled={!connected}
          />
        );
      })()}

      {(historyMounted || historyOpen) && (() => {
        const HistorySheet = getHistorySheet();
        return (
          <HistorySheet
            visible={historyOpen}
            onClose={() => setHistoryOpen(false)}
            onSelectCommand={handleSendText}
            disabled={!connected}
          />
        );
      })()}

      {(switcherMounted || switcherOpen) && (() => {
        const SessionSwitcherSheet = getSessionSwitcherSheet();
        return (
          <SessionSwitcherSheet
            profileId={profileId}
            visible={switcherOpen}
            config={switcherConfig}
            currentSocket={activeSelected.socket}
            currentWindowId={activeSelected.window.id}
            initialWindows={siblingWindowsRef.current}
            onWindowsLoaded={(list) => {
              siblingWindowsRef.current = list;
              lastSiblingFetchRef.current = Date.now();
            }}
            onClose={() => setSwitcherOpen(false)}
            onSelectWindow={handleSelectWindow}
          />
        );
      })()}

      {renameOpen && capabilities.window_title && (
      <Modal
        visible
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!renaming) setRenameOpen(false);
        }}
      >
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <Pressable
            style={styles.modalBackdrop}
            onPress={() => !renaming && setRenameOpen(false)}
          />
          <View
            style={[
              styles.renameCard,
              { backgroundColor: palette.surface, borderColor: palette.border },
            ]}
          >
            <Text style={[styles.renameTitle, { color: palette.text }]}>{t('sessions.renameTitle')}</Text>
            <TextInput
              value={renameValue}
              onChangeText={setRenameValue}
              placeholder={t('sessions.renamePlaceholder')}
              placeholderTextColor={palette.textMuted}
              style={[
                styles.renameInput,
                { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text },
              ]}
              autoFocus
              returnKeyType="done"
              onSubmitEditing={handleSaveRename}
              maxLength={120}
              editable={!renaming}
            />
            {renameError && (
              <Text style={[styles.renameError, { color: palette.danger }]}>{renameError}</Text>
            )}
            <DialogActions
              confirmText={t('common.save')}
              busy={renaming}
              confirmDisabled={!renameValue.trim()}
              onCancel={() => setRenameOpen(false)}
              onConfirm={handleSaveRename}
            />
          </View>
        </KeyboardAvoidingView>
      </Modal>
      )}

      {closeConfirmOpen && (
      <ConfirmDialog
        visible
        title={t('sessions.closeWindowTitle')}
        message={t('sessions.closeWindowMsg', { title: displayTitle })}
        confirmText={t('common.close')}
        destructive
        busy={closingWindow}
        onCancel={() => {
          if (!closingWindow) setCloseConfirmOpen(false);
        }}
        onConfirm={() => {
          void handleConfirmCloseWindow();
        }}
      />
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0d1117',
  },
  header: {
    backgroundColor: '#161b22',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#30363d',
    paddingHorizontal: 8,
    paddingTop: 8,
    paddingBottom: 6,
    gap: 6,
  },
  headerLandscape: {
    paddingTop: 3,
    paddingBottom: 3,
    gap: 3,
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  headerToolsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 2,
    flexGrow: 1,
  },
  toolBtn: {
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    minHeight: 34,
    borderRadius: 4,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
    paddingHorizontal: 6,
  },
  toolBtnCompact: {
    paddingHorizontal: 2,
  },
  toolBtnLandscape: {
    minHeight: 28,
  },
  toolIconBtn: {
    width: 34,
    minHeight: 34,
    borderRadius: 4,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  keepAwakeBtnActive: {
    backgroundColor: '#d2992222',
    borderColor: '#d2992266',
  },
  toolBtnActive: {
    backgroundColor: '#1f6feb22',
    borderColor: '#388bfd',
  },
  toolBtnText: {
    color: '#c9d1d9',
    fontFamily: MONO_FONT,
    fontSize: 11,
    fontWeight: '700',
  },
  toolBtnTextActive: {
    color: '#79c0ff',
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backBtnLandscape: {
    height: 28,
  },
  titleBlock: {
    flex: 1,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  statusSpacer: {
    flex: 1,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  portBadge: {
    minHeight: 20,
    paddingHorizontal: 5,
    borderRadius: 3,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  portCode: {
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  backendPill: {
    borderWidth: 1,
    borderRadius: 3,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  backendPillText: {
    fontFamily: MONO_FONT,
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 20,
    gap: 5,
    paddingHorizontal: 6,
    borderRadius: 3,
    borderWidth: 1,
  },
  statusLedBar: {
    width: 3,
    height: 8,
  },
  statusDivider: {
    width: 1,
    height: 9,
  },
  pillLive: {
    backgroundColor: '#05966926',
    borderColor: '#34d39955',
  },
  pillIdle: {
    backgroundColor: '#21262d',
    borderColor: '#30363d',
  },
  pillOffline: {
    backgroundColor: '#f8514922',
    borderColor: '#f8514955',
  },
  statusPillText: {
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
  },
  pillTextLive: {
    color: '#34d399',
  },
  pillTextIdle: {
    color: '#8b949e',
  },
  pillTextOffline: {
    color: '#ff7b72',
  },
  dotRunning: {
    backgroundColor: '#34d399',
  },
  dotIdle: {
    backgroundColor: '#8b949e',
  },
  dotDisconnected: {
    backgroundColor: '#f85149',
  },
  title: {
    color: '#e6edf3',
    fontSize: 15,
    fontWeight: '600',
    flexShrink: 1,
  },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 4,
  },
  routeBadge: {
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 2,
    borderWidth: 1,
  },
  routeBadgeLan: {
    backgroundColor: '#05966926',
    borderColor: '#34d39955',
  },
  routeBadgeRemote: {
    backgroundColor: '#1f6feb26',
    borderColor: '#58a6ff55',
  },
  routeBadgeText: {
    fontFamily: MONO_FONT,
    fontSize: 8,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  routeBadgeTextLan: {
    color: '#34d399',
  },
  routeBadgeTextRemote: {
    color: '#58a6ff',
  },
  subtitle: {
    color: '#8b949e',
    fontSize: 12,
    flex: 1,
  },
  dimensions: {
    fontSize: 11,
    fontFamily: MONO_FONT,
  },
  controls: {
    flexDirection: 'row',
    gap: 4,
  },
  ctrlBtn: {
    minHeight: 36,
    minWidth: 34,
    borderRadius: 4,
    borderWidth: 1,
    backgroundColor: '#21262d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctrlBtnDisabled: {
    opacity: 0.45,
  },
  ctrlText: {
    color: '#c9d1d9',
    fontSize: 11,
    fontWeight: '700',
  },
  fontSizeBadge: {
    height: 30,
    minWidth: 24,
    paddingHorizontal: 5,
    borderRadius: 6,
    backgroundColor: '#1f6feb22',
    borderWidth: 1,
    borderColor: '#388bfd66',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fontSizeBadgeText: {
    color: '#79c0ff',
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  approvalStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#161b22',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#d2992266',
    paddingRight: 8,
  },
  approvalScroll: {
    flex: 1,
  },
  approvalActions: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 6,
  },
  approvalBtn: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  approvalBtnYes: {
    backgroundColor: '#05966933',
    borderColor: '#34d399',
  },
  approvalBtnNo: {
    backgroundColor: '#f8514922',
    borderColor: '#f85149',
  },
  approvalBtnPrimary: {
    backgroundColor: '#1f6feb22',
    borderColor: '#388bfd',
  },
  approvalBtnText: {
    color: '#e6edf3',
    fontSize: 12,
    fontWeight: '700',
  },
  approvalBtnTextYes: {
    color: '#34d399',
  },
  approvalBtnTextNo: {
    color: '#ff7b72',
  },
  approvalBtnTextPrimary: {
    color: '#79c0ff',
  },
  approvalDismissBtn: {
    width: 28,
    height: 28,
    borderRadius: 7,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollControlsBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
    backgroundColor: '#161b22',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#30363d',
  },
  scrollCtrlBtn: {
    flex: 1,
    height: 28,
    borderRadius: 6,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollCtrlBtnDisabled: {
    opacity: 0.45,
  },
  scrollCtrlBtnText: {
    color: '#c9d1d9',
    fontSize: 11,
    fontWeight: '600',
  },
  errorBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    backgroundColor: '#f8514922',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#f8514955',
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  errorText: {
    color: '#ff7b72',
    fontSize: 12,
    flex: 1,
  },
  reconnectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  reconnectBtnDisabled: {
    opacity: 0.6,
  },
  reconnectBtnText: {
    color: '#e6edf3',
    fontSize: 11,
    fontWeight: '600',
  },
  idleAlertBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#05966926',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#34d39955',
    paddingHorizontal: 12,
    paddingVertical: 7,
    gap: 8,
  },
  idleAlertLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flex: 1,
  },
  idleAlertText: {
    color: '#34d399',
    fontSize: 12,
    fontWeight: '600',
  },
  idleAlertDismiss: {
    padding: 2,
  },
  scrollbackBanner: {
    backgroundColor: '#1f6feb33',
    paddingHorizontal: 12,
    paddingVertical: 6,
    alignItems: 'center',
  },
  scrollbackText: {
    color: '#79c0ff',
    fontSize: 12,
    fontWeight: '600',
  },
  scrollbackStatusPill: {
    position: 'absolute',
    top: 10,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 4,
    borderWidth: 1,
    elevation: 6,
  },
  scrollbackStatusText: {
    fontFamily: MONO_FONT,
    fontSize: 11,
    fontWeight: '700',
  },
  scrollbackToastPill: {
    position: 'absolute',
    bottom: 14,
    alignSelf: 'center',
    maxWidth: '86%',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    elevation: 6,
  },
  scrollbackToastPillWithFab: {
    bottom: 62,
  },
  scrollbackToastText: {
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
  scrollbackLiveFab: {
    position: 'absolute',
    right: 12,
    bottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    elevation: 8,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.35,
    shadowRadius: 4,
  },
  scrollbackLiveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  scrollbackLiveFabText: {
    fontFamily: MONO_FONT,
    fontSize: 11,
    fontWeight: '700',
  },
  imageToastBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  imageToastText: {
    fontSize: 12,
    fontWeight: '600',
    flex: 1,
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  modalBackdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(1, 4, 9, 0.75)',
  },
  renameCard: {
    backgroundColor: '#161b22',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#30363d',
    padding: 16,
    gap: 12,
  },
  renameTitle: {
    color: '#e6edf3',
    fontSize: 16,
    fontWeight: '700',
  },
  renameInput: {
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#e6edf3',
    fontSize: 14,
  },
  renameError: {
    color: '#ff7b72',
    fontSize: 12,
  },
});
