import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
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
import * as Haptics from 'expo-haptics';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { Ionicons } from '@expo/vector-icons';
import {
  buildWindowWsUrl,
  fetchSessions,
  formatCwd,
  isLanUrl,
  resolveBestEndpoint,
  sendWindowImage,
} from '../lib/api';
import { useAppTheme } from '../lib/appTheme';
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  loadKeepAwake,
  loadTerminalFontSize,
  loadTerminalTheme,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  recordCommandHistory,
  saveKeepAwake,
  saveTerminalFontSize,
  saveTerminalTheme,
  TERMINAL_FONT_SIZE_PRESETS,
  TERMINAL_THEMES,
  type TerminalThemeId,
} from '../lib/promptStore';
import { TerminalView } from '../components/TerminalView';
import { KittyLoader } from '../components/KittyLoader';
import { ShortcutBar } from '../components/ShortcutBar';
import { PromptInputBar } from '../components/PromptInputBar';
import { PromptTemplatesSheet } from '../components/PromptTemplatesSheet';
import { HistorySheet } from '../components/HistorySheet';
import { SessionSwitcherSheet } from '../components/SessionSwitcherSheet';
import { PlainTextReader, stripAnsi } from '../components/PlainTextReader';
import type {
  RouteType,
  ScreenFrameMessage,
  SelectedWindow,
  ServerConfig,
  TerminalThemeColors,
} from '../types/kitty';

const APPROVAL_PROMPT_PATTERNS: RegExp[] = [
  /\(\s*y\s*\/\s*n\s*\)/i,
  /\[\s*y\s*\/\s*n\s*\]/i,
  /\b(approve|allow|confirm)\b/i,
  /\bcontinue\s*\?/i,
  /\bpress\s+enter\b/i,
  /\bdo\s+you\s+want\s+to\b/i,
];

function detectApprovalPromptKey(ansi: string): string | null {
  if (!ansi) return null;
  const tail = ansi.length > 4000 ? ansi.slice(-4000) : ansi;
  const cleaned = stripAnsi(tail);
  if (!cleaned) return null;
  const nonEmptyLines = cleaned
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (nonEmptyLines.length === 0) return null;

  const recentLines = nonEmptyLines.slice(-6);
  const recentBlock = recentLines.join('\n');
  const matched = APPROVAL_PROMPT_PATTERNS.some((pattern) => pattern.test(recentBlock));
  return matched ? recentBlock : null;
}

interface TerminalScreenProps {
  config: ServerConfig;
  activeRoute?: RouteType | null;
  onRouteResolved?: (url: string, route: RouteType) => void;
  selected: SelectedWindow;
  onKittyColorsUpdate?: (colors: TerminalThemeColors) => void;
  onBack: () => void;
  onSelectWindow?: (next: SelectedWindow) => void;
}

