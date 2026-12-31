import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Animated,
  AppState,
  BackHandler,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import {
  broadcastToWindows,
  closeTab,
  closeWindow,
  fetchSessions,
  focusTab,
  focusWindow,
  formatCwd,
  getPrimaryProcessName,
  launchWindow,
  resolveBestEndpoint,
  sendWindowText,
  setWindowTitle,
} from '../lib/api';
import { getPinnedWindowsSync, loadPinnedWindows, savePinnedWindows } from '../lib/storage';
import { isTailnet } from '../lib/serverProfiles';
import {
  filterLaunchCommandHistory,
  findLaunchedWindow,
  getAvailableLaunchModes,
  getLaunchTarget,
  LAUNCH_MODES,
  pushLaunchCommandHistory,
  removeLaunchCommandHistory,
  type LaunchMode,
} from '../lib/sessionLaunch';
import {
  formatInstanceDisplayName,
  getBackendShortBadge,
  getInstanceCapabilities,
  isNonKittyBackend,
  shouldShowBackendBadge,
} from '../lib/backendCapabilities';
import {
  loadLaunchCommandHistory,
  recordLaunchCommandHistory,
  removeLaunchCommandHistoryItem,
} from '../lib/promptStore';
import { MONO_FONT, useAppTheme } from '../lib/appTheme';
import { draftKey, hasDraft, promptDrafts } from '../lib/promptDrafts';
import { useI18n } from '../lib/i18n';
import { getWindowTrackingKey, isWindowRunning } from '../lib/completionMonitor';
import { detectTerminalAgent, isDetectedAiAgent } from '../lib/agentDetect';
import { ButtonLoader } from '../components/ButtonLoader';
import { KittyLoader } from '../components/KittyLoader';
import { DialogActions } from '../components/DialogActions';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { dismissActiveFeedback } from '../lib/feedback';
import { ServerCard } from '../components/ServerCard';
import { StatusLed } from '../components/StatusLed';
import { RackAlertBanner } from '../components/RackAlertBanner';

let cachedDirectoryPicker: typeof import('../components/DirectoryPicker').DirectoryPicker | null = null;
function getDirectoryPicker() {
  if (!cachedDirectoryPicker) {
    cachedDirectoryPicker = (
      require('../components/DirectoryPicker') as typeof import('../components/DirectoryPicker')
    ).DirectoryPicker;
  }
  return cachedDirectoryPicker;
}