export function TerminalScreen({
  config,
  activeRoute,
  onRouteResolved,
  selected,
  onKittyColorsUpdate,
  onBack,
  onSelectWindow,
}: TerminalScreenProps) {
  const palette = useAppTheme();
  const { width, height } = useWindowDimensions();
  const isLandscape = width > height;

  const [activeSelected, setActiveSelected] = useState<SelectedWindow>(selected);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollbackModeRef = useRef(false);
  const connectedRef = useRef(false);
  const prevStatusRef = useRef<'running' | 'idle'>('idle');
  const connectSeqRef = useRef(0);
  const configRef = useRef(config);
  configRef.current = config;
  const onRouteResolvedRef = useRef(onRouteResolved);
  onRouteResolvedRef.current = onRouteResolved;
  const onKittyColorsUpdateRef = useRef(onKittyColorsUpdate);
  onKittyColorsUpdateRef.current = onKittyColorsUpdate;
  const activeUrlRef = useRef(config.url);
  activeUrlRef.current = config.url;

  const [currentRoute, setCurrentRoute] = useState<RouteType>(
    activeRoute ?? (isLanUrl(config.url) ? 'lan' : 'remote')
  );
  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [ansi, setAnsi] = useState('');
  const [cols, setCols] = useState(selected.window.columns || 120);
  const [rows, setRows] = useState(selected.window.lines || 40);
  const [title, setTitle] = useState(selected.window.title || selected.tabTitle);
  const [cwd, setCwd] = useState(selected.window.cwd || '');
  const [status, setStatus] = useState<'running' | 'idle'>('idle');
  const [fontSize, setFontSize] = useState(DEFAULT_TERMINAL_FONT_SIZE);
  const [theme, setTheme] = useState<TerminalThemeId>('kitty-sync');
  const [kittyColors, setKittyColors] = useState<TerminalThemeColors | null>(null);
  const [keepAwake, setKeepAwake] = useState(false);
  const [scrollControlsOpen, setScrollControlsOpen] = useState(false);
  const [scrollbackMode, setScrollbackMode] = useState(false);
  const [readerMode, setReaderMode] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [agentFinishedBanner, setAgentFinishedBanner] = useState(false);
  const [dismissedApprovalKey, setDismissedApprovalKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [imageToast, setImageToast] = useState<{ text: string; isError: boolean } | null>(null);
  const imageToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  useEffect(() => {
    setActiveSelected(selected);
  }, [selected]);

  useEffect(() => {
    if (activeRoute) {
      setCurrentRoute(activeRoute);
    }
  }, [activeRoute]);

  useEffect(() => {
    loadTerminalTheme()
      .then((saved) => setTheme(saved))
      .catch(() => {});
    loadTerminalFontSize()
      .then((saved) => setFontSize(saved))
      .catch(() => {});
    loadKeepAwake()
      .then((saved) => setKeepAwake(saved))
      .catch(() => {});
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

  useEffect(() => {
    setAnsi('');
    setCols(activeSelected.window.columns || 120);
    setRows(activeSelected.window.lines || 40);
    setTitle(activeSelected.window.title || activeSelected.tabTitle);
    setCwd(activeSelected.window.cwd || '');
    setStatus('idle');
    prevStatusRef.current = 'idle';
    setScrollbackMode(false);
    setAgentFinishedBanner(false);
    setDismissedApprovalKey(null);
    setErrorMsg(null);
  }, [activeSelected.socket, activeSelected.window.id]);

  useEffect(() => {
    scrollbackModeRef.current = scrollbackMode;
  }, [scrollbackMode]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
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
      if (readerMode) {
        setReaderMode(false);
        return true;
      }
      if (scrollbackMode) {
        setScrollbackMode(false);
        return true;
      }
      onBack();
      return true;
    });
    return () => sub.remove();
  }, [
    renameOpen,
    templatesOpen,
    historyOpen,
    switcherOpen,
    readerMode,
    scrollbackMode,
    onBack,
  ]);

  const connect = useCallback(
    async (reResolve = false) => {
      const seq = ++connectSeqRef.current;
      if (reconnectTimer.current) {
        clearTimeout(reconnectTimer.current);
        reconnectTimer.current = null;
      }
      const prev = wsRef.current;
      wsRef.current = null;
      prev?.close();

      const cfg = configRef.current;
      let targetUrl = cfg.url;
      if (reResolve) {
        const resolved = await resolveBestEndpoint(cfg);
        if (seq !== connectSeqRef.current) return;
        targetUrl = resolved.url;
        activeUrlRef.current = resolved.url;
        setCurrentRoute(resolved.route);
        onRouteResolvedRef.current?.(resolved.url, resolved.route);
      } else {
        activeUrlRef.current = targetUrl;
      }

      if (seq !== connectSeqRef.current) return;

      const wsUrl = buildWindowWsUrl(
        { ...cfg, url: targetUrl },
        activeSelected.socket,
        activeSelected.window.id
      );
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        connectedRef.current = true;
        setConnected(true);
        setReconnecting(false);
        setErrorMsg(null);
      };

      ws.onmessage = (event) => {
        try {
          const msg: ScreenFrameMessage = JSON.parse(event.data);
          if (msg.type === 'screen') {
            if (!scrollbackModeRef.current) {
              if (typeof msg.ansi === 'string') setAnsi(msg.ansi);
              if (msg.cols) setCols(msg.cols);
              if (msg.rows) setRows(msg.rows);
            }
            if (msg.title) setTitle(msg.title);
            if (msg.cwd) setCwd(msg.cwd);
            if (msg.colors) {
              setKittyColors(msg.colors);
              onKittyColorsUpdateRef.current?.(msg.colors);
            }
            if (msg.status) {
              const prevStatus = prevStatusRef.current;
              if (connectedRef.current && prevStatus === 'running' && msg.status === 'idle') {
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
                setAgentFinishedBanner(true);
              } else if (msg.status === 'running') {
                setAgentFinishedBanner(false);
              }
              prevStatusRef.current = msg.status;
              setStatus(msg.status);
            }
          } else if (msg.type === 'scrollback') {
            if (typeof msg.ansi === 'string') setAnsi(msg.ansi);
            if (msg.cols) setCols(msg.cols);
            if (msg.rows) setRows(msg.rows);
          } else if (msg.type === 'error' && msg.error) {
            setErrorMsg(msg.error);
          }
        } catch {
          // ignore parse errors
        }
      };

      ws.onerror = () => {
        setErrorMsg('WebSocket 连接异常，正在重试...');
      };

      ws.onclose = () => {
        connectedRef.current = false;
        prevStatusRef.current = 'idle';
        setConnected(false);
        setReconnecting(false);
        if (wsRef.current === ws) {
          reconnectTimer.current = setTimeout(() => {
            void connect(true);
          }, 1800);
        }
      };
    },
    [
      activeSelected.socket,
      activeSelected.window.id,
      config.localUrl,
      config.remoteUrl,
      config.token,
    ]
  );

  const handleManualReconnect = useCallback(() => {
    setReconnecting(true);
    setErrorMsg(null);
    void connect(true);
  }, [connect]);

  useEffect(() => {
    void connect(false);
    return () => {
      connectSeqRef.current += 1;
      connectedRef.current = false;
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      const ws = wsRef.current;
      wsRef.current = null;
      ws?.close();
    };
  }, [connect]);

  const sendWS = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify(payload));
  }, []);

  const handleSendText = useCallback(
    (text: string, submit: boolean) => {
      setScrollbackMode(false);
      setAgentFinishedBanner(false);
      sendWS({ type: 'send_text', text, submit });
      if (submit && text.trim().length > 0) {
        recordCommandHistory(text).catch(() => {});
      }
    },
    [sendWS]
  );

  const handleSendRawText = useCallback(
    (text: string) => {
      handleSendText(text, false);
    },
    [handleSendText]
  );

  useEffect(() => {
    return () => {
      if (imageToastTimerRef.current) {
        clearTimeout(imageToastTimerRef.current);
      }
    };
  }, []);

  const showImageToast = useCallback((text: string, isError: boolean) => {
    if (imageToastTimerRef.current) {
      clearTimeout(imageToastTimerRef.current);
    }
    setImageToast({ text, isError });
    imageToastTimerRef.current = setTimeout(() => {
      setImageToast(null);
      imageToastTimerRef.current = null;
    }, isError ? 3500 : 2200);
  }, []);

  const handleSendImage = useCallback(
    async (dataBase64: string, mimeType: string, caption: string, submit: boolean) => {
      setScrollbackMode(false);
      setAgentFinishedBanner(false);
      try {
        const res = await sendWindowImage(
          { ...configRef.current, url: activeUrlRef.current },
          activeSelected.socket,
          activeSelected.window.id,
          { dataBase64, mimeType, caption, submit }
        );
        const kb = Math.max(1, Math.round(res.bytes / 1024));
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        showImageToast(`图片已发送 (${kb} KB)`, false);
        if (submit && caption.trim().length > 0) {
          recordCommandHistory(caption).catch(() => {});
        }
      } catch (err) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        const msg = err instanceof Error ? err.message : '图片发送失败';
        showImageToast(msg, true);
        throw err;
      }
    },
    [activeSelected.socket, activeSelected.window.id, showImageToast]
  );

  const handleSendKey = useCallback(
    (key: string) => {
      setScrollbackMode(false);
      setAgentFinishedBanner(false);
      sendWS({ type: 'send_key', keys: [key] });
    },
    [sendWS]
  );

  const toggleScrollback = () => {
    if (!scrollbackMode) {
      setScrollbackMode(true);
      sendWS({ type: 'get_scrollback' });
    } else {
      setScrollbackMode(false);
    }
  };

  const handleToggleKeepAwake = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setKeepAwake((current) => {
      const next = !current;
      saveKeepAwake(next).catch(() => {});
      return next;
    });
  }, []);

  const handleToggleScrollControls = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setScrollControlsOpen((current) => !current);
  }, []);

  const handleDesktopScroll = useCallback(
    async (amount: 'home' | 'page_up' | 'page_down' | 'end') => {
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
    [activeSelected.socket, activeSelected.window.id, config.token, config.url]
  );

  const handleLoadFullScrollback = useCallback(async (): Promise<string | null> => {
    try {
      const base = (activeUrlRef.current || config.url).trim().replace(/\/+$/, '');
      const params = new URLSearchParams({
        socket: activeSelected.socket,
        id: String(activeSelected.window.id),
        extent: 'all',
      });
      const res = await fetch(`${base}/api/window/plain?${params.toString()}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${config.token}`,
        },
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { text?: string };
      return typeof data?.text === 'string' ? data.text : null;
    } catch {
      return null;
    }
  }, [activeSelected.socket, activeSelected.window.id, config.token, config.url]);

  const handleCycleTheme = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setTheme((current) => {
      const idx = TERMINAL_THEMES.findIndex((t) => t.id === current);
      const next = TERMINAL_THEMES[(idx + 1) % TERMINAL_THEMES.length].id;
      saveTerminalTheme(next).catch(() => {});
      return next;
    });
  }, []);

  const updateFontSize = useCallback((updater: (current: number) => number) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setFontSize((current) => {
      const next = Math.max(
        MIN_TERMINAL_FONT_SIZE,
        Math.min(MAX_TERMINAL_FONT_SIZE, updater(current))
      );
      if (next !== current) {
        saveTerminalFontSize(next).catch(() => {});
      }
      return next;
    });
  }, []);

  const handleCycleFontSizePreset = useCallback(() => {
    updateFontSize((current) => {
      const nextPreset = TERMINAL_FONT_SIZE_PRESETS.find((preset) => preset > current);
      return nextPreset ?? TERMINAL_FONT_SIZE_PRESETS[0];
    });
  }, [updateFontSize]);

  const approvalPromptKey = useMemo(() => {
    if (!connected || scrollbackMode) return null;
    return detectApprovalPromptKey(ansi);
  }, [ansi, connected, scrollbackMode]);

  const showApprovalStrip =
    approvalPromptKey !== null && approvalPromptKey !== dismissedApprovalKey;

  const handleApprovalAction = useCallback(
    (action: 'yes' | 'no' | 'enter' | 'escape') => {
      if (action === 'yes') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
        handleSendText('y', true);
      } else if (action === 'no') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        handleSendText('n', true);
      } else if (action === 'enter') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        handleSendKey('enter');
      } else {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        handleSendKey('escape');
      }
      if (approvalPromptKey) {
        setDismissedApprovalKey(approvalPromptKey);
      }
    },
    [approvalPromptKey, handleSendKey, handleSendText]
  );

  const handleDismissApproval = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    if (approvalPromptKey) {
      setDismissedApprovalKey(approvalPromptKey);
    }
  }, [approvalPromptKey]);

  const handleSelectWindow = useCallback(
    (next: SelectedWindow) => {
      setSwitcherOpen(false);
      if (
        next.socket === activeSelected.socket &&
        next.window.id === activeSelected.window.id
      ) {
        return;
      }
      setActiveSelected(next);
      onSelectWindow?.(next);
    },
    [activeSelected.socket, activeSelected.window.id, onSelectWindow]
  );

  const siblingWindowsRef = useRef<SelectedWindow[]>([]);
  const activeKeyRef = useRef({ socket: activeSelected.socket, id: activeSelected.window.id });
  activeKeyRef.current = { socket: activeSelected.socket, id: activeSelected.window.id };
  const handleSelectWindowRef = useRef(handleSelectWindow);
  handleSelectWindowRef.current = handleSelectWindow;

  useEffect(() => {
    let cancelled = false;
    const loadSiblings = async () => {
      try {
        const res = await fetchSessions({
          ...configRef.current,
          url: activeUrlRef.current,
        });
        if (cancelled) return;
        const flat: SelectedWindow[] = [];
        for (const inst of res.instances || []) {
          for (const osw of inst.os_windows) {
            for (const tab of osw.tabs) {
              for (const win of tab.windows) {
                flat.push({
                  socket: inst.socket,
                  instanceName: inst.name,
                  tabTitle: tab.title,
                  window: win,
                });
              }
            }
          }
        }
        siblingWindowsRef.current = flat;
      } catch {
        // ignore background sibling prefetch errors
      }
    };
    void loadSiblings();
    return () => {
      cancelled = true;
    };
  }, [config.url, config.token, activeSelected.socket, activeSelected.window.id]);

  const swipeTranslateX = useRef(new Animated.Value(0)).current;
  const [swipePreview, setSwipePreview] = useState<{
    direction: 'prev' | 'next';
    title: string;
    indexLabel: string;
  } | null>(null);
  const screenWidthRef = useRef(width);
  screenWidthRef.current = width;

  const inputSwipeResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_evt, gestureState) => {
        if (siblingWindowsRef.current.length < 2) return false;
        const absDx = Math.abs(gestureState.dx);
        const absDy = Math.abs(gestureState.dy);
        return absDx > 14 && absDx > absDy * 1.3;
      },
      onPanResponderMove: (_evt, gestureState) => {
        const list = siblingWindowsRef.current;
        if (list.length < 2) return;
        const cur = activeKeyRef.current;
        const idx = list.findIndex(
          (item) => item.socket === cur.socket && item.window.id === cur.id
        );
        if (idx < 0) return;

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
          (item) => item.socket === cur.socket && item.window.id === cur.id
        );
        const absDx = Math.abs(gestureState.dx);
        const absVx = Math.abs(gestureState.vx);
        const shouldSwitch = idx >= 0 && list.length >= 2 && (absDx >= 52 || absVx >= 0.45);
        const nextIdx = gestureState.dx < 0 ? idx + 1 : idx - 1;

        if (shouldSwitch && nextIdx >= 0 && nextIdx < list.length) {
          const nextWin = list[nextIdx];
          const slideOutTo = gestureState.dx < 0 ? -screenWidthRef.current * 0.32 : screenWidthRef.current * 0.32;
          const slideInFrom = gestureState.dx < 0 ? screenWidthRef.current * 0.22 : -screenWidthRef.current * 0.22;

          if (Platform.OS !== 'web') {
            Haptics.selectionAsync().catch(() => {});
          }
          Animated.timing(swipeTranslateX, {
            toValue: slideOutTo,
            duration: 95,
            useNativeDriver: true,
          }).start(() => {
            handleSelectWindowRef.current(nextWin);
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
    })
  ).current;

  const openRenameModal = () => {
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
        let message = `Failed to rename (HTTP ${res.status})`;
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
      setRenameError(err instanceof Error ? err.message : 'Rename failed');
    } finally {
      setRenaming(false);
    }
  };

  const statusLabel = !connected ? 'OFFLINE' : status === 'running' ? 'LIVE' : 'IDLE';
  const rootBackgroundColor =
    theme === 'kitty-sync' && kittyColors?.background
      ? kittyColors.background
      : palette.bg;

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
            style={[styles.backBtn, isLandscape && styles.backBtnLandscape]}
          >
            <Ionicons name="chevron-back" size={22} color={palette.text} />
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.7}
            onPress={openRenameModal}
            style={styles.titleBlock}
            accessibilityLabel="Rename window"
          >
            <View style={styles.titleRow}>
              <View
                style={[
                  styles.statusPill,
                  !connected
                    ? { backgroundColor: `${palette.danger}22`, borderColor: `${palette.danger}55` }
                    : status === 'running'
                      ? { backgroundColor: `${palette.success}26`, borderColor: `${palette.success}55` }
                      : { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                ]}
              >
                <View
                  style={[
                    styles.dot,
                    !connected
                      ? { backgroundColor: palette.danger }
                      : status === 'running'
                        ? { backgroundColor: palette.success }
                        : { backgroundColor: palette.textMuted },
                  ]}
                />
                <Text
                  style={[
                    styles.statusPillText,
                    !connected
                      ? { color: palette.danger }
                      : status === 'running'
                        ? { color: palette.success }
                        : { color: palette.textMuted },
                  ]}
                >
                  {statusLabel}
                </Text>
              </View>
              <Text style={[styles.title, { color: palette.text }]} numberOfLines={1}>
                {title || `Window #${activeSelected.window.id}`}
              </Text>
              <Ionicons name="pencil-outline" size={12} color={palette.textMuted} />
            </View>
            {!isLandscape && (
              <View style={styles.subtitleRow}>
                <View
                  style={[
                    styles.routeBadge,
                    currentRoute === 'lan'
                      ? { backgroundColor: `${palette.success}26`, borderColor: `${palette.success}55` }
                      : { backgroundColor: `${palette.accent}26`, borderColor: `${palette.accent}55` },
                  ]}
                >
                  <Text
                    style={[
                      styles.routeBadgeText,
                      currentRoute === 'lan'
                        ? { color: palette.success }
                        : { color: palette.accent },
                    ]}
                  >
                    {currentRoute === 'lan' ? 'LAN' : 'REMOTE'}
                  </Text>
                </View>
                <Text style={[styles.subtitle, { color: palette.textMuted }]} numberOfLines={1}>
                  {formatCwd(cwd)} · {cols}×{rows}
                </Text>
              </View>
            )}
          </TouchableOpacity>

          <View style={styles.controls}>
            <TouchableOpacity
              onPress={() => setSwitcherOpen(true)}
              style={[styles.ctrlBtn, { backgroundColor: palette.surfaceElevated }]}
              accessibilityLabel="Switch session"
            >
              <Ionicons name="layers-outline" size={15} color={palette.text} />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={handleCycleTheme}
              style={[styles.ctrlBtn, { backgroundColor: palette.surfaceElevated }]}
              accessibilityLabel={`Switch terminal theme (${theme})`}
            >
              <Ionicons name="color-palette-outline" size={15} color={palette.text} />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => updateFontSize((s) => s - 1)}
              style={[styles.ctrlBtn, { backgroundColor: palette.surfaceElevated }]}
              accessibilityLabel="Decrease font size"
            >
              <Text style={[styles.ctrlText, { color: palette.text }]}>A-</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={handleCycleFontSizePreset}
              style={[
                styles.fontSizeBadge,
                { backgroundColor: `${palette.accent}22`, borderColor: `${palette.accent}66` },
              ]}
              accessibilityLabel={`Cycle font size preset, current ${fontSize}`}
            >
              <Text style={[styles.fontSizeBadgeText, { color: palette.accent }]}>{fontSize}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => updateFontSize((s) => s + 1)}
              style={[styles.ctrlBtn, { backgroundColor: palette.surfaceElevated }]}
              accessibilityLabel="Increase font size"
            >
              <Text style={[styles.ctrlText, { color: palette.text }]}>A+</Text>
            </TouchableOpacity>
          </View>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.headerToolsRow}
        >
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => setTemplatesOpen(true)}
            style={[
              styles.toolBtn,
              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
            ]}
          >
            <Ionicons name="flash-outline" size={14} color={palette.text} />
            <Text style={[styles.toolBtnText, { color: palette.text }]}>Templates</Text>
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => setHistoryOpen(true)}
            style={[
              styles.toolBtn,
              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
            ]}
          >
            <Ionicons name="list-outline" size={14} color={palette.text} />
            <Text style={[styles.toolBtnText, { color: palette.text }]}>History</Text>
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => setReaderMode((v) => !v)}
            style={[
              styles.toolBtn,
              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              readerMode && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
            ]}
          >
            <Ionicons
              name="document-text-outline"
              size={14}
              color={readerMode ? palette.accent : palette.text}
            />
            <Text style={[styles.toolBtnText, { color: readerMode ? palette.accent : palette.text }]}>
              Reader
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={toggleScrollback}
            style={[
              styles.toolBtn,
              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              scrollbackMode && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
            ]}
          >
            <Ionicons
              name="time-outline"
              size={14}
              color={scrollbackMode ? palette.accent : palette.text}
            />
            <Text style={[styles.toolBtnText, { color: scrollbackMode ? palette.accent : palette.text }]}>
              Scrollback
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={handleToggleScrollControls}
            style={[
              styles.toolIconBtn,
              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              scrollControlsOpen && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
            ]}
            accessibilityLabel={
              scrollControlsOpen ? 'Hide desktop scroll controls' : 'Show desktop scroll controls'
            }
          >
            <Ionicons
              name="swap-vertical-outline"
              size={14}
              color={scrollControlsOpen ? palette.accent : palette.text}
            />
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={handleToggleKeepAwake}
            style={[
              styles.toolIconBtn,
              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              keepAwake && { backgroundColor: `${palette.warning}22`, borderColor: `${palette.warning}66` },
            ]}
            accessibilityLabel={keepAwake ? 'Disable keep screen awake' : 'Keep screen awake'}
          >
            <Ionicons
              name={keepAwake ? 'bulb' : 'bulb-outline'}
              size={14}
              color={keepAwake ? palette.warning : palette.text}
            />
          </TouchableOpacity>
        </ScrollView>
      </View>

      {(!connected || errorMsg) && (
        <View
          style={[
            styles.errorBar,
            { backgroundColor: `${palette.danger}22`, borderBottomColor: `${palette.danger}55` },
          ]}
        >
          <Text style={[styles.errorText, { color: palette.danger }]} numberOfLines={2}>
            {errorMsg || (reconnecting ? '正在重新连接...' : '连接已断开')}
          </Text>
          {!connected && (
            <TouchableOpacity
              onPress={handleManualReconnect}
              disabled={reconnecting}
              style={[
                styles.reconnectBtn,
                { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                reconnecting && styles.reconnectBtnDisabled,
              ]}
            >
              <Ionicons name="refresh" size={13} color={palette.text} />
              <Text style={[styles.reconnectBtnText, { color: palette.text }]}>
                {reconnecting ? '重连中' : '重连'}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {agentFinishedBanner && (
        <View
          style={[
            styles.idleAlertBanner,
            { backgroundColor: `${palette.success}26`, borderBottomColor: `${palette.success}55` },
          ]}
        >
          <View style={styles.idleAlertLeft}>
            <Ionicons name="checkmark-circle" size={16} color={palette.success} />
            <Text style={[styles.idleAlertText, { color: palette.success }]}>
              Agent finished — waiting for input
            </Text>
          </View>
          <TouchableOpacity
            onPress={() => setAgentFinishedBanner(false)}
            hitSlop={8}
            style={styles.idleAlertDismiss}
            accessibilityLabel="Dismiss notification"
          >
            <Ionicons name="close" size={15} color={palette.textMuted} />
          </TouchableOpacity>
        </View>
      )}

      {scrollbackMode && (
        <TouchableOpacity
          onPress={toggleScrollback}
          style={[styles.scrollbackBanner, { backgroundColor: `${palette.accent}33` }]}
        >
          <Text style={[styles.scrollbackText, { color: palette.accent }]}>
            正在查看历史滚屏（点击切回实时画面）
          </Text>
        </TouchableOpacity>
      )}

      <Animated.View style={{ flex: 1, transform: [{ translateX: swipeTranslateX }] }}>
        {readerMode ? (
          <PlainTextReader
            ansi={ansi}
            fontSize={fontSize}
            onClose={() => setReaderMode(false)}
            onLoadFullScrollback={handleLoadFullScrollback}
          />
        ) : (
          <View style={{ flex: 1 }}>
            <TerminalView
              ansi={ansi}
              cols={cols}
              rows={rows}
              fontSize={fontSize}
              scrollToBottom={scrollbackMode}
              theme={theme}
              customTheme={theme === 'kitty-sync' ? kittyColors : null}
            />
            {!ansi && (
              <View
                pointerEvents="none"
                style={[
                  StyleSheet.absoluteFill,
                  {
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor:
                      (theme === 'kitty-sync' && kittyColors?.background) || palette.bg,
                  },
                ]}
              >
                <KittyLoader
                  size="md"
                  eyeColor={(theme === 'kitty-sync' && kittyColors?.background) || palette.bg}
                  label={connected ? '正在读取终端画面...' : '正在连接 Kitty 终端...'}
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
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => handleApprovalAction('yes')}
              style={[
                styles.approvalBtn,
                { backgroundColor: `${palette.success}33`, borderColor: palette.success },
              ]}
              accessibilityLabel="Send yes and Enter"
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
              accessibilityLabel="Send no and Enter"
            >
              <Text style={[styles.approvalBtnText, { color: palette.danger }]}>
                ✗ No
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => handleApprovalAction('enter')}
              style={[
                styles.approvalBtn,
                { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
              ]}
              accessibilityLabel="Send Enter"
            >
              <Text style={[styles.approvalBtnText, { color: palette.accent }]}>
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

      {scrollControlsOpen && (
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

      {imageToast && (
        <View
          style={[
            styles.imageToastBanner,
            imageToast.isError
              ? { backgroundColor: `${palette.danger}22`, borderTopColor: `${palette.danger}55` }
              : { backgroundColor: `${palette.success}22`, borderTopColor: `${palette.success}55` },
          ]}
        >
          <Ionicons
            name={imageToast.isError ? 'alert-circle' : 'checkmark-circle'}
            size={14}
            color={imageToast.isError ? palette.danger : palette.success}
          />
          <Text
            style={[
              styles.imageToastText,
              { color: imageToast.isError ? palette.danger : palette.success },
            ]}
            numberOfLines={2}
          >
            {imageToast.text}
          </Text>
        </View>
      )}

      <ShortcutBar onSendKey={handleSendKey} onSendText={handleSendText} />
      <View {...inputSwipeResponder.panHandlers}>
        <PromptInputBar
          onSend={handleSendText}
          onSendRawText={handleSendRawText}
          onSendRawKey={handleSendKey}
          onSendImage={handleSendImage}
          disabled={!connected}
        />
      </View>

      <PromptTemplatesSheet
        visible={templatesOpen}
        onClose={() => setTemplatesOpen(false)}
        onSendTemplate={handleSendText}
        disabled={!connected}
      />

      <HistorySheet
        visible={historyOpen}
        onClose={() => setHistoryOpen(false)}
        onSelectCommand={handleSendText}
        disabled={!connected}
      />

      <SessionSwitcherSheet
        visible={switcherOpen}
        config={config}
        currentSocket={activeSelected.socket}
        currentWindowId={activeSelected.window.id}
        onClose={() => setSwitcherOpen(false)}
        onSelectWindow={handleSelectWindow}
      />

      <Modal
        visible={renameOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setRenameOpen(false)}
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
            <Text style={[styles.renameTitle, { color: palette.text }]}>Rename Window</Text>
            <TextInput
              value={renameValue}
              onChangeText={setRenameValue}
              placeholder="Enter window title..."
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
            <View style={styles.renameActions}>
              <TouchableOpacity
                onPress={() => setRenameOpen(false)}
                disabled={renaming}
                style={[
                  styles.renameCancelBtn,
                  { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                ]}
              >
                <Text style={[styles.renameCancelText, { color: palette.text }]}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleSaveRename}
                disabled={!renameValue.trim() || renaming}
                style={[
                  styles.renameSaveBtn,
                  { backgroundColor: palette.accent },
                  (!renameValue.trim() || renaming) && styles.renameSaveBtnDisabled,
                ]}
              >
                {renaming ? (
                  <ActivityIndicator size="small" color={palette.accentText} />
                ) : (
                  <Text style={[styles.renameSaveText, { color: palette.accentText }]}>Save</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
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
    height: 28,
    borderRadius: 6,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
    paddingHorizontal: 8,
  },
  toolIconBtn: {
    width: 30,
    height: 28,
    borderRadius: 6,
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
    fontSize: 11,
    fontWeight: '600',
  },
  toolBtnTextActive: {
    color: '#79c0ff',
  },
  backBtn: {
    width: 34,
    height: 34,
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
    gap: 6,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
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
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.5,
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
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
  },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 2,
  },
  routeBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 999,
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
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  routeBadgeTextLan: {
    color: '#34d399',
  },
  routeBadgeTextRemote: {
    color: '#58a6ff',
  },
  subtitle: {
    color: '#8b949e',
    fontSize: 11,
    flexShrink: 1,
  },
  controls: {
    flexDirection: 'row',
    gap: 4,
  },
  ctrlBtn: {
    height: 30,
    minWidth: 28,
    paddingHorizontal: 5,
    borderRadius: 6,
    backgroundColor: '#21262d',
    alignItems: 'center',
    justifyContent: 'center',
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
  renameActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
  renameCancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  renameCancelText: {
    color: '#c9d1d9',
    fontSize: 13,
    fontWeight: '600',
  },
  renameSaveBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#059669',
    minWidth: 68,
    alignItems: 'center',
  },
  renameSaveBtnDisabled: {
    opacity: 0.45,
  },
  renameSaveText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '700',
  },
});