const AutoRefreshMeter = React.memo(function AutoRefreshMeter({
  enabled,
  autoRefresh,
  refreshing,
  onToggle,
  onPoll,
}: {
  enabled: boolean;
  autoRefresh: boolean;
  refreshing: boolean;
  onToggle: () => void;
  onPoll: () => void;
}) {
  const palette = useAppTheme();
  const [refreshTick, setRefreshTick] = useState(1);
  const onPollRef = useRef(onPoll);
  useLayoutEffect(() => {
    onPollRef.current = onPoll;
  }, [onPoll]);

  useEffect(() => {
    if (!enabled || !autoRefresh) {
      setRefreshTick(1);
      return;
    }
    let step = 1;
    let active = AppState.currentState === 'active';
    setRefreshTick(1);
    const timer = setInterval(() => {
      if (!active) return;
      step = step >= 5 ? 1 : step + 1;
      setRefreshTick(step);
      if (step === 5) {
        onPollRef.current();
      }
    }, 1000);
    const sub = AppState.addEventListener('change', (state) => {
      active = state === 'active';
      if (active) {
        step = 1;
        setRefreshTick(1);
        onPollRef.current();
      }
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [enabled, autoRefresh]);

  return (
    <TouchableOpacity
      activeOpacity={0.75}
      onPress={() => {
        if (Platform.OS !== 'web') {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        }
        setRefreshTick(1);
        onToggle();
      }}
      style={[
        styles.pollMeterBtn,
        {
          backgroundColor: palette.recessed,
          borderColor: autoRefresh ? `${palette.success}66` : palette.border,
          borderTopColor: palette.bezelDark,
          borderBottomColor: palette.bezelLight,
        },
      ]}
      accessibilityLabel={
        autoRefresh ? 'Pause 5s auto-refresh' : 'Enable 5s auto-refresh'
      }
    >
      <Text
        style={[
          styles.pollMeterLabel,
          { color: autoRefresh ? palette.success : palette.textMuted },
        ]}
      >
        {autoRefresh ? '5S' : 'HOLD'}
      </Text>
      <View
        style={[
          styles.pollMeterDivider,
          { backgroundColor: palette.hairline },
        ]}
      />
      <View style={styles.pollMeterBars}>
        {[1, 2, 3, 4, 5].map((idx) => {
          const lit = autoRefresh && refreshTick >= idx;
          const isPeak = idx === 5 && (lit || refreshing);
          const barColor = !autoRefresh
            ? palette.ledOff
            : isPeak
              ? palette.accent
              : lit
                ? palette.success
                : palette.ledOff;
          return (
            <View
              key={idx}
              style={[
                styles.pollMeterSeg,
                { backgroundColor: barColor },
                lit && {
                  shadowColor: barColor,
                  shadowOpacity: 0.85,
                  shadowRadius: 3,
                  shadowOffset: { width: 0, height: 0 },
                },
              ]}
            />
          );
        })}
      </View>
    </TouchableOpacity>
  );
});
import type { Context as PreviewContext } from '../lib/preview/client';
import type {
  HomeLayoutMode,
  KittyInstance,
  KittyOSWindow,
  KittyTab,
  KittyWindow,
  RouteType,
  SelectedWindow,
  ServerConfig,
  ServerProfile,
  SessionDisplayMode,
} from '../types/kitty';

interface SessionsScreenProps {
  config: ServerConfig | null;
  resolvingRoute?: boolean;
  activeRoute?: RouteType | null;
  activeLatencyMs?: number | null;
  onRouteResolved?: (url: string, route: RouteType, latencyMs?: number | null) => void;
  profiles: ServerProfile[];
  activeProfile: ServerProfile | null;
  onSwitchProfile: (profileId: string) => Promise<void>;
  homeLayout: HomeLayoutMode;
  displayMode: SessionDisplayMode;
  onChangeDisplayMode: (mode: SessionDisplayMode) => void;
  selectedOsWindowKey?: string | null;
  onSelectOsWindowKey?: (key: string | null) => void;
  onSessionsSnapshot?: (instances: KittyInstance[]) => void;
  onSelectWindow: (selected: SelectedWindow, initialCommand?: string) => void;
  onOpenSettings: () => void;
}

interface OsWindowTabItem {
  key: string;
  socket: string;
  instanceName: string;
  inst: KittyInstance;
  osWindow: KittyOSWindow;
  filteredOsWindow: KittyOSWindow | null;
  label: string;
  tabCount: number;
  windowCount: number;
  matchingWindowCount: number;
  hasRunning: boolean;
}

type FilterMode = 'all' | 'pinned' | 'ai' | 'running' | 'drafts';

function getWindowKey(socket: string, windowId: number): string {
  return getWindowTrackingKey(socket, windowId);
}

function getWindowBadge(win: KittyWindow): { label: string; isRunning: boolean; isAI: boolean } {
  const proc = getPrimaryProcessName(win.foreground_processes, win.cmdline);
  const ps = win.program_status?.find((entry) => entry?.app) ?? win.program_status?.[0];
  const detected = detectTerminalAgent({
    programStatus: win.program_status,
    foregroundProcesses: win.foreground_processes,
    cmdline: win.cmdline,
    title: win.title,
  });
  const isAI = isDetectedAiAgent(detected);
  const app = ps?.app || (isAI ? detected : proc);
  const isRunning = isWindowRunning(win);
  return { label: app, isRunning, isAI };
}

export function SessionsScreen({
  config,
  resolvingRoute = false,
  activeRoute,
  activeLatencyMs,
  onRouteResolved,
  profiles,
  activeProfile,
  onSwitchProfile,
  homeLayout,
  displayMode,
  onChangeDisplayMode,
  selectedOsWindowKey: controlledOsWindowKey,
  onSelectOsWindowKey,
  onSessionsSnapshot,
  onSelectWindow,
  onOpenSettings,
}: SessionsScreenProps) {
  const palette = useAppTheme();
  const { t } = useI18n();
  const drafts = useSyncExternalStore(promptDrafts.subscribe, promptDrafts.snapshot);
  const profileId = activeProfile?.id ?? '';
  const hasWindowDraft = useCallback(
    (socket: string, win: KittyWindow) => hasDraft(drafts.get(draftKey(profileId, socket, win))),
    [drafts, profileId]
  );
  const [instances, setInstances] = useState<KittyInstance[]>([]);
  const [loading, setLoading] = useState(Boolean(config));
  const [fetchedOnce, setFetchedOnce] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const inFlightRef = useRef(false);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(false);

  // Pinned windows state (`${socket}::${windowId}`)
  const [pinnedKeys, setPinnedKeys] = useState<string[]>(() => getPinnedWindowsSync());
  const pinnedSet = useMemo(() => new Set(pinnedKeys), [pinnedKeys]);
  const onSessionsSnapshotRef = useRef(onSessionsSnapshot);
  useLayoutEffect(() => {
    onSessionsSnapshotRef.current = onSessionsSnapshot;
  }, [onSessionsSnapshot]);

  // Search & Filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);

  // Selected OS Window tab key for `tabs` home layout (supports controlled state across screen mounts)
  const [internalOsWindowKey, setInternalOsWindowKey] = useState<string | null>(null);
  const selectedOsWindowKey =
    controlledOsWindowKey !== undefined ? controlledOsWindowKey : internalOsWindowKey;
  const setSelectedOsWindowKey = useCallback(
    (key: string | null) => {
      if (onSelectOsWindowKey) {
        onSelectOsWindowKey(key);
      } else {
        setInternalOsWindowKey(key);
      }
    },
    [onSelectOsWindowKey]
  );

  // Profile quick-switcher modal
  const [switcherOpen, setSwitcherOpen] = useState(false);

  // Multi-select & broadcast mode state
  const [selectMode, setSelectMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const [broadcastText, setBroadcastText] = useState('');
  const [broadcasting, setBroadcasting] = useState(false);

  // Custom Launch modal state
  const [launchTarget, setLaunchTarget] = useState<ReturnType<typeof getLaunchTarget> | null>(null);
  const [launchMode, setLaunchMode] = useState<LaunchMode>('tab');
  const [launchTitle, setLaunchTitle] = useState('');
  const [launchCwd, setLaunchCwd] = useState('');
  const [launchCommand, setLaunchCommand] = useState('');
  const [launchCommandHistory, setLaunchCommandHistory] = useState<string[]>([]);
  const [launching, setLaunching] = useState(false);

  const availableLaunchModes = useMemo(
    () => (launchTarget ? getAvailableLaunchModes(launchTarget.capabilities) : LAUNCH_MODES),
    [launchTarget]
  );

  const showBackendBadges = useMemo(
    () => shouldShowBackendBadge(instances),
    [instances]
  );

  const launchCommandCandidates = useMemo(
    () => filterLaunchCommandHistory(launchCommandHistory, launchCommand),
    [launchCommandHistory, launchCommand]
  );

  const launchPreviewCtx = useMemo<PreviewContext | null>(() => {
    if (!config || !launchTarget?.sourceWindowId || !launchTarget.sourceWindowPid) return null;
    return {
      base: config.url.replace(/\/+$/, ''),
      token: config.token,
      socket: launchTarget.socket,
      id: launchTarget.sourceWindowId,
      pid: launchTarget.sourceWindowPid,
      cwd: launchTarget.cwd,
    };
  }, [config, launchTarget]);

  // Rename Window modal state
  const [renameTarget, setRenameTarget] = useState<{
    socket: string;
    id: number;
  } | null>(null);
  const [renameText, setRenameText] = useState('');
  const [renaming, setRenaming] = useState(false);

  // Per-window busy key for focus/close actions
  const [busyWindowKey, setBusyWindowKey] = useState<string | null>(null);

  const exitSelectMode = useCallback(() => {
    setSelectMode(false);
    setSelectedKeys([]);
    setBroadcastText('');
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (dismissActiveFeedback()) {
        return true;
      }
      if (selectMode) {
        exitSelectMode();
        return true;
      }
      if (switcherOpen) {
        setSwitcherOpen(false);
        return true;
      }
      if (filterMenuOpen) {
        setFilterMenuOpen(false);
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
  }, [selectMode, exitSelectMode, switcherOpen, filterMenuOpen, launchTarget, renameTarget, searchQuery, filterMode]);

  const launchHistoryLoadedRef = useRef(false);

  useEffect(() => {
    loadPinnedWindows()
      .then((keys) => setPinnedKeys(keys))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (launchTarget === null || launchHistoryLoadedRef.current) return;
    launchHistoryLoadedRef.current = true;
    loadLaunchCommandHistory()
      .then((items) => setLaunchCommandHistory(items))
      .catch(() => {});
  }, [launchTarget]);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 2200);
  }, []);

  const togglePin = useCallback((socket: string, windowId: number) => {
    const key = getWindowKey(socket, windowId);
    if (Platform.OS !== 'web') {
      Haptics.selectionAsync().catch(() => {});
    }
    setPinnedKeys((prev) => {
      const exists = prev.includes(key);
      const next = exists ? prev.filter((k) => k !== key) : [key, ...prev];
      void savePinnedWindows(next).catch(() => {});
      return next;
    });
  }, []);

  const fetchWindows = useCallback(
    async (isRefresh = false, silent = false) => {
      if (!config || !mountedRef.current || (silent && inFlightRef.current)) return;
      const requestId = ++requestIdRef.current;
      inFlightRef.current = true;
      try {
        let targetConfig = config;
        if (isRefresh) {
          const resolved = await resolveBestEndpoint(config);
          if (requestId !== requestIdRef.current) return;
          onRouteResolved?.(resolved.url, resolved.route, resolved.latencyMs ?? null);
          targetConfig = { ...config, url: resolved.url };
        }
        let res;
        try {
          res = await fetchSessions(targetConfig);
        } catch (firstErr) {
          if (!isRefresh && (config.localUrls?.length || config.localUrl || config.remoteUrl)) {
            const resolved = await resolveBestEndpoint(config);
            if (requestId !== requestIdRef.current) return;
            if (resolved.url !== targetConfig.url) {
              onRouteResolved?.(resolved.url, resolved.route, resolved.latencyMs ?? null);
              res = await fetchSessions({ ...config, url: resolved.url });
            } else {
              throw firstErr;
            }
          } else {
            throw firstErr;
          }
        }
        if (requestId !== requestIdRef.current) return;
        const nextInstances = res.instances || [];
        setInstances(nextInstances);
        onSessionsSnapshotRef.current?.(nextInstances);
        setError(null);
      } catch (err) {
        if (!silent && requestId === requestIdRef.current) {
          setError(err instanceof Error ? err.message : t('sessions.errConnect'));
        }
      } finally {
        if (requestId === requestIdRef.current) {
          inFlightRef.current = false;
          setFetchedOnce(true);
          if (!silent) {
            setLoading(false);
            setRefreshing(false);
          }
        }
      }
    },
    [config, onRouteResolved, t]
  );

  // SessionsScreen is keyed by profile in App. A route change within the same
  // profile should keep the current list and the user's selection visible.
  const load = useCallback((isRefresh: boolean) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    return fetchWindows(isRefresh);
  }, [fetchWindows]);

  const handleToggleAutoRefresh = useCallback(() => {
    setAutoRefresh((prev) => !prev);
  }, []);

  const handleSilentPoll = useCallback(() => {
    void fetchWindows(false, true);
  }, [fetchWindows]);

  useEffect(() => {
    mountedRef.current = true;
    if (config) {
      void fetchWindows();
    }
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
      inFlightRef.current = false;
    };
  }, [config, fetchWindows]);

  const counts = useMemo(() => {
    let all = 0;
    let pinned = 0;
    let drafts = 0;
    let ai = 0;
    let running = 0;
    for (const inst of instances) {
      for (const osw of inst.os_windows) {
        for (const tab of osw.tabs) {
          for (const win of tab.windows) {
            all += 1;
            if (hasWindowDraft(inst.socket, win)) drafts += 1;
            if (pinnedSet.has(getWindowKey(inst.socket, win.id))) pinned += 1;
            const b = getWindowBadge(win);
            if (b.isAI) ai += 1;
            if (b.isRunning) running += 1;
          }
        }
      }
    }
    return { all, pinned, drafts, ai, running };
  }, [instances, pinnedSet, hasWindowDraft]);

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
                  if (filterMode === 'pinned' && !pinnedSet.has(getWindowKey(inst.socket, win.id))) {
                    return false;
                  }
                  if (filterMode === 'drafts' && !hasWindowDraft(inst.socket, win)) return false;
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
  }, [instances, searchQuery, filterMode, pinnedSet, hasWindowDraft]);

  const pinnedEntries = useMemo(() => {
    const entries: { inst: KittyInstance; tab: KittyTab; win: KittyWindow; key: string }[] = [];
    for (const inst of filteredInstances) {
      for (const osw of inst.os_windows) {
        for (const tab of osw.tabs) {
          for (const win of tab.windows) {
            const key = getWindowKey(inst.socket, win.id);
            if (pinnedSet.has(key)) {
              entries.push({ inst, tab, win, key });
            }
          }
        }
      }
    }
    const order = new Map<string, number>();
    pinnedKeys.forEach((k, idx) => order.set(k, idx));
    entries.sort((a, b) => (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0));
    return entries;
  }, [filteredInstances, pinnedSet, pinnedKeys]);

  const unpinnedInstances = useMemo(() => {
    if (filterMode === 'pinned') return [];
    const q = searchQuery.trim().toLowerCase();
    const isFiltering = q.length > 0 || filterMode !== 'all';

    return filteredInstances
      .map((inst) => {
        const os_windows = inst.os_windows
          .map((osw) => {
            const tabs = osw.tabs
              .map((tab) => {
                const windows = tab.windows.filter(
                  (win) => !pinnedSet.has(getWindowKey(inst.socket, win.id))
                );
                return { ...tab, windows };
              })
              .filter((tab) => tab.windows.length > 0);
            return { ...osw, tabs };
          })
          .filter((osw) => osw.tabs.length > 0);
        return { ...inst, os_windows };
      })
      .filter((inst) => !isFiltering || inst.os_windows.length > 0);
  }, [filteredInstances, filterMode, searchQuery, pinnedSet]);

  const hasVisibleWindows = useMemo(
    () =>
      pinnedEntries.length > 0 ||
      unpinnedInstances.some((inst) =>
        inst.os_windows.some((osw) => osw.tabs.some((tab) => tab.windows.length > 0))
      ),
    [pinnedEntries, unpinnedInstances]
  );

  const allWindowTargetMap = useMemo(() => {
    const map = new Map<string, { socket: string; id: number }>();
    for (const inst of instances) {
      for (const osw of inst.os_windows) {
        for (const tab of osw.tabs) {
          for (const win of tab.windows) {
            map.set(getWindowKey(inst.socket, win.id), { socket: inst.socket, id: win.id });
          }
        }
      }
    }
    return map;
  }, [instances]);

  const osWindowItems = useMemo<OsWindowTabItem[]>(() => {
    const filteredMap = new Map<string, KittyOSWindow>();
    for (const inst of filteredInstances) {
      for (const osw of inst.os_windows) {
        filteredMap.set(`${inst.socket}::osw-${osw.id}`, osw);
      }
    }

    const items: OsWindowTabItem[] = [];
    const multiInstance = instances.length > 1;
    for (const inst of instances) {
      const multiOsWindows = inst.os_windows.length > 1;
      inst.os_windows.forEach((osw, idx) => {
        const key = `${inst.socket}::osw-${osw.id}`;
        const filteredOsWindow = filteredMap.get(key) ?? null;
        let windowCount = 0;
        let hasRunning = false;
        for (const tab of osw.tabs) {
          for (const win of tab.windows) {
            windowCount += 1;
            if (getWindowBadge(win).isRunning) {
              hasRunning = true;
            }
          }
        }
        let matchingWindowCount = 0;
        if (filteredOsWindow) {
          for (const tab of filteredOsWindow.tabs) {
            matchingWindowCount += tab.windows.length;
          }
        }
        const displayInstanceName = formatInstanceDisplayName(
          inst.socket,
          inst.backend,
          inst.name
        );
        const label = !multiInstance
          ? (isNonKittyBackend(inst) && multiOsWindows
            ? `${displayInstanceName} · S${idx + 1}`
            : !isNonKittyBackend(inst)
              ? `Window ${idx + 1}`
              : displayInstanceName)
          : multiOsWindows
            ? `${displayInstanceName} · W${idx + 1}`
            : displayInstanceName;

        items.push({
          key,
          socket: inst.socket,
          instanceName: displayInstanceName,
          inst,
          osWindow: osw,
          filteredOsWindow,
          label,
          tabCount: osw.tabs.length,
          windowCount,
          matchingWindowCount,
          hasRunning,
        });
      });
    }
    return items;
  }, [instances, filteredInstances]);

  const activeOsWindow = useMemo<OsWindowTabItem | null>(() => {
    if (osWindowItems.length === 0) return null;
    if (selectedOsWindowKey) {
      const found = osWindowItems.find((item) => item.key === selectedOsWindowKey);
      if (found) return found;
    }
    return osWindowItems[0];
  }, [osWindowItems, selectedOsWindowKey]);

  const { width: windowWidth, fontScale } = useWindowDimensions();
  const compactToolbar = windowWidth < 380 * fontScale;
  const pageWidth = Math.max(1, windowWidth);
  const osTabBarScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const osPagerRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const osTabLayoutsRef = useRef<Record<string, { x: number; width: number }>>({});
  const osTabBarWidthRef = useRef<number>(0);
  const pagerDragStartIdxRef = useRef<number>(0);
  const syncedPagerTargetRef = useRef<string | null>(null);
  const pagerContentWidthRef = useRef<number>(0);

  // Only a pull gesture should expand the refresh banner.
  const [pullHeight] = useState(() => new Animated.Value(0));
  const [pullState, setPullState] = useState<'idle' | 'pulling' | 'ready' | 'refreshing'>('idle');
  const pullStateRef = useRef<'idle' | 'pulling' | 'ready' | 'refreshing'>('idle');
  const scrollOffsetYRef = useRef<number>(0);
  const pullTouchStartRef = useRef<{ x: number; y: number } | null>(null);
  const pullReadyHapticRef = useRef<boolean>(false);

  const setPullStateSynced = useCallback((next: 'idle' | 'pulling' | 'ready' | 'refreshing') => {
    pullStateRef.current = next;
    setPullState(next);
  }, []);

  useEffect(() => {
    if (!refreshing && pullStateRef.current === 'refreshing') {
      Animated.timing(pullHeight, {
        toValue: 0,
        duration: 220,
        useNativeDriver: false,
      }).start(() => {
        setPullStateSynced('idle');
      });
    }
  }, [refreshing, pullHeight, setPullStateSynced]);

  const handlePullTouchStart = useCallback((e: { nativeEvent: { pageX: number; pageY: number } }) => {
    pullTouchStartRef.current = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY };
    pullReadyHapticRef.current = false;
  }, []);

  const handlePullTouchMove = useCallback(
    (e: { nativeEvent: { pageX: number; pageY: number } }) => {
      if (refreshing || !pullTouchStartRef.current) return;
      if (scrollOffsetYRef.current > 2) return;
      const dy = e.nativeEvent.pageY - pullTouchStartRef.current.y;
      const dx = Math.abs(e.nativeEvent.pageX - pullTouchStartRef.current.x);
      if (dy > 10 && dy > dx * 1.35) {
        const visual = Math.min(76, (dy - 10) * 0.5);
        pullHeight.setValue(visual);
        if (visual >= 46) {
          if (!pullReadyHapticRef.current) {
            pullReadyHapticRef.current = true;
            if (Platform.OS !== 'web') {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
            }
          }
          if (pullStateRef.current !== 'ready') setPullStateSynced('ready');
        } else if (pullStateRef.current !== 'pulling') {
          setPullStateSynced('pulling');
        }
      }
    },
    [refreshing, pullHeight, setPullStateSynced]
  );

  const handlePullTouchEnd = useCallback(() => {
    pullTouchStartRef.current = null;
    if (refreshing) return;
    if (pullStateRef.current === 'ready') {
      setPullStateSynced('refreshing');
      Animated.timing(pullHeight, {
        toValue: 54,
        duration: 140,
        useNativeDriver: false,
      }).start();
      void load(true);
    } else if (pullStateRef.current !== 'idle') {
      Animated.timing(pullHeight, {
        toValue: 0,
        duration: 180,
        useNativeDriver: false,
      }).start(() => {
        setPullStateSynced('idle');
      });
    }
  }, [refreshing, pullHeight, load, setPullStateSynced]);

  const selectOsWindowByKey = useCallback(
    (key: string, animatePager = true) => {
      setSelectedOsWindowKey(key);
      const idx = osWindowItems.findIndex((item) => item.key === key);
      if (idx >= 0 && osPagerRef.current) {
        syncedPagerTargetRef.current = `${key}@${pageWidth}@${idx}`;
        osPagerRef.current.scrollTo({ x: idx * pageWidth, animated: animatePager });
      }
    },
    [osWindowItems, pageWidth, setSelectedOsWindowKey]
  );

  const syncPagerToActiveOsWindow = useCallback(
    (force = false) => {
      if (homeLayout !== 'tabs' || filterMode === 'pinned' || !activeOsWindow?.key) return;
      const idx = osWindowItems.findIndex((item) => item.key === activeOsWindow.key);
      if (idx < 0 || !osPagerRef.current) return;
      const targetSig = `${activeOsWindow.key}@${pageWidth}@${idx}`;
      if (!force && syncedPagerTargetRef.current === targetSig) return;
      const requiredWidth = (idx + 1) * pageWidth;
      if (pagerContentWidthRef.current > 0 && pagerContentWidthRef.current < requiredWidth - 2) {
        return;
      }
      syncedPagerTargetRef.current = targetSig;
      osPagerRef.current.scrollTo({ x: idx * pageWidth, animated: false });
    },
    [homeLayout, filterMode, activeOsWindow, osWindowItems, pageWidth]
  );

  useEffect(() => {
    if (homeLayout !== 'tabs' || !activeOsWindow?.key) return;
    const layout = osTabLayoutsRef.current[activeOsWindow.key];
    if (!layout || !osTabBarScrollRef.current) return;
    const barWidth = osTabBarWidthRef.current;
    const targetX =
      barWidth > 0 ? Math.max(0, layout.x - (barWidth - layout.width) / 2) : Math.max(0, layout.x - 16);
    osTabBarScrollRef.current.scrollTo({ x: targetX, animated: true });
  }, [homeLayout, activeOsWindow?.key]);

  useEffect(() => {
    const pagerVisible =
      homeLayout === 'tabs' &&
      filterMode !== 'pinned' &&
      osWindowItems.length > 0 &&
      instances.length > 0;
    if (!pagerVisible) {
      syncedPagerTargetRef.current = null;
      pagerContentWidthRef.current = 0;
      return;
    }
    const raf = requestAnimationFrame(() => {
      syncPagerToActiveOsWindow(false);
    });
    return () => cancelAnimationFrame(raf);
  }, [homeLayout, filterMode, osWindowItems.length, instances.length, syncPagerToActiveOsWindow]);

  const isFilteringActive = searchQuery.trim().length > 0 || filterMode !== 'all';

  const visibleWindowKeys = useMemo(() => {
    const seen = new Set<string>();
    const keys: string[] = [];
    const pushKey = (k: string) => {
      if (!seen.has(k)) {
        seen.add(k);
        keys.push(k);
      }
    };

    if (homeLayout === 'tabs') {
      if (filterMode === 'pinned') {
        for (const entry of pinnedEntries) {
          pushKey(entry.key);
        }
        return keys;
      }
      if (activeOsWindow?.filteredOsWindow) {
        for (const tab of activeOsWindow.filteredOsWindow.tabs) {
          for (const win of tab.windows) {
            pushKey(getWindowKey(activeOsWindow.socket, win.id));
          }
        }
      }
      return keys;
    }

    for (const entry of pinnedEntries) {
      pushKey(entry.key);
    }
    for (const inst of unpinnedInstances) {
      for (const osw of inst.os_windows) {
        for (const tab of osw.tabs) {
          for (const win of tab.windows) {
            pushKey(getWindowKey(inst.socket, win.id));
          }
        }
      }
    }
    return keys;
  }, [homeLayout, filterMode, pinnedEntries, activeOsWindow, unpinnedInstances]);

  const selectedTargets = useMemo(() => {
    const targets: { socket: string; id: number }[] = [];
    for (const key of selectedKeys) {
      const target = allWindowTargetMap.get(key);
      if (target) targets.push(target);
    }
    return targets;
  }, [selectedKeys, allWindowTargetMap]);

  const allVisibleSelected =
    visibleWindowKeys.length > 0 && visibleWindowKeys.every((k) => selectedSet.has(k));

  const toggleSelectMode = useCallback(() => {
    if (Platform.OS !== 'web') {
      Haptics.selectionAsync().catch(() => {});
    }
    setSelectMode((prev) => {
      if (prev) {
        setSelectedKeys([]);
        setBroadcastText('');
      }
      return !prev;
    });
  }, []);

  const toggleSelectWindow = useCallback((socket: string, windowId: number) => {
    const key = getWindowKey(socket, windowId);
    if (Platform.OS !== 'web') {
      Haptics.selectionAsync().catch(() => {});
    }
    setSelectedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  }, []);

  const handleToggleSelectAll = useCallback(() => {
    if (Platform.OS !== 'web') {
      Haptics.selectionAsync().catch(() => {});
    }
    if (allVisibleSelected) {
      setSelectedKeys([]);
    } else {
      setSelectedKeys(visibleWindowKeys);
    }
  }, [allVisibleSelected, visibleWindowKeys]);

  const handleBroadcast = useCallback(
    async (opts: { text?: string; keys?: string[]; submit?: boolean }) => {
      if (!config || broadcasting || selectedTargets.length === 0) return;
      setBroadcasting(true);
      setError(null);
      try {
        const res = await broadcastToWindows(config, selectedTargets, opts);
        const total = res.results?.length ?? selectedTargets.length;
        const okCount = res.results?.filter((r) => r.ok).length ?? (res.ok ? total : 0);
        if (Platform.OS !== 'web') {
          Haptics.notificationAsync(
            okCount > 0
              ? Haptics.NotificationFeedbackType.Success
              : Haptics.NotificationFeedbackType.Error
          ).catch(() => {});
        }
        if (opts.text !== undefined) {
          setBroadcastText('');
        }
        showNotice(`Sent to ${okCount}/${total} sessions`);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('sessions.errBroadcast'));
      } finally {
        setBroadcasting(false);
      }
    },
    [config, broadcasting, selectedTargets, showNotice, t]
  );

  const openLaunchDialog = (inst: KittyInstance, selected?: KittyOSWindow) => {
    // Classic groups omit pinned and filtered panes, including the active one.
    const original = instances.find((item) => item.socket === inst.socket) ?? inst;
    const target = getLaunchTarget(original, selected);
    const modes = getAvailableLaunchModes(target.capabilities);
    setLaunchTarget(target);
    setLaunchMode(modes[0]?.id ?? 'window');
    setLaunchTitle('');
    setLaunchCwd(target.cwd);
    setLaunchCommand('');
  };

  const handleConfirmLaunch = async () => {
    if (!config || !launchTarget || launching) return;
    setLaunching(true);
    setError(null);
    try {
      const modes = getAvailableLaunchModes(launchTarget.capabilities);
      const modeConfig = modes.find((m) => m.id === launchMode) ?? modes[0] ?? LAUNCH_MODES[0];
      const initialCmd = launchCommand.trim();
      const { id = 0 } = await launchWindow(config, launchTarget.socket, {
        sourceWindowId: launchTarget.sourceWindowId,
        type: modeConfig.type,
        location: modeConfig.location,
        title: launchTitle.trim() || undefined,
        cwd: launchCwd.trim() || undefined,
      });
      if (initialCmd) {
        if (mountedRef.current) {
          setLaunchCommandHistory((prev) => pushLaunchCommandHistory(prev, initialCmd));
        }
        void recordLaunchCommandHistory(initialCmd).catch(() => {});
      }
      if (!mountedRef.current) return;
      // Get the real shell PID for drafts without waiting for every pane's preview.
      const sessions = id > 0
        ? await fetchSessions(config, { preview: false }).catch(() => null)
        : null;
      if (!mountedRef.current) return;
      setLaunchTarget(null);
      const created = findLaunchedWindow(sessions?.instances ?? [], launchTarget.socket, id);
      if (created) {
        onSelectWindow(created, initialCmd || undefined);
        return;
      }
      if (initialCmd && id > 0) {
        void sendWindowText(config, launchTarget.socket, id, initialCmd, true).catch(() => {});
      }
      // The launch succeeded even if the bridge couldn't identify the new pane.
      showNotice(t(modeConfig.noticeKey));
      void load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('sessions.errLaunch'));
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
      showNotice(t('sessions.noticeFocusWin', { title: win.title || `Window #${win.id}` }));
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('sessions.errFocusWin'));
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
      showNotice(t('sessions.noticeRenamed'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('sessions.errRename'));
    } finally {
      setRenaming(false);
    }
  };

  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const handleCloseWindow = (socket: string, win: KittyWindow, fallbackTitle: string) => {
    if (!config || busyWindowKey) return;
    const displayTitle = win.title || fallbackTitle || `Window #${win.id}`;
    setConfirmState({
      title: t('sessions.closeWindowTitle'),
      message: t('sessions.closeWindowMsg', { title: displayTitle }),
      onConfirm: async () => {
        const key = `${socket}-${win.id}`;
        setBusyWindowKey(key);
        setError(null);
        try {
          await closeWindow(config, socket, win.id);
          promptDrafts.discard(draftKey(profileId, socket, win));
          showNotice(t('sessions.noticeClosedWin', { title: displayTitle }));
          await load(true);
        } catch (err) {
          setError(err instanceof Error ? err.message : t('sessions.errCloseWin'));
        } finally {
          setBusyWindowKey(null);
        }
      },
    });
  };

  const handleFocusTab = async (socket: string, tab: KittyTab) => {
    if (!config || busyWindowKey) return;
    const key = `${socket}-tab-${tab.id}`;
    setBusyWindowKey(key);
    setError(null);
    try {
      await focusTab(config, socket, tab.id);
      showNotice(t('sessions.noticeFocusTab', { title: tab.title || `Tab #${tab.id}` }));
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('sessions.errFocusTab'));
    } finally {
      setBusyWindowKey(null);
    }
  };

  const handleCloseTab = (socket: string, tab: KittyTab) => {
    if (!config || busyWindowKey) return;
    const displayTitle = tab.title || `Tab #${tab.id}`;
    setConfirmState({
      title: t('sessions.closeTabTitle'),
      message: t('sessions.closeTabMsg', { title: displayTitle }),
      onConfirm: async () => {
        const key = `${socket}-tab-${tab.id}`;
        setBusyWindowKey(key);
        setError(null);
        try {
          await closeTab(config, socket, tab.id);
          for (const win of tab.windows) promptDrafts.discard(draftKey(profileId, socket, win));
          showNotice(t('sessions.noticeClosedTab', { title: displayTitle }));
          await load(true);
        } catch (err) {
          setError(err instanceof Error ? err.message : t('sessions.errCloseTab'));
        } finally {
          setBusyWindowKey(null);
        }
      },
    });
  };

  const handleToggleDisplayMode = useCallback(() => {
    if (Platform.OS !== 'web') {
      Haptics.selectionAsync().catch(() => {});
    }
    onChangeDisplayMode(displayMode === 'list' ? 'grid' : 'list');
  }, [displayMode, onChangeDisplayMode]);

  const canQuickSwitch = profiles.length > 1;

  const renderWindowCard = (
    inst: KittyInstance,
    tab: KittyTab,
    win: KittyWindow,
    showInstanceTag = false,
    showTabBadge = false
  ) => {
    const badge = getWindowBadge(win);
    const caps = getInstanceCapabilities(inst);
    const displayInstanceName = formatInstanceDisplayName(inst.socket, inst.backend, inst.name);
    const winKey = getWindowKey(inst.socket, win.id);
    const busyKey = `${inst.socket}-${win.id}`;
    const isBusy = busyWindowKey === busyKey;
    const isPinned = pinnedSet.has(winKey);
    const isSelected = selectedSet.has(winKey);
    const cleanTabTitle = tab.title?.trim() || '';
    const cleanWinTitle = win.title?.trim() || '';
    const displayTabBadge = showTabBadge && cleanTabTitle && cleanTabTitle !== cleanWinTitle;

    return (
      <TouchableOpacity
        key={winKey}
        activeOpacity={0.75}
        onPress={() => {
          if (selectMode) {
            toggleSelectWindow(inst.socket, win.id);
            return;
          }
          onSelectWindow({
            socket: inst.socket,
            instanceName: displayInstanceName,
            tabTitle: tab.title,
            window: win,
            ...(inst.backend ? { backend: inst.backend } : {}),
            ...(inst.capabilities ? { capabilities: inst.capabilities } : {}),
          });
        }}
        style={[
          styles.card,
          {
            backgroundColor: palette.surface,
            borderColor: palette.border,
          },
          isPinned && { borderColor: `${palette.warning}66` },
          selectMode && isSelected && { borderColor: palette.accent, backgroundColor: `${palette.accent}18` },
        ]}
      >
        <View style={styles.cardTop}>
          <View style={styles.badges}>
            {selectMode && (
              <Ionicons
                name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
                size={20}
                color={isSelected ? palette.accent : palette.textMuted}
              />
            )}
            <Text style={[styles.portTag, { color: palette.textMuted }]}>
              P{String(win.id).padStart(2, '0')}
            </Text>
            <View
              style={[
                styles.procBadge,
                { backgroundColor: palette.surfaceElevated, borderColor: palette.hairline },
                badge.isAI && {
                  backgroundColor: `${palette.accent}22`,
                  borderWidth: 1,
                  borderColor: `${palette.accent}66`,
                },
              ]}
            >
              <StatusLed
                tone={
                  badge.isRunning
                    ? 'success'
                    : win.needs_attention
                      ? 'warning'
                      : 'idle'
                }
                pulse={badge.isRunning}
                size={6}
              />
              <Text
                numberOfLines={1}
                style={[
                  styles.procBadgeText,
                  { color: badge.isAI ? palette.accent : palette.text },
                ]}
              >
                {badge.label}
              </Text>
            </View>
            {showBackendBadges && (
              <View
                style={[
                  styles.backendBadge,
                  {
                    backgroundColor: isNonKittyBackend(inst)
                      ? `${palette.accent}18`
                      : palette.surfaceElevated,
                    borderColor: isNonKittyBackend(inst)
                      ? `${palette.accent}55`
                      : palette.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.backendBadgeText,
                    { color: isNonKittyBackend(inst) ? palette.accent : palette.textMuted },
                  ]}
                >
                  {getBackendShortBadge(inst)}
                </Text>
              </View>
            )}
            {win.is_focused && <Text style={[styles.focusedTag, { color: palette.success }]}>ACTIVE</Text>}
          </View>
          <View style={styles.cardTopRight}>
            <Text style={[styles.dims, { color: palette.textMuted }]}>
              {win.columns}×{win.lines}
            </Text>
            <TouchableOpacity
              onPress={() => togglePin(inst.socket, win.id)}
              style={styles.pinBtn}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityLabel={isPinned ? 'Unpin session' : 'Pin session'}
            >
              <Ionicons
                name={isPinned ? 'star' : 'star-outline'}
                size={16}
                color={isPinned ? palette.warning : palette.textMuted}
              />
            </TouchableOpacity>
          </View>
        </View>

        {(showInstanceTag || displayTabBadge) && (
          <View style={styles.sessionContext}>
            <Ionicons name={showInstanceTag ? 'server-outline' : 'browsers-outline'} size={12} color={palette.textMuted} />
            <Text style={[styles.sessionContextText, { color: palette.textMuted }]} numberOfLines={1}>
              {[showInstanceTag && displayInstanceName, displayTabBadge && cleanTabTitle].filter(Boolean).join(' · ')}
            </Text>
          </View>
        )}
        <Text style={[styles.cardTitle, { color: palette.text }]} numberOfLines={2}>
          {hasWindowDraft(inst.socket, win) && (
            <Text style={{ color: palette.accent }}>{t('terminal.draft')} · </Text>
          )}
          {win.title || tab.title || `Window #${win.id}`}
        </Text>

        {Boolean(win.preview_line?.trim()) && (
          <View
            style={[
              styles.previewBox,
              {
                backgroundColor: palette.recessed,
                borderColor: palette.hairline,
                borderTopColor: palette.bezelDark,
              },
            ]}
          >
            <Text style={[styles.previewPrefix, { color: palette.accent }]}>›</Text>
            <Text
              style={[styles.previewText, { color: palette.textMuted }]}
              numberOfLines={1}
              ellipsizeMode="tail"
            >
              {win.preview_line!.trim()}
            </Text>
          </View>
        )}

        <View style={styles.cardBottomRow}>
          <Text style={[styles.cardCwd, { color: palette.textMuted }]} numberOfLines={1} ellipsizeMode="middle">
            {win.cwd ? formatCwd(win.cwd) : ''}
          </Text>

          <View style={styles.cardActions}>
            {isBusy ? (
              <ButtonLoader />
            ) : (
              <>
                <TouchableOpacity
                  onPress={() => handleFocusWindow(inst.socket, win)}
                  style={[
                    styles.cardActionBtn,
                    { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                  ]}
                  hitSlop={3}
                  accessibilityLabel="Focus on Desktop"
                >
                  <Ionicons name="desktop-outline" size={17} color={palette.textMuted} />
                </TouchableOpacity>
                {caps.window_title && (
                  <TouchableOpacity
                    onPress={() => openRenameDialog(inst.socket, win, tab.title)}
                    style={[
                      styles.cardActionBtn,
                      { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                    ]}
                    hitSlop={3}
                    accessibilityLabel="Rename Window"
                  >
                    <Ionicons name="create-outline" size={17} color={palette.textMuted} />
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  onPress={() => handleCloseWindow(inst.socket, win, tab.title)}
                  style={[
                    styles.cardActionBtn,
                    { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                  ]}
                  hitSlop={3}
                  accessibilityLabel="Close Window"
                >
                  <Ionicons name="close-circle-outline" size={18} color={palette.danger} />
                </TouchableOpacity>
              </>
            )}
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  const renderGridWindowCard = (
    inst: KittyInstance,
    tab: KittyTab,
    win: KittyWindow,
    showInstanceTag = false,
    showTabBadge = false
  ) => {
    const badge = getWindowBadge(win);
    const displayInstanceName = formatInstanceDisplayName(inst.socket, inst.backend, inst.name);
    const winKey = getWindowKey(inst.socket, win.id);
    const isPinned = pinnedSet.has(winKey);
    const isSelected = selectedSet.has(winKey);
    const cleanTabTitle = tab.title?.trim() || '';
    const cleanWinTitle = win.title?.trim() || '';
    const rawTab =
      inst.os_windows.flatMap((o) => o.tabs).find((t) => t.id === tab.id) ?? tab;
    const totalPanes = rawTab.windows.length;
    const paneIndex =
      totalPanes > 1 ? Math.max(1, rawTab.windows.findIndex((w) => w.id === win.id) + 1) : 0;
    const displayTabBadge =
      (showTabBadge || totalPanes > 1) &&
      cleanTabTitle.length > 0 &&
      (totalPanes > 1 || cleanTabTitle !== cleanWinTitle);

    return (
      <TouchableOpacity
        key={winKey}
        activeOpacity={0.75}
        onPress={() => {
          if (selectMode) {
            toggleSelectWindow(inst.socket, win.id);
            return;
          }
          onSelectWindow({
            socket: inst.socket,
            instanceName: displayInstanceName,
            tabTitle: tab.title,
            window: win,
            ...(inst.backend ? { backend: inst.backend } : {}),
            ...(inst.capabilities ? { capabilities: inst.capabilities } : {}),
          });
        }}
        style={[
          styles.gridCard,
          { backgroundColor: palette.surface, borderColor: palette.border },
          isPinned && { borderColor: `${palette.warning}66` },
          selectMode && isSelected && { borderColor: palette.accent, backgroundColor: `${palette.accent}18` },
        ]}
      >
        <View style={styles.gridCardTop}>
          <View style={styles.gridBadges}>
            {selectMode && (
              <Ionicons
                name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
                size={17}
                color={isSelected ? palette.accent : palette.textMuted}
              />
            )}
            <View
              style={[
                styles.gridProcBadge,
                { backgroundColor: palette.surfaceElevated, borderColor: palette.hairline },
                badge.isAI && {
                  backgroundColor: `${palette.accent}22`,
                  borderWidth: 1,
                  borderColor: `${palette.accent}66`,
                },
              ]}
            >
              <StatusLed
                tone={badge.isRunning ? 'success' : win.needs_attention ? 'warning' : 'idle'}
                size={6}
              />
              <Text
                style={[
                  styles.gridProcBadgeText,
                  { color: badge.isAI ? palette.accent : palette.text },
                ]}
                numberOfLines={1}
              >
                {badge.label}
              </Text>
            </View>
          </View>
          <TouchableOpacity
            onPress={() => togglePin(inst.socket, win.id)}
            style={styles.gridPinBtn}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityLabel={isPinned ? 'Unpin session' : 'Pin session'}
          >
            <Ionicons
              name={isPinned ? 'star' : 'star-outline'}
              size={14}
              color={isPinned ? palette.warning : palette.textMuted}
            />
          </TouchableOpacity>
        </View>

        {(displayTabBadge || totalPanes > 1) && (
          <View style={styles.sessionContext}>
            <Ionicons name="browsers-outline" size={12} color={palette.accent} />
            <Text style={[styles.sessionContextText, { color: palette.accent }]} numberOfLines={1}>
              {totalPanes > 1 ? `${paneIndex}/${totalPanes} ` : ''}{cleanTabTitle}
            </Text>
          </View>
        )}

        <Text style={[styles.gridCardTitle, { color: palette.text }]} numberOfLines={2}>
          {hasWindowDraft(inst.socket, win) && (
            <Text style={{ color: palette.accent }}>{t('terminal.draft')} · </Text>
          )}
          {win.title || tab.title || `Window #${win.id}`}
        </Text>

        {Boolean(win.preview_line?.trim()) ? (
          <View
            style={[
              styles.gridPreviewBox,
              { backgroundColor: palette.recessed, borderColor: palette.hairline, borderTopColor: palette.bezelDark },
            ]}
          >
            <Text
              style={[styles.gridPreviewText, { color: palette.textMuted }]}
              numberOfLines={2}
              ellipsizeMode="tail"
            >
              {win.preview_line!.trim()}
            </Text>
          </View>
        ) : (
          <View style={styles.gridSpacer} />
        )}

        <View style={styles.gridCardFooter}>
          <Text style={[styles.portTag, { color: win.is_focused ? palette.success : palette.textMuted }]}>
            P{String(win.id).padStart(2, '0')}
          </Text>
          <Text style={[styles.gridCardCwd, { color: palette.textMuted }]} numberOfLines={1} ellipsizeMode="middle">
            {showInstanceTag && !win.cwd
              ? displayInstanceName
              : win.cwd
                ? formatCwd(win.cwd)
                : `${win.columns}×${win.lines}`}
          </Text>
          {win.is_focused && (
            <View style={[styles.gridFocusedDot, { backgroundColor: palette.success }]} />
          )}
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: palette.bg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View
        style={[
          styles.header,
          { backgroundColor: palette.surface, borderBottomColor: palette.border },
        ]}
      >
        <View style={styles.headerLeft}>
          {(() => {
            const activeHost = (config?.url ?? activeProfile?.url ?? '')
              .trim()
              .replace(/^https?:\/\//i, '')
              .replace(/\/+$/, '');
            const displayTitle = activeHost || t('sessions.noServer');
            return canQuickSwitch ? (
              <TouchableOpacity
                onPress={() => setSwitcherOpen(true)}
                accessibilityLabel={`${t('sessions.switchServer')} · ${displayTitle}`}
                activeOpacity={0.75}
                style={styles.headerTitleRow}
              >
                <StatusLed
                  tone={!config ? (resolvingRoute ? 'accent' : 'idle') : error ? 'danger' : refreshing ? 'accent' : 'success'}
                  pulse={refreshing || (!config && resolvingRoute)}
                  size={6}
                />
                <Text
                  style={[styles.headerTitle, { color: palette.text, flexShrink: 1 }]}
                  numberOfLines={1}
                  ellipsizeMode="middle"
                >
                  {displayTitle}
                </Text>
                <Ionicons name="chevron-down" size={16} color={palette.textMuted} />
              </TouchableOpacity>
            ) : (
              <View style={styles.headerTitleRow}>
                <StatusLed
                  tone={!config ? (resolvingRoute ? 'accent' : 'idle') : error ? 'danger' : refreshing ? 'accent' : 'success'}
                  pulse={refreshing || (!config && resolvingRoute)}
                  size={6}
                />
                <Text
                  style={[styles.headerTitle, { color: palette.text, flexShrink: 1 }]}
                  numberOfLines={1}
                  ellipsizeMode="middle"
                >
                  {displayTitle}
                </Text>
              </View>
            );
          })()}
          {config && (
            <View style={styles.connectionRow}>
              {activeRoute && (() => {
                const isLan = activeRoute === 'lan';
                const linkColor = isLan ? palette.success : palette.accent;
                const latencyMs =
                  typeof activeLatencyMs === 'number' ? Math.round(activeLatencyMs) : null;
                const latencyColor =
                  latencyMs === null
                    ? palette.textMuted
                    : latencyMs < 60
                      ? palette.success
                      : latencyMs < 180
                        ? palette.warning
                        : palette.danger;
                return (
                  <View
                    style={[
                      styles.routeBadge,
                      {
                        backgroundColor: palette.recessed,
                        borderColor: `${linkColor}66`,
                        borderTopColor: palette.bezelDark,
                        borderBottomColor: palette.bezelLight,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.routeLinkLed,
                        {
                          backgroundColor: linkColor,
                          shadowColor: linkColor,
                        },
                      ]}
                    />
                    <Text style={[styles.routeBadgeText, { color: linkColor }]}>
                      {isLan ? 'LAN' : 'REM'}
                    </Text>
                    {latencyMs !== null && (
                      <>
                        <View
                          style={[
                            styles.pollMeterDivider,
                            { backgroundColor: palette.hairline },
                          ]}
                        />
                        <Text style={[styles.routeLatencyText, { color: latencyColor }]}>
                          {latencyMs}MS
                        </Text>
                      </>
                    )}
                  </View>
                );
              })()}
              <AutoRefreshMeter
                enabled={Boolean(config)}
                autoRefresh={autoRefresh}
                refreshing={refreshing}
                onToggle={handleToggleAutoRefresh}
                onPoll={handleSilentPoll}
              />
            </View>
          )}
        </View>
        <View style={styles.headerActions}>
          {config && (
            <TouchableOpacity
              onPress={() => load(true)}
              accessibilityLabel="Refresh sessions"
              disabled={refreshing}
              style={[
                styles.iconBtn,
                {
                  backgroundColor: palette.surfaceElevated,
                  borderColor: palette.border,
                },
              ]}
            >
              {refreshing && pullState === 'idle' ? (
                <ButtonLoader />
              ) : (
                <Ionicons name="refresh" size={19} color={palette.text} />
              )}
            </TouchableOpacity>
          )}
          <TouchableOpacity
            onPress={onOpenSettings}
            accessibilityLabel={t('sessions.openSettings')}
            style={[
              styles.iconBtn,
              {
                backgroundColor: palette.surfaceElevated,
                borderColor: palette.border,
              },
            ]}
          >
            <Ionicons name="settings-outline" size={19} color={palette.text} />
          </TouchableOpacity>
        </View>
      </View>

      {config && (instances.length > 0 || selectMode) && (
        <View
          style={[
            styles.toolbar,
            {
              backgroundColor: palette.bg,
              borderBottomColor: palette.border,
            },
          ]}
        >
          <View
            style={[
              styles.searchBox,
              {
                flex: 1,
                backgroundColor: palette.recessed,
                borderColor: palette.border,
                borderTopColor: palette.bezelDark,
                borderBottomColor: palette.bezelLight,
              },
            ]}
          >
            <Ionicons name="search" size={16} color={palette.textMuted} />
            <TextInput
              value={searchQuery}
              onChangeText={setSearchQuery}
              accessibilityLabel={t('sessions.searchPlaceholder')}
              placeholder={t(compactToolbar || filterMode !== 'all' ? 'sessions.searchShort' : 'sessions.searchPlaceholder')}
              placeholderTextColor={palette.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.searchInput, { color: palette.text }]}
            />
            {searchQuery.length > 0 && (
              <TouchableOpacity
                onPress={() => setSearchQuery('')}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons name="close-circle" size={16} color={palette.textMuted} />
              </TouchableOpacity>
            )}
          </View>

          {(() => {
            const isFiltered = filterMode !== 'all';
            const isPinnedFilter = filterMode === 'pinned';
            const activeTint = isPinnedFilter ? palette.warning : palette.accent;
            const filterLabel =
              filterMode === 'pinned'
                ? 'Pinned'
                : filterMode === 'ai'
                  ? 'AI'
                  : filterMode === 'running'
                    ? 'Running'
                    : filterMode === 'drafts'
                      ? t('terminal.draft')
                      : t('sessions.filter');
            return (
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => setFilterMenuOpen(true)}
                style={{
                  minHeight: 40,
                  minWidth: 40,
                  justifyContent: 'center',
                  paddingHorizontal: compactToolbar ? 6 : 10,
                  borderRadius: 4,
                  borderWidth: 1,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 5,
                  backgroundColor: isFiltered ? `${activeTint}22` : palette.surfaceElevated,
                  borderColor: isFiltered ? activeTint : palette.border,
                }}
                accessibilityLabel={t('sessions.filterTitle')}
              >
                <Ionicons
                  name={isFiltered ? 'funnel' : 'funnel-outline'}
                  size={17}
                  color={isFiltered ? activeTint : palette.textMuted}
                />
                {(!compactToolbar || isFiltered) && (
                  <Text style={[styles.filterText, { color: isFiltered ? activeTint : palette.textMuted }]}>
                    {filterLabel}
                  </Text>
                )}
              </TouchableOpacity>
            );
          })()}
          <TouchableOpacity
            onPress={handleToggleDisplayMode}
            style={[
              styles.iconBtn,
              {
                backgroundColor: palette.surfaceElevated,
                borderColor: palette.border,
              },
              displayMode === 'grid' && {
                backgroundColor: `${palette.accent}24`,
                borderColor: `${palette.accent}88`,
              },
            ]}
            accessibilityLabel={
              displayMode === 'list' ? 'Switch to grid view' : 'Switch to list view'
            }
          >
            <Ionicons
              name={displayMode === 'list' ? 'grid-outline' : 'list-outline'}
              size={18}
              color={displayMode === 'grid' ? palette.accent : palette.text}
            />
          </TouchableOpacity>
          <TouchableOpacity
            onPress={toggleSelectMode}
            style={[
              styles.iconBtn,
              {
                backgroundColor: palette.surfaceElevated,
                borderColor: palette.border,
              },
              selectMode && {
                backgroundColor: `${palette.accent}28`,
                borderColor: palette.accent,
              },
            ]}
            accessibilityLabel={
              selectMode ? 'Exit multi-select mode' : 'Enter multi-select mode'
            }
          >
            <Ionicons
              name={selectMode ? 'checkmark-done' : 'checkbox-outline'}
              size={18}
              color={selectMode ? palette.accent : palette.text}
            />
          </TouchableOpacity>
        </View>
      )}

      {filterMenuOpen && (
      <Modal
        visible
        transparent
        animationType="fade"
        onRequestClose={() => setFilterMenuOpen(false)}
      >
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => setFilterMenuOpen(false)}
          style={styles.modalBackdrop}
        >
          <View
            style={[
              styles.modalCard,
              { backgroundColor: palette.surface, borderColor: palette.border },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: palette.text }]}>{t('sessions.filterTitle')}</Text>
              <TouchableOpacity onPress={() => setFilterMenuOpen(false)}>
                <Ionicons name="close" size={20} color={palette.textMuted} />
              </TouchableOpacity>
            </View>
            {(
              [
                { id: 'all', label: t('sessions.filterAll'), count: counts.all, icon: 'layers-outline' as const },
                { id: 'pinned', label: t('sessions.filterPinned'), count: counts.pinned, icon: 'star-outline' as const },
                { id: 'drafts', label: t('sessions.filterDrafts'), count: counts.drafts, icon: 'create-outline' as const },
                { id: 'ai', label: t('sessions.filterAI'), count: counts.ai, icon: 'sparkles-outline' as const },
                { id: 'running', label: t('sessions.filterRunning'), count: counts.running, icon: 'radio-button-on-outline' as const },
              ] as const
            ).map((opt) => {
              const active = filterMode === opt.id;
              const optTint =
                opt.id === 'pinned'
                  ? palette.warning
                  : opt.id === 'running'
                    ? palette.success
                    : palette.accent;
              return (
                <TouchableOpacity
                  key={opt.id}
                  activeOpacity={0.75}
                  onPress={() => {
                    if (Platform.OS !== 'web') {
                      Haptics.selectionAsync().catch(() => {});
                    }
                    setFilterMode(opt.id);
                    setFilterMenuOpen(false);
                  }}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 11,
                    borderRadius: 10,
                    borderWidth: 1,
                    backgroundColor: active ? `${optTint}18` : palette.bg,
                    borderColor: active ? optTint : palette.border,
                  }}
                >
                  <Ionicons name={opt.icon} size={17} color={active ? optTint : palette.textMuted} />
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 14,
                      fontWeight: active ? '700' : '500',
                      color: active ? optTint : palette.text,
                    }}
                  >
                    {opt.label}
                  </Text>
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: '600',
                      color: active ? optTint : palette.textMuted,
                    }}
                  >
                    {opt.count}
                  </Text>
                  {active && <Ionicons name="checkmark" size={18} color={optTint} />}
                </TouchableOpacity>
              );
            })}
          </View>
        </TouchableOpacity>
      </Modal>
      )}

      {config && homeLayout === 'tabs' && osWindowItems.length > 0 && (
        <View style={styles.osTabBarWrapper}>
          <ScrollView
            ref={osTabBarScrollRef}
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.osTabBarContent}
            onLayout={(e) => {
              osTabBarWidthRef.current = e.nativeEvent.layout.width;
            }}
          >
            {osWindowItems.map((item) => {
              const isActive = item.key === activeOsWindow?.key;
              const badgeCount = isFilteringActive ? item.matchingWindowCount : item.tabCount;
              return (
                <TouchableOpacity
                  key={item.key}
                  onLayout={(e) => {
                    osTabLayoutsRef.current[item.key] = {
                      x: e.nativeEvent.layout.x,
                      width: e.nativeEvent.layout.width,
                    };
                  }}
                  onPress={() => {
                    if (Platform.OS !== 'web') {
                      Haptics.selectionAsync().catch(() => {});
                    }
                    selectOsWindowByKey(item.key, true);
                  }}
                  activeOpacity={0.75}
                  style={[
                    styles.osTabPill,
                    {
                      backgroundColor: palette.surface,
                      borderColor: palette.border,
                    },
                    isActive && {
                      backgroundColor: palette.accent,
                      borderColor: palette.accent,
                    },
                  ]}
                >
                  {item.hasRunning && (
                    <View
                      style={[
                        styles.osTabRunningDot,
                        { backgroundColor: isActive ? palette.accentText : palette.success },
                      ]}
                    />
                  )}
                  {showBackendBadges && (
                    <Text
                      style={[
                        styles.osTabBackendTag,
                        {
                          color: isActive
                            ? palette.accentText
                            : isNonKittyBackend(item.inst)
                              ? palette.accent
                              : palette.textMuted,
                        },
                      ]}
                    >
                      {getBackendShortBadge(item.inst)}
                    </Text>
                  )}
                  <Text
                    style={[
                      styles.osTabLabel,
                      { color: isActive ? palette.accentText : palette.textMuted },
                      isActive && { fontWeight: '700' },
                    ]}
                    numberOfLines={1}
                  >
                    {item.label}
                  </Text>
                  <View
                    style={[
                      styles.osTabCountBadge,
                      {
                        backgroundColor: isActive
                          ? `${palette.accentText}22`
                          : palette.surfaceElevated,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.osTabCountText,
                        { color: isActive ? palette.accentText : palette.textMuted },
                      ]}
                    >
                      {badgeCount}
                    </Text>
                  </View>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
          {activeOsWindow && (
            <TouchableOpacity
              onPress={() => openLaunchDialog(activeOsWindow.inst, activeOsWindow.osWindow)}
              style={[
                styles.osTabAddBtn,
                {
                  backgroundColor: `${palette.accent}1f`,
                  borderColor: `${palette.accent}66`,
                },
              ]}
              accessibilityLabel={`New window or tab in ${activeOsWindow.label}`}
            >
              <Ionicons name="add" size={18} color={palette.accent} />
            </TouchableOpacity>
          )}
        </View>
      )}

      {notice && (
        <RackAlertBanner
          tone="accent"
          code="INFO"
          message={notice}
        />
      )}

      <Animated.View
        style={{
          height: pullHeight,
          overflow: 'hidden',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: palette.surface,
          borderBottomWidth: pullState !== 'idle' ? StyleSheet.hairlineWidth : 0,
          borderBottomColor: palette.border,
        }}
      >
        {pullState !== 'idle' && (
          <KittyLoader
            size="sm"
            horizontal
            label={t(
              pullState === 'refreshing'
                ? 'sessions.pullRefreshing'
                : pullState === 'ready'
                  ? 'sessions.pullRelease'
                  : 'sessions.pullHint'
            )}
          />
        )}
      </Animated.View>

      {!config ? (
        resolvingRoute ? (
          <View style={styles.center}>
            <KittyLoader size="lg" label={t('sessions.waking')} />
          </View>
        ) : (
        <View style={styles.center}>
          <Ionicons name="terminal-outline" size={48} color={palette.accent} />
          <Text style={[styles.emptyTitle, { color: palette.text }]}>
            {activeProfile?.deviceId ? activeProfile.name : t('sessions.connectTitle')}
          </Text>
          <Text style={[styles.emptyDesc, { color: palette.textMuted }]}>
            {t(activeProfile?.remoteUrls?.some(isTailnet)
              ? 'settings.tailnetReconnect'
              : activeProfile?.deviceId ? 'settings.deviceOffline' : 'sessions.connectDesc')}
          </Text>
          <TouchableOpacity
            onPress={onOpenSettings}
            style={[styles.primaryBtn, { backgroundColor: palette.accent }]}
          >
            <Ionicons name="add-circle-outline" size={18} color={palette.accentText} />
            <Text style={[styles.primaryBtnText, { color: palette.accentText }]}>
              {t(activeProfile?.deviceId ? 'settings.title' : 'sessions.connectBtn')}
            </Text>
          </TouchableOpacity>
        </View>
        )
      ) : (loading || (!fetchedOnce && !error)) && instances.length === 0 ? (
        <View style={styles.center}>
          <KittyLoader size="lg" label={t('sessions.waking')} />
        </View>
      ) : homeLayout === 'tabs' && filterMode !== 'pinned' && osWindowItems.length > 0 && instances.length > 0 ? (
        <ScrollView
          ref={osPagerRef}
          horizontal
          pagingEnabled={false}
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
          decelerationRate="fast"
          scrollEventThrottle={16}
          style={styles.list}
          onContentSizeChange={(contentWidth) => {
            pagerContentWidthRef.current = contentWidth;
            syncPagerToActiveOsWindow(false);
          }}
          onScrollBeginDrag={(e) => {
            const startIdx = Math.max(
              0,
              Math.min(
                osWindowItems.length - 1,
                Math.round(e.nativeEvent.contentOffset.x / pageWidth)
              )
            );
            pagerDragStartIdxRef.current = startIdx;
          }}
          onScrollEndDrag={(e) => {
            const startIdx = pagerDragStartIdxRef.current;
            const offsetX = e.nativeEvent.contentOffset.x;
            const dx = offsetX - startIdx * pageWidth;
            const speedX = Math.abs(e.nativeEvent.velocity?.x ?? 0);
            const threshold = pageWidth * 0.14;

            let targetIdx = startIdx;
            if (dx > threshold || (dx > 12 && speedX > 0.25)) {
              targetIdx = Math.min(osWindowItems.length - 1, startIdx + 1);
            } else if (dx < -threshold || (dx < -12 && speedX > 0.25)) {
              targetIdx = Math.max(0, startIdx - 1);
            }

            osPagerRef.current?.scrollTo({ x: targetIdx * pageWidth, animated: true });
            const nextItem = osWindowItems[targetIdx];
            if (nextItem) {
              syncedPagerTargetRef.current = `${nextItem.key}@${pageWidth}@${targetIdx}`;
            }
            if (nextItem && nextItem.key !== activeOsWindow?.key) {
              if (Platform.OS !== 'web') {
                Haptics.selectionAsync().catch(() => {});
              }
              setSelectedOsWindowKey(nextItem.key);
            }
          }}
        >
          {osWindowItems.map((targetOsWindow) => {
            const activeTabs = targetOsWindow.filteredOsWindow?.tabs ?? [];
            const activeWindows = activeTabs.flatMap((tab) =>
              tab.windows.map((win) => ({ tab, win }))
            );
            const otherMatchingWindows = osWindowItems.filter(
              (item) => item.key !== targetOsWindow.key && item.matchingWindowCount > 0
            );
            return (
              <ScrollView
                key={targetOsWindow.key}
                style={{ width: pageWidth }}
                contentContainerStyle={[styles.listContent, styles.pagerContent]}
                keyboardShouldPersistTaps="handled"
                nestedScrollEnabled
                scrollEventThrottle={16}
                onScroll={(e) => {
                  scrollOffsetYRef.current = e.nativeEvent.contentOffset.y;
                }}
                onTouchStart={handlePullTouchStart}
                onTouchMove={handlePullTouchMove}
                onTouchEnd={handlePullTouchEnd}
                onTouchCancel={handlePullTouchEnd}
              >
                {error && instances.length > 0 && (
                  <RackAlertBanner
                    tone="danger"
                    code="ERR"
                    pulse
                    message={error}
                    style={{ marginHorizontal: 0, marginTop: 0 }}
                    rightSlot={
                      <View style={styles.errorBannerActions}>
                        <TouchableOpacity
                          onPress={() => load(true)}
                          style={[
                            styles.errorActionBtn,
                            { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                          ]}
                        >
                          <Text style={[styles.errorActionText, { color: palette.text }]}>RETRY</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          onPress={onOpenSettings}
                          style={[
                            styles.errorActionBtn,
                            { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                          ]}
                        >
                          <Text style={[styles.errorActionText, { color: palette.text }]}>CFG</Text>
                        </TouchableOpacity>
                      </View>
                    }
                  />
                )}

                {activeTabs.length === 0 ? (
                  isFilteringActive && otherMatchingWindows.length > 0 ? (
                    <View style={styles.center}>
                      <Ionicons name="browsers-outline" size={34} color={palette.textMuted} />
                      <Text style={[styles.emptyTitle, { color: palette.text }]}>{t('sessions.noMatchInWindow')}</Text>
                      <Text style={[styles.emptyDesc, { color: palette.textMuted }]}>
                        {t('sessions.otherMatchSwipe')}
                      </Text>
                      <View style={styles.otherWindowJumpRow}>
                        {otherMatchingWindows.map((item) => (
                          <TouchableOpacity
                            key={item.key}
                            onPress={() => selectOsWindowByKey(item.key, true)}
                            style={[
                              styles.otherWindowJumpBtn,
                              { backgroundColor: `${palette.accent}22`, borderColor: `${palette.accent}88` },
                            ]}
                          >
                            <Text style={[styles.otherWindowJumpText, { color: palette.accent }]}>
                              {item.label} ({item.matchingWindowCount})
                            </Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    </View>
                  ) : isFilteringActive ? (
                    <View style={styles.center}>
                      <Ionicons name="filter-outline" size={36} color={palette.textMuted} />
                      <Text style={[styles.emptyTitle, { color: palette.text }]}>{t('sessions.noMatch')}</Text>
                      <TouchableOpacity
                        onPress={() => {
                          setSearchQuery('');
                          setFilterMode('all');
                        }}
                        style={[
                          styles.secondaryBtn,
                          { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                        ]}
                      >
                        <Text style={[styles.secondaryBtnText, { color: palette.text }]}>{t('sessions.clearFilter')}</Text>
                      </TouchableOpacity>
                    </View>
                  ) : null
                ) : (
                  <View style={styles.instanceSection}>
                    {displayMode === 'grid' ? (
                      <View style={styles.gridContainer}>
                        {activeWindows.map(({ tab, win }) =>
                          renderGridWindowCard(targetOsWindow.inst, tab, win, false, true)
                        )}
                      </View>
                    ) : (
                      activeTabs.map((tab) => {
                        if (tab.windows.length > 1) {
                          const tabBusyKey = `${targetOsWindow.socket}-tab-${tab.id}`;
                          const isTabBusy = busyWindowKey === tabBusyKey;
                          const tabCaps = getInstanceCapabilities(targetOsWindow.inst);
                          return (
                            <View
                              key={`tab-${tab.id}`}
                              style={[
                                styles.kittyTabGroup,
                                { backgroundColor: palette.bg, borderColor: palette.border },
                              ]}
                            >
                              <View style={styles.kittyTabGroupHeader}>
                                <View style={styles.kittyTabGroupTitleRow}>
                                  <Ionicons name="browsers-outline" size={13} color={palette.accent} />
                                  <Text
                                    style={[styles.kittyTabGroupTitle, { color: palette.text }]}
                                    numberOfLines={1}
                                  >
                                    {tab.title || `Tab #${tab.id}`}
                                  </Text>
                                  <Text style={[styles.kittyTabGroupMeta, { color: palette.textMuted }]}>
                                    {tab.windows.length} panes
                                  </Text>
                                </View>
                                {tabCaps.tabs && (
                                <View style={styles.kittyTabGroupActions}>
                                  {isTabBusy ? (
                                    <ButtonLoader />
                                  ) : (
                                    <>
                                      <TouchableOpacity
                                        onPress={() => handleFocusTab(targetOsWindow.socket, tab)}
                                        style={[
                                          styles.kittyTabMiniBtn,
                                          { backgroundColor: palette.surface, borderColor: palette.border },
                                        ]}
                                        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                                        accessibilityLabel="Focus Tab on Desktop"
                                      >
                                        <Ionicons
                                          name="desktop-outline"
                                          size={13}
                                          color={palette.textMuted}
                                        />
                                      </TouchableOpacity>
                                      <TouchableOpacity
                                        onPress={() => handleCloseTab(targetOsWindow.socket, tab)}
                                        style={[
                                          styles.kittyTabMiniBtn,
                                          { backgroundColor: palette.surface, borderColor: palette.border },
                                        ]}
                                        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                                        accessibilityLabel="Close Tab"
                                      >
                                        <Ionicons
                                          name="close-circle-outline"
                                          size={14}
                                          color={palette.danger}
                                        />
                                      </TouchableOpacity>
                                    </>
                                  )}
                                </View>
                                )}
                              </View>
                              <View style={styles.kittyTabGroupBody}>
                                {tab.windows.map((win) =>
                                  renderWindowCard(targetOsWindow.inst, tab, win, false, false)
                                )}
                              </View>
                            </View>
                          );
                        }

                        return tab.windows.map((win) =>
                          renderWindowCard(targetOsWindow.inst, tab, win, false, true)
                        );
                      })
                    )}
                  </View>
                )}
              </ScrollView>
            );
          })}
        </ScrollView>
      ) : (
        <View style={styles.list}>
        <ScrollView
          style={styles.list}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={16}
          onScroll={(e) => {
            scrollOffsetYRef.current = e.nativeEvent.contentOffset.y;
          }}
          onTouchStart={handlePullTouchStart}
          onTouchMove={handlePullTouchMove}
          onTouchEnd={handlePullTouchEnd}
          onTouchCancel={handlePullTouchEnd}
        >
          {error && instances.length > 0 && (
            <RackAlertBanner
              tone="danger"
              code="ERR"
              pulse
              message={error}
              style={{ marginHorizontal: 0, marginTop: 0 }}
              rightSlot={
                <View style={styles.errorBannerActions}>
                  <TouchableOpacity
                    onPress={() => load(true)}
                    style={[
                      styles.errorActionBtn,
                      { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                    ]}
                  >
                    <Text style={[styles.errorActionText, { color: palette.text }]}>RETRY</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={onOpenSettings}
                    style={[
                      styles.errorActionBtn,
                      { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                    ]}
                  >
                    <Text style={[styles.errorActionText, { color: palette.text }]}>CFG</Text>
                  </TouchableOpacity>
                </View>
              }
            />
          )}

          {error && instances.length === 0 && (
            <View style={styles.center}>
              <Ionicons name="cloud-offline-outline" size={44} color={palette.danger} />
              <Text style={[styles.emptyTitle, { color: palette.text }]}>{t('sessions.cannotConnect')}</Text>
              <Text style={[styles.errorStateDesc, { color: palette.danger }]}>{error}</Text>
              <View style={styles.errorStateActions}>
                <TouchableOpacity
                  onPress={() => load(false)}
                  style={[styles.primaryBtn, { backgroundColor: palette.accent }]}
                >
                  <Text style={[styles.primaryBtnText, { color: palette.accentText }]}>{t('sessions.retryConnect')}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={onOpenSettings}
                  style={[
                    styles.secondaryBtn,
                    { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                  ]}
                >
                  <Ionicons name="settings-outline" size={16} color={palette.text} />
                  <Text style={[styles.secondaryBtnText, { color: palette.text }]}>{t('sessions.openSettings')}</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {instances.length === 0 && !error && (
            <View style={styles.center}>
              <Text style={[styles.emptyTitle, { color: palette.text }]}>{t('sessions.noActiveWindows')}</Text>
              <Text style={[styles.emptyDesc, { color: palette.textMuted }]}>
                {t('sessions.remoteControlHint')}
              </Text>
            </View>
          )}

          {instances.length > 0 && !hasVisibleWindows && (searchQuery.trim() || filterMode !== 'all') && (
            <View style={styles.center}>
              <Ionicons name="filter-outline" size={36} color={palette.textMuted} />
              <Text style={[styles.emptyTitle, { color: palette.text }]}>{t('sessions.noMatch')}</Text>
              <TouchableOpacity
                onPress={() => {
                  setSearchQuery('');
                  setFilterMode('all');
                }}
                style={[
                  styles.secondaryBtn,
                  { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                ]}
              >
                <Text style={[styles.secondaryBtnText, { color: palette.text }]}>{t('sessions.clearFilter')}</Text>
              </TouchableOpacity>
            </View>
          )}

          {homeLayout === 'tabs' ? (
            <>
              {filterMode === 'pinned' ? (
                pinnedEntries.length > 0 && (
                  <View style={styles.instanceSection}>
                    <View style={styles.pinnedSectionHeader}>
                      <Ionicons name="star" size={13} color={palette.warning} />
                      <Text style={[styles.pinnedSectionTitle, { color: palette.warning }]}>
                        PINNED ({pinnedEntries.length})
                      </Text>
                    </View>
                    {displayMode === 'grid' ? (
                      <View style={styles.gridContainer}>
                        {pinnedEntries.map(({ inst, tab, win }) =>
                          renderGridWindowCard(inst, tab, win, true, true)
                        )}
                      </View>
                    ) : (
                      pinnedEntries.map(({ inst, tab, win }) =>
                        renderWindowCard(inst, tab, win, true, true)
                      )
                    )}
                  </View>
                )
              ) : null}
            </>
          ) : (
            <>
              {pinnedEntries.length > 0 && (
                <View style={styles.instanceSection}>
                  <View style={styles.pinnedSectionHeader}>
                    <Ionicons name="star" size={13} color={palette.warning} />
                    <Text style={[styles.pinnedSectionTitle, { color: palette.warning }]}>
                      PINNED ({pinnedEntries.length})
                    </Text>
                  </View>
                  {displayMode === 'grid' ? (
                    <View style={styles.gridContainer}>
                      {pinnedEntries.map(({ inst, tab, win }) =>
                        renderGridWindowCard(inst, tab, win, true, false)
                      )}
                    </View>
                  ) : (
                    pinnedEntries.map(({ inst, tab, win }) =>
                      renderWindowCard(inst, tab, win, true, false)
                    )
                  )}
                </View>
              )}

              {unpinnedInstances.map((inst) => {
                const instWindows = inst.os_windows.flatMap((osw) =>
                  osw.tabs.flatMap((tab) => tab.windows.map((win) => ({ tab, win })))
                );
                const displayInstanceName = formatInstanceDisplayName(
                  inst.socket,
                  inst.backend,
                  inst.name
                );
                return (
                  <View key={inst.socket} style={styles.instanceSection}>
                    <View style={styles.instanceHeaderRow}>
                      <View style={styles.instanceHeaderTitleRow}>
                        <Text style={[styles.instanceHeader, { color: palette.textMuted }]} numberOfLines={1}>
                          {displayInstanceName}
                        </Text>
                        {showBackendBadges && (
                          <View
                            style={[
                              styles.backendBadge,
                              {
                                backgroundColor: isNonKittyBackend(inst)
                                  ? `${palette.accent}18`
                                  : palette.surfaceElevated,
                                borderColor: isNonKittyBackend(inst)
                                  ? `${palette.accent}55`
                                  : palette.border,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.backendBadgeText,
                                { color: isNonKittyBackend(inst) ? palette.accent : palette.textMuted },
                              ]}
                            >
                              {getBackendShortBadge(inst)}
                            </Text>
                          </View>
                        )}
                      </View>
                      <TouchableOpacity
                        onPress={() => openLaunchDialog(inst)}
                        style={[
                          styles.launchTabBtn,
                          { backgroundColor: `${palette.accent}22`, borderColor: `${palette.accent}55` },
                        ]}
                        accessibilityLabel={`New window or tab in ${displayInstanceName}`}
                      >
                        <Ionicons name="add" size={18} color={palette.accent} />
                      </TouchableOpacity>
                    </View>

                    {displayMode === 'grid' ? (
                      <View style={styles.gridContainer}>
                        {instWindows.map(({ tab, win }) =>
                          renderGridWindowCard(inst, tab, win, false, false)
                        )}
                      </View>
                    ) : (
                      instWindows.map(({ tab, win }) =>
                        renderWindowCard(inst, tab, win, false, false)
                      )
                    )}
                  </View>
                );
              })}
            </>
          )}
        </ScrollView>
        </View>
      )}

      {config && selectMode && (
        <View
          style={[
            styles.broadcastBar,
            { backgroundColor: palette.surface, borderTopColor: palette.border },
          ]}
        >
          <View style={styles.broadcastTopRow}>
            <View style={styles.broadcastCountRow}>
              <View style={[styles.broadcastCountDot, { backgroundColor: palette.accent }]} />
              <Text style={[styles.broadcastCountText, { color: palette.text }]}>
                {selectedTargets.length} selected
              </Text>
            </View>
            <View style={styles.broadcastQuickActions}>
              <TouchableOpacity
                onPress={handleToggleSelectAll}
                disabled={visibleWindowKeys.length === 0}
                style={[
                  styles.broadcastPillBtn,
                  { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                  visibleWindowKeys.length === 0 && styles.broadcastBtnDisabled,
                ]}
              >
                <Text style={[styles.broadcastPillText, { color: palette.text }]}>
                  {allVisibleSelected ? 'Clear' : 'All'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => handleBroadcast({ keys: ['ctrl+c'] })}
                disabled={selectedTargets.length === 0 || broadcasting}
                style={[
                  styles.broadcastCtrlCBtn,
                  { backgroundColor: `${palette.danger}22`, borderColor: `${palette.danger}88` },
                  (selectedTargets.length === 0 || broadcasting) && styles.broadcastBtnDisabled,
                ]}
              >
                <Text style={[styles.broadcastCtrlCText, { color: palette.danger }]}>Ctrl+C</Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.broadcastInputRow}>
            <TextInput
              value={broadcastText}
              onChangeText={setBroadcastText}
              placeholder="Broadcast command..."
              placeholderTextColor={palette.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="send"
              onSubmitEditing={() => {
                if (broadcastText.trim()) {
                  void handleBroadcast({ text: broadcastText, submit: true });
                }
              }}
              style={[
                styles.broadcastInput,
                { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text },
              ]}
            />
            <TouchableOpacity
              onPress={() => {
                if (broadcastText.trim()) {
                  void handleBroadcast({ text: broadcastText, submit: true });
                }
              }}
              disabled={selectedTargets.length === 0 || !broadcastText.trim() || broadcasting}
              style={[
                styles.broadcastSendBtn,
                { backgroundColor: palette.accent },
                (selectedTargets.length === 0 || !broadcastText.trim() || broadcasting) &&
                  styles.broadcastBtnDisabled,
              ]}
              accessibilityLabel="Broadcast to selected sessions"
            >
              {broadcasting ? (
                <ButtonLoader color={palette.accentText} />
              ) : (
                <>
                  <Ionicons name="send" size={14} color={palette.accentText} />
                  <Text style={[styles.broadcastSendText, { color: palette.accentText }]}>Send</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* Multi-Server Quick Switcher Modal */}
      {switcherOpen && (
      <Modal
        visible
        transparent
        animationType="fade"
        onRequestClose={() => setSwitcherOpen(false)}
      >
        <TouchableOpacity
          style={styles.modalBackdrop}
          activeOpacity={1}
          onPress={() => setSwitcherOpen(false)}
        >
          <View
            style={[
              styles.modalCard,
              { backgroundColor: palette.surface, borderColor: palette.border, maxHeight: '85%' },
            ]}
            onStartShouldSetResponder={() => true}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: palette.text }]}>{t('sessions.switchServer')}</Text>
              <TouchableOpacity onPress={() => setSwitcherOpen(false)}>
                <Ionicons name="close" size={20} color={palette.textMuted} />
              </TouchableOpacity>
            </View>

            <ScrollView style={styles.switcherScroll} contentContainerStyle={styles.switcherList}>
              {profiles.map(profile => (
                <ServerCard
                  key={profile.id}
                  profile={profile}
                  selected={profile.id === activeProfile?.id}
                  currentUrl={config?.url}
                  onSelect={() => {
                    setSwitcherOpen(false);
                    if (profile.id !== activeProfile?.id) void onSwitchProfile(profile.id);
                  }}
                />
              ))}
            </ScrollView>

            <TouchableOpacity
              style={[
                styles.modalLinkBtn,
                { backgroundColor: `${palette.accent}22`, borderColor: `${palette.accent}55` },
              ]}
              onPress={() => {
                setSwitcherOpen(false);
                onOpenSettings();
              }}
            >
              <Ionicons name="settings-outline" size={16} color={palette.accent} />
              <Text style={[styles.modalLinkText, { color: palette.accent }]}>{t('sessions.manageServers')}</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </Modal>
      )}

      {/* Custom Launch Modal */}
      {launchTarget !== null && (() => {
        const DirectoryPicker = getDirectoryPicker();
        return (
      <Modal
        visible
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!launching) setLaunchTarget(null);
        }}
      >
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <TouchableOpacity
            style={StyleSheet.absoluteFill}
            activeOpacity={1}
            onPress={() => {
              if (!launching) setLaunchTarget(null);
            }}
          />
          <View
            style={[
              styles.modalCard,
              { backgroundColor: palette.surface, borderColor: palette.border, maxHeight: '88%' },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: palette.text }]}>
                {t('sessions.launchTitle', { name: launchTarget?.name ?? '' })}
              </Text>
              <TouchableOpacity
                onPress={() => {
                  if (!launching) setLaunchTarget(null);
                }}
              >
                <Ionicons name="close" size={20} color={palette.textMuted} />
              </TouchableOpacity>
            </View>

            <ScrollView
              style={styles.launchScroll}
              contentContainerStyle={styles.launchScrollContent}
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              <View style={styles.modalField}>
                <Text style={[styles.modalLabel, { color: palette.text }]}>{t('sessions.launchMode')}</Text>
                <View style={styles.segmentedRow}>
                  {availableLaunchModes.map((m) => {
                    const selected = launchMode === m.id;
                    return (
                      <TouchableOpacity
                        key={m.id}
                        onPress={() => setLaunchMode(m.id)}
                        style={[
                          styles.segmentedBtn,
                          { backgroundColor: palette.bg, borderColor: palette.border },
                          selected && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
                        ]}
                      >
                        <Text
                          style={[
                            styles.segmentedText,
                            { color: selected ? palette.accent : palette.textMuted },
                          ]}
                        >
                          {m.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              <View style={styles.modalField}>
                <Text style={[styles.modalLabel, { color: palette.text }]}>{t('sessions.launchNameLabel')}</Text>
                <TextInput
                  value={launchTitle}
                  onChangeText={setLaunchTitle}
                  placeholder={t('sessions.launchNamePlaceholder')}
                  placeholderTextColor={palette.textMuted}
                  style={[
                    styles.modalInput,
                    { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text },
                  ]}
                />
              </View>

              {launchTarget !== null && (
                <DirectoryPicker
                  ctx={launchPreviewCtx}
                  value={launchCwd}
                  onChange={setLaunchCwd}
                  paneCwd={launchTarget.cwd}
                />
              )}

              <View style={styles.modalField}>
                <Text style={[styles.modalLabel, { color: palette.text }]}>{t('sessions.launchCmdLabel')}</Text>
                <View
                  style={[
                    styles.modalInputRow,
                    { backgroundColor: palette.bg, borderColor: palette.border },
                  ]}
                >
                  <TextInput
                    value={launchCommand}
                    onChangeText={setLaunchCommand}
                    placeholder={t('sessions.launchCmdPlaceholder')}
                    placeholderTextColor={palette.textMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    spellCheck={false}
                    returnKeyType="go"
                    onSubmitEditing={() => void handleConfirmLaunch()}
                    style={[styles.modalInputInner, { color: palette.text }]}
                  />
                  {launchCommand.length > 0 && (
                    <TouchableOpacity
                      onPress={() => setLaunchCommand('')}
                      hitSlop={8}
                      accessibilityLabel="Clear"
                    >
                      <Ionicons name="close-circle" size={16} color={palette.textMuted} />
                    </TouchableOpacity>
                  )}
                </View>

                {launchCommandCandidates.length > 0 && (
                  <View
                    style={[
                      styles.cmdCandidateBox,
                      { backgroundColor: palette.bg, borderColor: palette.border },
                    ]}
                  >
                    <View
                      style={[
                        styles.cmdCandidateHeader,
                        { backgroundColor: palette.surfaceElevated, borderBottomColor: palette.border },
                      ]}
                    >
                      <Ionicons name="time-outline" size={12} color={palette.textMuted} />
                      <Text style={[styles.cmdCandidateHeaderText, { color: palette.textMuted }]}>
                        {t('sessions.launchCmdHistory')}
                      </Text>
                    </View>
                    <ScrollView
                      style={styles.cmdCandidateList}
                      nestedScrollEnabled
                      keyboardShouldPersistTaps="handled"
                      showsVerticalScrollIndicator
                    >
                      {launchCommandCandidates.map((cmd, idx) => {
                        const isSelected = launchCommand.trim() === cmd;
                        return (
                          <View
                            key={cmd}
                            style={[
                              styles.cmdCandidateRow,
                              idx < launchCommandCandidates.length - 1 && {
                                borderBottomWidth: StyleSheet.hairlineWidth,
                                borderBottomColor: palette.border,
                              },
                              isSelected && { backgroundColor: `${palette.accent}18` },
                            ]}
                          >
                            <TouchableOpacity
                              activeOpacity={0.7}
                              onPress={() => {
                                if (Platform.OS !== 'web') {
                                  Haptics.selectionAsync().catch(() => {});
                                }
                                setLaunchCommand(cmd);
                              }}
                              style={styles.cmdCandidateSelectBtn}
                            >
                              <Ionicons
                                name={isSelected ? 'checkmark-circle' : 'terminal-outline'}
                                size={14}
                                color={isSelected ? palette.accent : palette.textMuted}
                              />
                              <Text
                                numberOfLines={1}
                                style={[
                                  styles.cmdCandidateText,
                                  { color: isSelected ? palette.accent : palette.text },
                                ]}
                              >
                                {cmd}
                              </Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              activeOpacity={0.7}
                              hitSlop={8}
                              onPress={() => {
                                if (Platform.OS !== 'web') {
                                  Haptics.selectionAsync().catch(() => {});
                                }
                                setLaunchCommandHistory((prev) => removeLaunchCommandHistory(prev, cmd));
                                void removeLaunchCommandHistoryItem(cmd).catch(() => {});
                              }}
                              style={styles.cmdCandidateRemoveBtn}
                              accessibilityLabel={t('common.delete')}
                            >
                              <Ionicons name="close" size={14} color={palette.textMuted} />
                            </TouchableOpacity>
                          </View>
                        );
                      })}
                    </ScrollView>
                  </View>
                )}
              </View>
            </ScrollView>

            <DialogActions
              confirmText={t('common.launch')}
              busy={launching}
              onCancel={() => setLaunchTarget(null)}
              onConfirm={handleConfirmLaunch}
            />
          </View>
        </KeyboardAvoidingView>
      </Modal>
        );
      })()}

      {/* Rename Window Modal */}
      {renameTarget !== null && (
      <Modal
        visible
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
          <View
            style={[
              styles.modalCard,
              { backgroundColor: palette.surface, borderColor: palette.border },
            ]}
            onStartShouldSetResponder={() => true}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: palette.text }]}>{t('sessions.renameTitle')}</Text>
              <TouchableOpacity
                onPress={() => {
                  if (!renaming) setRenameTarget(null);
                }}
              >
                <Ionicons name="close" size={20} color={palette.textMuted} />
              </TouchableOpacity>
            </View>

            <View style={styles.modalField}>
              <Text style={[styles.modalLabel, { color: palette.text }]}>{t('sessions.renameLabel')}</Text>
              <TextInput
                value={renameText}
                onChangeText={setRenameText}
                placeholder={t('sessions.renamePlaceholder')}
                placeholderTextColor={palette.textMuted}
                autoFocus
                style={[
                  styles.modalInput,
                  { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text },
                ]}
                onSubmitEditing={handleConfirmRename}
              />
            </View>

            <DialogActions
              confirmText={t('common.save')}
              busy={renaming}
              confirmDisabled={!renameText.trim()}
              onCancel={() => setRenameTarget(null)}
              onConfirm={handleConfirmRename}
            />
          </View>
        </TouchableOpacity>
      </Modal>
      )}

      {confirmState !== null && (
      <ConfirmDialog
        visible
        title={confirmState.title}
        message={confirmState.message}
        confirmText={t('common.close')}
        destructive
        busy={confirmBusy}
        onCancel={() => {
          if (!confirmBusy) setConfirmState(null);
        }}
        onConfirm={async () => {
          if (!confirmState) return;
          setConfirmBusy(true);
          try {
            await confirmState.onConfirm();
          } finally {
            setConfirmBusy(false);
            setConfirmState(null);
          }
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
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#30363d',
    backgroundColor: '#161b22',
  },
  headerLeft: {
    flex: 1,
    paddingRight: 10,
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerTitle: {
    color: '#e6edf3',
    fontSize: 16,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  connectionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 5,
    marginTop: 5,
  },
  routeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 22,
    paddingHorizontal: 5,
    borderRadius: 3,
    borderWidth: 1,
    gap: 5,
  },
  routeLinkLed: {
    width: 4,
    height: 8,
    borderRadius: 1,
    shadowOpacity: 0.85,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 0 },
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
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  routeLatencyText: {
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  routeBadgeTextLan: {
    color: '#34d399',
  },
  routeBadgeTextRemote: {
    color: '#58a6ff',
  },
  pollMeterBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 22,
    paddingHorizontal: 5,
    borderRadius: 3,
    borderWidth: 1,
    gap: 5,
  },
  pollMeterLabel: {
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  pollMeterDivider: {
    width: 1,
    height: 10,
  },
  pollMeterBars: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2.5,
  },
  pollMeterSeg: {
    width: 3,
    height: 9,
    borderRadius: 1,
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
    backgroundColor: '#34d399',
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
    gap: 6,
  },
  autoRefreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 34,
    paddingHorizontal: 9,
    borderRadius: 10,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  autoRefreshBtnActive: {
    backgroundColor: '#05966922',
    borderColor: '#34d39966',
  },
  autoRefreshDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  autoRefreshDotOn: {
    backgroundColor: '#34d399',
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
    color: '#34d399',
  },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: '#30363d',
    backgroundColor: '#21262d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  displayModeBtnActive: {
    backgroundColor: '#1f6feb28',
    borderWidth: 1,
    borderColor: '#388bfd88',
  },
  selectModeBtnActive: {
    backgroundColor: '#1f6feb33',
    borderWidth: 1,
    borderColor: '#388bfd',
  },
  osTabBarWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'transparent',
    paddingVertical: 10,
    paddingRight: 14,
  },
  osTabBarContent: {
    paddingLeft: 14,
    paddingRight: 8,
    gap: 8,
    alignItems: 'center',
  },
  osTabPill: {
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 4,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
    maxWidth: 190,
  },
  osTabPillActive: {
    backgroundColor: '#1f6feb26',
    borderColor: '#58a6ff',
  },
  osTabRunningDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#34d399',
  },
  osTabLabel: {
    color: '#8b949e',
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  osTabLabelActive: {
    color: '#e6edf3',
    fontWeight: '700',
  },
  osTabCountBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 2.5,
    backgroundColor: '#21262d',
  },
  osTabCountBadgeActive: {
    backgroundColor: '#388bfd33',
  },
  osTabCountText: {
    color: '#8b949e',
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  osTabCountTextActive: {
    color: '#79c0ff',
  },
  osTabAddBtn: {
    width: 36,
    height: 36,
    borderRadius: 4,
    backgroundColor: '#1f6feb22',
    borderWidth: 1,
    borderColor: '#388bfd55',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 4,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 6,
    gap: 6,
    backgroundColor: '#0d1117',
  },
  filterText: {
    fontSize: 12,
    fontWeight: '600',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    gap: 8,
    paddingHorizontal: 10,
    borderRadius: 4,
    backgroundColor: '#161b22',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    color: '#e6edf3',
    fontSize: 14,
    padding: 0,
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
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
  chipInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  chipActive: {
    backgroundColor: '#1f6feb22',
    borderColor: '#388bfd',
  },
  chipPinnedActive: {
    backgroundColor: '#e3b34122',
    borderColor: '#e3b341',
  },
  chipText: {
    color: '#8b949e',
    fontSize: 12,
    fontWeight: '600',
  },
  chipTextActive: {
    color: '#79c0ff',
  },
  chipPinnedTextActive: {
    color: '#e3b341',
  },
  completionBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 14,
    marginTop: 10,
    paddingLeft: 12,
    paddingRight: 8,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: '#05966928',
    borderWidth: 1,
    borderColor: '#34d399',
    gap: 6,
  },
  completionContent: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  completionText: {
    color: '#7ee787',
    fontSize: 13,
    fontWeight: '600',
    flex: 1,
  },
  completionDismissBtn: {
    width: 26,
    height: 26,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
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
    backgroundColor: '#05966922',
    borderWidth: 1,
    borderColor: '#34d399',
  },
  noticeText: {
    color: '#6ee7b7',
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
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 8,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 5,
    backgroundColor: '#059669',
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
    flexGrow: 1,
    padding: 14,
    gap: 16,
  },
  pagerContent: {
    paddingTop: 0,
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
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 3,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  errorActionText: {
    color: '#e6edf3',
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  errorStateDesc: {
    color: '#ff7b72',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  errorStateActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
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
    borderRadius: 5,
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
    gap: 8,
  },
  instanceHeaderTitleRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  instanceHeader: {
    color: '#8b949e',
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    flexShrink: 1,
  },
  backendBadge: {
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  backendBadgeText: {
    fontFamily: MONO_FONT,
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  osTabBackendTag: {
    fontFamily: MONO_FONT,
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.4,
    opacity: 0.85,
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
  pinnedSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 4,
  },
  pinnedSectionTitle: {
    color: '#e3b341',
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  card: {
    backgroundColor: '#161b22',
    borderRadius: 5,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: '#30363d',
    gap: 6,
  },
  portTag: {
    fontFamily: MONO_FONT,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  cardPinned: {
    borderColor: '#e3b34155',
  },
  cardSelected: {
    borderColor: '#58a6ff',
    backgroundColor: '#1f6feb18',
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardTopRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pinBtn: {
    width: 24,
    height: 24,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badges: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  procBadge: {
    flexShrink: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 6,
    paddingVertical: 2.5,
    borderRadius: 3,
    borderWidth: 1,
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
    backgroundColor: '#34d399',
  },
  dotAttention: {
    backgroundColor: '#d29922',
  },
  dotIdle: {
    backgroundColor: '#6e7681',
  },
  procBadgeText: {
    flexShrink: 1,
    color: '#c9d1d9',
    fontSize: 12,
    fontWeight: '600',
  },
  procBadgeTextAI: {
    color: '#79c0ff',
  },
  focusedTag: {
    fontFamily: MONO_FONT,
    color: '#34d399',
    fontSize: 10,
    fontWeight: '700',
  },
  dims: {
    fontFamily: MONO_FONT,
    color: '#6e7681',
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  cardTitle: {
    color: '#e6edf3',
    fontSize: 16,
    fontWeight: '600',
    lineHeight: 22,
  },
  previewBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 3,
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
    lineHeight: 17,
    fontFamily: MONO_FONT,
  },
  cardBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 2,
  },
  cardCwd: {
    fontFamily: MONO_FONT,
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
    width: 34,
    height: 34,
    borderRadius: 4,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sessionContext: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  sessionContextText: {
    fontSize: 12,
    flexShrink: 1,
  },
  activeOsHeaderLeft: {
    flex: 1,
    paddingRight: 8,
  },
  kittyTabGroup: {
    gap: 8,
  },
  kittyTabGroupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    gap: 8,
  },
  kittyTabGroupTitleRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  kittyTabGroupTitle: {
    color: '#c9d1d9',
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  kittyTabGroupMeta: {
    color: '#6e7681',
    fontSize: 11,
    fontWeight: '600',
  },
  kittyTabGroupActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  kittyTabMiniBtn: {
    width: 32,
    height: 32,
    borderRadius: 4,
    backgroundColor: '#161b22',
    borderWidth: 1,
    borderColor: '#30363d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  kittyTabGroupBody: {
    gap: 8,
  },
  otherWindowJumpRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginTop: 6,
  },
  otherWindowJumpBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#1f6feb22',
    borderWidth: 1,
    borderColor: '#388bfd88',
  },
  otherWindowJumpText: {
    color: '#79c0ff',
    fontSize: 13,
    fontWeight: '600',
  },
  gridContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 10,
  },
  gridCard: {
    width: '48.5%',
    backgroundColor: '#161b22',
    borderRadius: 5,
    padding: 10,
    borderWidth: 1,
    borderColor: '#30363d',
    gap: 6,
    minHeight: 132,
  },
  gridCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
  },
  gridBadges: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    overflow: 'hidden',
  },
  gridProcBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 3,
    borderWidth: 1,
    backgroundColor: '#21262d',
    flexShrink: 1,
  },
  gridProcBadgeText: {
    color: '#c9d1d9',
    fontSize: 11,
    fontWeight: '600',
    flexShrink: 1,
  },
  gridPinBtn: {
    width: 22,
    height: 22,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gridCardTitle: {
    color: '#e6edf3',
    fontSize: 14,
    fontWeight: '600',
    lineHeight: 20,
  },
  gridPreviewBox: {
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 3,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#21262d',
    flexGrow: 1,
  },
  gridPreviewText: {
    color: '#9da7b3',
    fontSize: 11,
    lineHeight: 15,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  gridSpacer: {
    flexGrow: 1,
  },
  gridCardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    marginTop: 2,
  },
  gridCardCwd: {
    color: '#8b949e',
    fontSize: 11,
    flex: 1,
  },
  gridFocusedDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#34d399',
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
  switcherScroll: {
    flexShrink: 1,
  },
  switcherList: {
    gap: 8,
  },
  launchScroll: {
    flexShrink: 1,
  },
  launchScrollContent: {
    gap: 14,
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
  modalInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    gap: 8,
  },
  modalInputInner: {
    flex: 1,
    paddingVertical: 10,
    fontSize: 14,
  },
  cmdCandidateBox: {
    borderRadius: 10,
    borderWidth: 1,
    overflow: 'hidden',
  },
  cmdCandidateHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderBottomWidth: 1,
  },
  cmdCandidateHeaderText: {
    fontSize: 11,
    fontWeight: '600',
  },
  cmdCandidateList: {
    maxHeight: 128,
  },
  cmdCandidateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 10,
    paddingRight: 6,
  },
  cmdCandidateSelectBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
  },
  cmdCandidateText: {
    flex: 1,
    fontFamily: MONO_FONT,
    fontSize: 12,
  },
  cmdCandidateRemoveBtn: {
    padding: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentedRow: {
    flexDirection: 'row',
    gap: 6,
  },
  segmentedBtn: {
    flex: 1,
    paddingVertical: 9,
    paddingHorizontal: 4,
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
    fontSize: 12,
    fontWeight: '600',
  },
  segmentedTextActive: {
    color: '#79c0ff',
  },
  broadcastBar: {
    borderTopWidth: 1,
    borderTopColor: '#30363d',
    backgroundColor: '#161b22',
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 12,
    gap: 10,
  },
  broadcastTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  broadcastCountRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  broadcastCountDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#58a6ff',
  },
  broadcastCountText: {
    color: '#e6edf3',
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  broadcastQuickActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  broadcastPillBtn: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  broadcastPillText: {
    color: '#c9d1d9',
    fontSize: 12,
    fontWeight: '600',
  },
  broadcastCtrlCBtn: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#f8514922',
    borderWidth: 1,
    borderColor: '#f8514988',
  },
  broadcastCtrlCText: {
    color: '#ff7b72',
    fontSize: 12,
    fontWeight: '700',
  },
  broadcastInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  broadcastInput: {
    flex: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
    color: '#e6edf3',
    fontSize: 14,
  },
  broadcastSendBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#1f6feb',
    minWidth: 74,
  },
  broadcastSendText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '700',
  },
  broadcastBtnDisabled: {
    opacity: 0.45,
  },
});
