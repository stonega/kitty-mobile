import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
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
import { Ionicons } from '@expo/vector-icons';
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
  setWindowTitle,
} from '../lib/api';
import { loadPinnedWindows, savePinnedWindows } from '../lib/storage';
import { useAppTheme } from '../lib/appTheme';
import { notifyAgentCompleted } from '../lib/notifications';
import { KittyLoader } from '../components/KittyLoader';
import { ConfirmDialog } from '../components/ConfirmDialog';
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
  activeRoute?: RouteType | null;
  activeLatencyMs?: number | null;
  onRouteResolved?: (url: string, route: RouteType, latencyMs?: number | null) => void;
  profiles: ServerProfile[];
  activeProfile: ServerProfile | null;
  onSwitchProfile: (profileId: string) => Promise<void>;
  homeLayout: HomeLayoutMode;
  displayMode: SessionDisplayMode;
  onChangeDisplayMode: (mode: SessionDisplayMode) => void;
  notificationsEnabled?: boolean;
  onSelectWindow: (selected: SelectedWindow) => void;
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

type FilterMode = 'all' | 'pinned' | 'ai' | 'running';
type LaunchMode = 'tab' | 'window' | 'hsplit' | 'vsplit';

const LAUNCH_MODES: {
  id: LaunchMode;
  label: string;
  type: 'tab' | 'window';
  location?: 'hsplit' | 'vsplit';
  notice: string;
}[] = [
  { id: 'tab', label: 'Tab', type: 'tab', notice: '已新建标签页' },
  { id: 'window', label: 'Window', type: 'window', notice: '已新建窗口' },
  { id: 'hsplit', label: 'Split H', type: 'window', location: 'hsplit', notice: '已新建水平分屏' },
  { id: 'vsplit', label: 'Split V', type: 'window', location: 'vsplit', notice: '已新建垂直分屏' },
];

const AI_APPS = new Set(['codex', 'agy', 'claude', 'opencode', 'gemini', 'aider']);

function getWindowKey(socket: string, windowId: number): string {
  return `${socket}::${windowId}`;
}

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
  activeRoute,
  activeLatencyMs,
  onRouteResolved,
  profiles,
  activeProfile,
  onSwitchProfile,
  homeLayout,
  displayMode,
  onChangeDisplayMode,
  notificationsEnabled = true,
  onSelectWindow,
  onOpenSettings,
}: SessionsScreenProps) {
  const palette = useAppTheme();
  const [instances, setInstances] = useState<KittyInstance[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [refreshTick, setRefreshTick] = useState(1);
  const inFlightRef = useRef(false);

  // Pinned windows state (`${socket}::${windowId}`)
  const [pinnedKeys, setPinnedKeys] = useState<string[]>([]);
  const pinnedSet = useMemo(() => new Set(pinnedKeys), [pinnedKeys]);

  // Background agent completion alert state (running -> idle on auto-refresh)
  const [completionAlert, setCompletionAlert] = useState<{
    title: string;
    selected: SelectedWindow;
  } | null>(null);
  const prevRunningRef = useRef<Map<string, boolean>>(new Map());
  const hasBaselineRef = useRef(false);
  const completionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Search & Filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);

  // Selected OS Window tab key for `tabs` home layout
  const [selectedOsWindowKey, setSelectedOsWindowKey] = useState<string | null>(null);

  // Profile quick-switcher modal
  const [switcherOpen, setSwitcherOpen] = useState(false);

  // Multi-select & broadcast mode state
  const [selectMode, setSelectMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const [broadcastText, setBroadcastText] = useState('');
  const [broadcasting, setBroadcasting] = useState(false);

  // Custom Launch modal state
  const [launchTarget, setLaunchTarget] = useState<{ socket: string; name: string } | null>(null);
  const [launchMode, setLaunchMode] = useState<LaunchMode>('tab');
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

  const exitSelectMode = useCallback(() => {
    setSelectMode(false);
    setSelectedKeys([]);
    setBroadcastText('');
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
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

  useEffect(() => {
    loadPinnedWindows()
      .then((keys) => setPinnedKeys(keys))
      .catch(() => {});
  }, []);

  useEffect(() => {
    return () => {
      if (completionTimerRef.current) {
        clearTimeout(completionTimerRef.current);
      }
    };
  }, []);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 2200);
  }, []);

  const triggerCompletionAlert = useCallback(
    (title: string, selected: SelectedWindow) => {
      if (Platform.OS !== 'web') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      }
      if (notificationsEnabled) {
        void notifyAgentCompleted(title, selected);
      }
      setCompletionAlert({ title, selected });
      if (completionTimerRef.current) {
        clearTimeout(completionTimerRef.current);
      }
      completionTimerRef.current = setTimeout(() => {
        setCompletionAlert(null);
        completionTimerRef.current = null;
      }, 8000);
    },
    [notificationsEnabled]
  );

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
        let targetConfig = config;
        if (isRefresh) {
          const resolved = await resolveBestEndpoint(config);
          onRouteResolved?.(resolved.url, resolved.route, resolved.latencyMs ?? null);
          targetConfig = { ...config, url: resolved.url };
        }
        let res;
        try {
          res = await fetchSessions(targetConfig);
        } catch (firstErr) {
          if (!isRefresh && (config.localUrl || config.remoteUrl)) {
            const resolved = await resolveBestEndpoint(config);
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
        const nextInstances = res.instances || [];

        const nextRunning = new Map<string, boolean>();
        let completed: { title: string; selected: SelectedWindow } | null = null;
        for (const inst of nextInstances) {
          for (const osw of inst.os_windows) {
            for (const tab of osw.tabs) {
              for (const win of tab.windows) {
                const key = getWindowKey(inst.socket, win.id);
                const badge = getWindowBadge(win);
                nextRunning.set(key, badge.isRunning);
                if (
                  silent &&
                  hasBaselineRef.current &&
                  prevRunningRef.current.get(key) === true &&
                  !badge.isRunning &&
                  !completed
                ) {
                  completed = {
                    title: win.title || tab.title || `Window #${win.id}`,
                    selected: {
                      socket: inst.socket,
                      instanceName: inst.name,
                      tabTitle: tab.title,
                      window: win,
                    },
                  };
                }
              }
            }
          }
        }
        prevRunningRef.current = nextRunning;
        hasBaselineRef.current = true;

        setInstances(nextInstances);
        if (completed) {
          triggerCompletionAlert(completed.title, completed.selected);
        }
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
    [config, onRouteResolved, triggerCompletionAlert]
  );

  useEffect(() => {
    setInstances([]);
    prevRunningRef.current.clear();
    hasBaselineRef.current = false;
    setCompletionAlert(null);
    setSelectMode(false);
    setSelectedKeys([]);
    setBroadcastText('');
    setSelectedOsWindowKey(null);
    load(false);
  }, [load]);

  useEffect(() => {
    if (!config || !autoRefresh) {
      setRefreshTick(0);
      return;
    }
    setRefreshTick(1);
    let step = 1;
    const timer = setInterval(() => {
      step = step >= 5 ? 1 : step + 1;
      setRefreshTick(step);
      if (step === 5) {
        void load(false, true);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [config, autoRefresh, load]);

  const counts = useMemo(() => {
    let all = 0;
    let pinned = 0;
    let ai = 0;
    let running = 0;
    for (const inst of instances) {
      for (const osw of inst.os_windows) {
        for (const tab of osw.tabs) {
          for (const win of tab.windows) {
            all += 1;
            if (pinnedSet.has(getWindowKey(inst.socket, win.id))) pinned += 1;
            const b = getWindowBadge(win);
            if (b.isAI) ai += 1;
            if (b.isRunning) running += 1;
          }
        }
      }
    }
    return { all, pinned, ai, running };
  }, [instances, pinnedSet]);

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
  }, [instances, searchQuery, filterMode, pinnedSet]);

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
        const shortName = inst.name.trim() || 'Kitty';
        const label = !multiInstance
          ? `Window ${idx + 1}`
          : multiOsWindows
            ? `${shortName} · W${idx + 1}`
            : shortName;

        items.push({
          key,
          socket: inst.socket,
          instanceName: inst.name,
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
    return osWindowItems.find((item) => item.osWindow.is_focused) ?? osWindowItems[0];
  }, [osWindowItems, selectedOsWindowKey]);

  const { width: windowWidth } = useWindowDimensions();
  const pageWidth = Math.max(1, windowWidth);
  const osTabBarScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const osPagerRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const osTabLayoutsRef = useRef<Record<string, { x: number; width: number }>>({});
  const osTabBarWidthRef = useRef<number>(0);
  const pagerDragStartIdxRef = useRef<number>(0);

  // Custom zero-native-spinner Kitty pull-to-refresh
  const pullHeight = useRef(new Animated.Value(0)).current;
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
    if (refreshing) {
      setPullStateSynced('refreshing');
      Animated.timing(pullHeight, {
        toValue: 54,
        duration: 160,
        useNativeDriver: false,
      }).start();
    } else if (pullStateRef.current === 'refreshing') {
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
        osPagerRef.current.scrollTo({ x: idx * pageWidth, animated: animatePager });
      }
    },
    [osWindowItems, pageWidth]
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
    if (homeLayout !== 'tabs' || filterMode === 'pinned' || !activeOsWindow?.key) return;
    const idx = osWindowItems.findIndex((item) => item.key === activeOsWindow.key);
    if (idx >= 0 && osPagerRef.current) {
      osPagerRef.current.scrollTo({ x: idx * pageWidth, animated: false });
    }
  }, [pageWidth, homeLayout, filterMode]);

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
        setError(err instanceof Error ? err.message : '广播发送失败');
      } finally {
        setBroadcasting(false);
      }
    },
    [config, broadcasting, selectedTargets, showNotice]
  );

  const openLaunchDialog = (inst: KittyInstance) => {
    setLaunchTarget({ socket: inst.socket, name: inst.name });
    setLaunchMode('tab');
    setLaunchTitle('');
    setLaunchCwd('');
  };

  const handleConfirmLaunch = async () => {
    if (!config || !launchTarget || launching) return;
    setLaunching(true);
    setError(null);
    try {
      const modeConfig = LAUNCH_MODES.find((m) => m.id === launchMode) ?? LAUNCH_MODES[0];
      await launchWindow(config, launchTarget.socket, {
        type: modeConfig.type,
        location: modeConfig.location,
        title: launchTitle.trim() || undefined,
        cwd: launchCwd.trim() || undefined,
      });
      setLaunchTarget(null);
      await load(true);
      showNotice(modeConfig.notice);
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

  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmText: string;
    icon: 'close-circle-outline' | 'trash-outline';
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const handleCloseWindow = (socket: string, win: KittyWindow, fallbackTitle: string) => {
    if (!config || busyWindowKey) return;
    const displayTitle = win.title || fallbackTitle || `Window #${win.id}`;
    setConfirmState({
      title: '关闭窗口',
      message: `确定要在电脑上关闭「${displayTitle}」吗？`,
      confirmText: '关闭',
      icon: 'close-circle-outline',
      onConfirm: async () => {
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
    });
  };

  const handleFocusTab = async (socket: string, tab: KittyTab) => {
    if (!config || busyWindowKey) return;
    const key = `${socket}-tab-${tab.id}`;
    setBusyWindowKey(key);
    setError(null);
    try {
      await focusTab(config, socket, tab.id);
      showNotice(`已在桌面切换标签页：${tab.title || `Tab #${tab.id}`}`);
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换标签页失败');
    } finally {
      setBusyWindowKey(null);
    }
  };

  const handleCloseTab = (socket: string, tab: KittyTab) => {
    if (!config || busyWindowKey) return;
    const displayTitle = tab.title || `Tab #${tab.id}`;
    setConfirmState({
      title: '关闭标签页',
      message: `确定要在电脑上关闭标签页「${displayTitle}」及其所有分屏吗？`,
      confirmText: '关闭',
      icon: 'close-circle-outline',
      onConfirm: async () => {
        const key = `${socket}-tab-${tab.id}`;
        setBusyWindowKey(key);
        setError(null);
        try {
          await closeTab(config, socket, tab.id);
          showNotice(`已关闭标签页：${displayTitle}`);
          await load(true);
        } catch (err) {
          setError(err instanceof Error ? err.message : '关闭标签页失败');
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
    const winKey = getWindowKey(inst.socket, win.id);
    const busyKey = `${inst.socket}-${win.id}`;
    const isBusy = busyWindowKey === busyKey;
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
            instanceName: inst.name,
            tabTitle: tab.title,
            window: win,
          });
        }}
        style={[
          styles.card,
          { backgroundColor: palette.surface, borderColor: palette.border },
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
            <View
              style={[
                styles.procBadge,
                { backgroundColor: palette.surfaceElevated },
                badge.isAI && {
                  backgroundColor: `${palette.accent}22`,
                  borderWidth: 1,
                  borderColor: `${palette.accent}66`,
                },
              ]}
            >
              <View
                style={[
                  styles.statusDot,
                  badge.isRunning
                    ? { backgroundColor: palette.success }
                    : win.needs_attention
                      ? { backgroundColor: palette.warning }
                      : { backgroundColor: palette.textMuted },
                ]}
              />
              <Text
                style={[
                  styles.procBadgeText,
                  { color: badge.isAI ? palette.accent : palette.text },
                ]}
              >
                {badge.label}
              </Text>
            </View>
            {displayTabBadge && (
              <View
                style={[
                  styles.tabTitlePill,
                  { backgroundColor: palette.bg, borderColor: palette.border },
                ]}
              >
                <Ionicons name="browsers-outline" size={11} color={palette.textMuted} />
                <Text style={[styles.tabTitlePillText, { color: palette.textMuted }]} numberOfLines={1}>
                  {cleanTabTitle}
                </Text>
              </View>
            )}
            {win.is_focused && <Text style={[styles.focusedTag, { color: palette.success }]}>ACTIVE</Text>}
            {showInstanceTag && (
              <Text style={[styles.instanceTag, { color: palette.textMuted }]} numberOfLines={1}>
                {inst.name}
              </Text>
            )}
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

        <Text style={[styles.cardTitle, { color: palette.text }]} numberOfLines={2}>
          {win.title || tab.title || `Window #${win.id}`}
        </Text>

        {Boolean(win.preview_line?.trim()) && (
          <View
            style={[
              styles.previewBox,
              { backgroundColor: palette.bg, borderColor: palette.border },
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
          <Text style={[styles.cardCwd, { color: palette.textMuted }]} numberOfLines={1}>
            {win.cwd ? formatCwd(win.cwd) : ''}
          </Text>

          <View style={styles.cardActions}>
            {isBusy ? (
              <ActivityIndicator size="small" color={palette.accent} />
            ) : (
              <>
                <TouchableOpacity
                  onPress={() => handleFocusWindow(inst.socket, win)}
                  style={[
                    styles.cardActionBtn,
                    { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                  ]}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                  accessibilityLabel="Focus on Desktop"
                >
                  <Ionicons name="desktop-outline" size={15} color={palette.textMuted} />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => openRenameDialog(inst.socket, win, tab.title)}
                  style={[
                    styles.cardActionBtn,
                    { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                  ]}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                  accessibilityLabel="Rename Window"
                >
                  <Ionicons name="create-outline" size={15} color={palette.textMuted} />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => handleCloseWindow(inst.socket, win, tab.title)}
                  style={[
                    styles.cardActionBtn,
                    { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                  ]}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                  accessibilityLabel="Close Window"
                >
                  <Ionicons name="close-circle-outline" size={16} color={palette.danger} />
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
            instanceName: inst.name,
            tabTitle: tab.title,
            window: win,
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
                { backgroundColor: palette.surfaceElevated },
                badge.isAI && {
                  backgroundColor: `${palette.accent}22`,
                  borderWidth: 1,
                  borderColor: `${palette.accent}66`,
                },
              ]}
            >
              <View
                style={[
                  styles.statusDot,
                  badge.isRunning
                    ? { backgroundColor: palette.success }
                    : win.needs_attention
                      ? { backgroundColor: palette.warning }
                      : { backgroundColor: palette.textMuted },
                ]}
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
            {totalPanes > 1 && paneIndex > 0 && (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 2,
                  paddingHorizontal: 5,
                  paddingVertical: 2,
                  borderRadius: 5,
                  borderWidth: 1,
                  backgroundColor: `${palette.accent}1a`,
                  borderColor: `${palette.accent}55`,
                }}
              >
                <Ionicons name="browsers-outline" size={10} color={palette.accent} />
                <Text
                  style={{
                    fontSize: 10,
                    fontWeight: '700',
                    color: palette.accent,
                    fontVariant: ['tabular-nums'],
                  }}
                >
                  {paneIndex}/{totalPanes}
                </Text>
              </View>
            )}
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

        {displayTabBadge && (
          <Text style={[styles.gridTabSubtitle, { color: palette.accent }]} numberOfLines={1}>
            {cleanTabTitle}
          </Text>
        )}

        <Text style={[styles.gridCardTitle, { color: palette.text }]} numberOfLines={2}>
          {win.title || tab.title || `Window #${win.id}`}
        </Text>

        {Boolean(win.preview_line?.trim()) ? (
          <View
            style={[
              styles.gridPreviewBox,
              { backgroundColor: palette.bg, borderColor: palette.border },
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
          <Text style={[styles.gridCardCwd, { color: palette.textMuted }]} numberOfLines={1}>
            {showInstanceTag && !win.cwd
              ? inst.name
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
            const displayTitle = activeHost || '未配置服务器';
            return canQuickSwitch ? (
              <TouchableOpacity
                onPress={() => setSwitcherOpen(true)}
                activeOpacity={0.75}
                style={styles.headerTitleRow}
              >
                <Text
                  style={[styles.headerTitle, { color: palette.text, flexShrink: 1 }]}
                  numberOfLines={1}
                >
                  {displayTitle}
                </Text>
                <Ionicons name="chevron-down" size={16} color={palette.textMuted} />
              </TouchableOpacity>
            ) : (
              <View style={styles.headerTitleRow}>
                <Text
                  style={[styles.headerTitle, { color: palette.text, flexShrink: 1 }]}
                  numberOfLines={1}
                >
                  {displayTitle}
                </Text>
              </View>
            );
          })()}
          {config && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
              {activeRoute && (
                <View
                  style={[
                    styles.routeBadge,
                    activeRoute === 'lan'
                      ? { backgroundColor: `${palette.success}26`, borderColor: `${palette.success}55` }
                      : { backgroundColor: `${palette.accent}26`, borderColor: `${palette.accent}55` },
                  ]}
                >
                  <Text
                    style={[
                      styles.routeBadgeText,
                      activeRoute === 'lan'
                        ? { color: palette.success }
                        : { color: palette.accent },
                    ]}
                  >
                    {activeRoute === 'lan' ? 'LAN' : 'REMOTE'}
                    {typeof activeLatencyMs === 'number' ? ` ${Math.round(activeLatencyMs)}ms` : ''}
                  </Text>
                </View>
              )}
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => {
                  if (Platform.OS !== 'web') {
                    Haptics.selectionAsync().catch(() => {});
                  }
                  setAutoRefresh((prev) => !prev);
                }}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  height: 20,
                  gap: 3,
                  paddingHorizontal: 7,
                  borderRadius: 6,
                  borderWidth: 1,
                  backgroundColor: autoRefresh ? `${palette.success}18` : palette.surfaceElevated,
                  borderColor: autoRefresh ? `${palette.success}55` : palette.border,
                }}
                accessibilityLabel={
                  autoRefresh ? 'Pause 5s auto-refresh' : 'Enable 5s auto-refresh'
                }
              >
                {[1, 2, 3, 4, 5].map((idx) => {
                  const lit = autoRefresh && refreshTick >= idx;
                  return (
                    <View
                      key={idx}
                      style={{
                        width: 4,
                        height: 8,
                        borderRadius: 2,
                        backgroundColor: lit
                          ? palette.success
                          : autoRefresh
                            ? `${palette.success}30`
                            : `${palette.textMuted}40`,
                      }}
                    />
                  );
                })}
              </TouchableOpacity>
            </View>
          )}
        </View>
        <View style={styles.headerActions}>
          {config && (
            <>
              <TouchableOpacity
                onPress={handleToggleDisplayMode}
                style={[
                  styles.iconBtn,
                  { backgroundColor: palette.surfaceElevated },
                  displayMode === 'grid' && {
                    backgroundColor: `${palette.accent}28`,
                    borderWidth: 1,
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
                  { backgroundColor: palette.surfaceElevated },
                  selectMode && {
                    backgroundColor: `${palette.accent}33`,
                    borderWidth: 1,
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
              <TouchableOpacity
                onPress={() => load(true)}
                style={[styles.iconBtn, { backgroundColor: palette.surfaceElevated }]}
              >
                <Ionicons name="refresh" size={19} color={palette.text} />
              </TouchableOpacity>
            </>
          )}
          <TouchableOpacity
            onPress={onOpenSettings}
            style={[styles.iconBtn, { backgroundColor: palette.surfaceElevated }]}
          >
            <Ionicons name="settings-outline" size={19} color={palette.text} />
          </TouchableOpacity>
        </View>
      </View>

      {config && instances.length > 0 && (
        <View
          style={[
            styles.toolbar,
            {
              backgroundColor: palette.bg,
              borderBottomColor: palette.border,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
            },
          ]}
        >
          <View
            style={[
              styles.searchBox,
              { flex: 1, backgroundColor: palette.surface, borderColor: palette.border },
            ]}
          >
            <Ionicons name="search" size={16} color={palette.textMuted} />
            <TextInput
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="搜索标题、目录或进程..."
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
                    : '筛选';
            return (
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => setFilterMenuOpen(true)}
                style={{
                  height: 38,
                  paddingHorizontal: 11,
                  borderRadius: 10,
                  borderWidth: 1,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 5,
                  backgroundColor: isFiltered ? `${activeTint}22` : palette.surface,
                  borderColor: isFiltered ? activeTint : palette.border,
                }}
                accessibilityLabel="Filter sessions"
              >
                <Ionicons
                  name={isFiltered ? 'funnel' : 'funnel-outline'}
                  size={15}
                  color={isFiltered ? activeTint : palette.textMuted}
                />
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: '600',
                    color: isFiltered ? activeTint : palette.textMuted,
                  }}
                >
                  {filterLabel}
                </Text>
              </TouchableOpacity>
            );
          })()}
        </View>
      )}

      <Modal
        visible={filterMenuOpen}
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
              <Text style={[styles.modalTitle, { color: palette.text }]}>筛选会话</Text>
              <TouchableOpacity onPress={() => setFilterMenuOpen(false)}>
                <Ionicons name="close" size={20} color={palette.textMuted} />
              </TouchableOpacity>
            </View>
            {(
              [
                { id: 'all', label: '全部会话 (All)', count: counts.all, icon: 'layers-outline' as const },
                { id: 'pinned', label: '已置顶 (Pinned)', count: counts.pinned, icon: 'star-outline' as const },
                { id: 'ai', label: 'AI 代理 (Codex / agy)', count: counts.ai, icon: 'sparkles-outline' as const },
                { id: 'running', label: '运行中 (Running)', count: counts.running, icon: 'radio-button-on-outline' as const },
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

      {config && homeLayout === 'tabs' && osWindowItems.length > 0 && (
        <View
          style={[
            styles.osTabBarWrapper,
            { backgroundColor: palette.surface, borderBottomColor: palette.border },
          ]}
        >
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
                    { backgroundColor: palette.bg, borderColor: palette.border },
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
              onPress={() => openLaunchDialog(activeOsWindow.inst)}
              style={[
                styles.osTabAddBtn,
                { backgroundColor: `${palette.accent}22`, borderColor: `${palette.accent}55` },
              ]}
              accessibilityLabel={`New window or tab in ${activeOsWindow.label}`}
            >
              <Ionicons name="add" size={18} color={palette.accent} />
            </TouchableOpacity>
          )}
        </View>
      )}

      {completionAlert && (
        <View
          style={[
            styles.completionBanner,
            { backgroundColor: `${palette.success}28`, borderColor: palette.success },
          ]}
        >
          <TouchableOpacity
            style={styles.completionContent}
            activeOpacity={0.75}
            onPress={() => {
              const target = completionAlert.selected;
              setCompletionAlert(null);
              if (completionTimerRef.current) {
                clearTimeout(completionTimerRef.current);
                completionTimerRef.current = null;
              }
              onSelectWindow(target);
            }}
          >
            <Ionicons name="checkmark-done-circle" size={18} color={palette.success} />
            <Text style={[styles.completionText, { color: palette.success }]} numberOfLines={2}>
              "{completionAlert.title}" 已完成 — 点击查看
            </Text>
            <Ionicons name="chevron-forward" size={16} color={palette.success} />
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => {
              setCompletionAlert(null);
              if (completionTimerRef.current) {
                clearTimeout(completionTimerRef.current);
                completionTimerRef.current = null;
              }
            }}
            style={styles.completionDismissBtn}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityLabel="Dismiss completion alert"
          >
            <Ionicons name="close" size={16} color={palette.textMuted} />
          </TouchableOpacity>
        </View>
      )}

      {notice && (
        <View
          style={[
            styles.noticeBanner,
            { backgroundColor: `${palette.success}22`, borderColor: palette.success },
          ]}
        >
          <Ionicons name="checkmark-circle" size={16} color={palette.success} />
          <Text style={[styles.noticeText, { color: palette.success }]} numberOfLines={1}>
            {notice}
          </Text>
        </View>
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
            blinkOnly
            eyeColor={palette.surface}
            label={
              pullState === 'refreshing'
                ? '正在刷新 Kitty 会话...'
                : pullState === 'ready'
                  ? '松开刷新 Kitty 会话'
                  : '下拉刷新'
            }
          />
        )}
      </Animated.View>

      {!config ? (
        <View style={styles.center}>
          <Ionicons name="terminal-outline" size={48} color={palette.accent} />
          <Text style={[styles.emptyTitle, { color: palette.text }]}>连接到电脑上的 Kitty</Text>
          <Text style={[styles.emptyDesc, { color: palette.textMuted }]}>
            在电脑运行 kitty-bridge，然后扫码或手动填入公网地址与 Token。
          </Text>
          <TouchableOpacity
            onPress={onOpenSettings}
            style={[styles.primaryBtn, { backgroundColor: palette.accent }]}
          >
            <Text style={[styles.primaryBtnText, { color: palette.accentText }]}>去配置连接</Text>
          </TouchableOpacity>
        </View>
      ) : loading && instances.length === 0 ? (
        <View style={styles.center}>
          <KittyLoader size="lg" label="正在唤醒 Kitty 会话..." />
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
                style={{ width: pageWidth, flex: 1 }}
                contentContainerStyle={styles.listContent}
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
                  <View
                    style={[
                      styles.errorBanner,
                      { backgroundColor: `${palette.danger}22`, borderColor: palette.danger },
                    ]}
                  >
                    <Ionicons name="alert-circle" size={18} color={palette.danger} />
                    <Text style={[styles.errorText, { color: palette.danger }]}>{error}</Text>
                    <View style={styles.errorBannerActions}>
                      <TouchableOpacity
                        onPress={() => load(true)}
                        style={[
                          styles.errorActionBtn,
                          { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                        ]}
                      >
                        <Text style={[styles.errorActionText, { color: palette.text }]}>重试</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={onOpenSettings}
                        style={[
                          styles.errorActionBtn,
                          { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                        ]}
                      >
                        <Text style={[styles.errorActionText, { color: palette.text }]}>设置</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}

                {activeTabs.length === 0 ? (
                  isFilteringActive && otherMatchingWindows.length > 0 ? (
                    <View style={styles.center}>
                      <Ionicons name="browsers-outline" size={34} color={palette.textMuted} />
                      <Text style={[styles.emptyTitle, { color: palette.text }]}>当前窗口没有匹配的会话</Text>
                      <Text style={[styles.emptyDesc, { color: palette.textMuted }]}>
                        其他窗口中有匹配的会话，点击下方或左右滑动切换：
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
                      <Text style={[styles.emptyTitle, { color: palette.text }]}>没有匹配的会话</Text>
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
                        <Text style={[styles.secondaryBtnText, { color: palette.text }]}>清除筛选</Text>
                      </TouchableOpacity>
                    </View>
                  ) : null
                ) : (
                  <View style={styles.instanceSection}>
                    <View style={styles.instanceHeaderRow}>
                      <View style={styles.activeOsHeaderLeft}>
                        <Text
                          style={[styles.instanceHeader, { color: palette.textMuted }]}
                          numberOfLines={1}
                        >
                          {targetOsWindow.label} · {activeTabs.length} TABS
                        </Text>
                      </View>
                      <TouchableOpacity
                        onPress={() => openLaunchDialog(targetOsWindow.inst)}
                        style={[
                          styles.launchTabBtn,
                          { backgroundColor: `${palette.accent}22`, borderColor: `${palette.accent}55` },
                        ]}
                        accessibilityLabel={`New window or tab in ${targetOsWindow.instanceName}`}
                      >
                        <Ionicons name="add" size={18} color={palette.accent} />
                      </TouchableOpacity>
                    </View>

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
                                <View style={styles.kittyTabGroupActions}>
                                  {isTabBusy ? (
                                    <ActivityIndicator size="small" color={palette.accent} />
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
            <View
              style={[
                styles.errorBanner,
                { backgroundColor: `${palette.danger}22`, borderColor: palette.danger },
              ]}
            >
              <Ionicons name="alert-circle" size={18} color={palette.danger} />
              <Text style={[styles.errorText, { color: palette.danger }]}>{error}</Text>
              <View style={styles.errorBannerActions}>
                <TouchableOpacity
                  onPress={() => load(true)}
                  style={[
                    styles.errorActionBtn,
                    { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                  ]}
                >
                  <Text style={[styles.errorActionText, { color: palette.text }]}>重试</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={onOpenSettings}
                  style={[
                    styles.errorActionBtn,
                    { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                  ]}
                >
                  <Text style={[styles.errorActionText, { color: palette.text }]}>设置</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {error && instances.length === 0 && (
            <View style={styles.center}>
              <Ionicons name="cloud-offline-outline" size={44} color={palette.danger} />
              <Text style={[styles.emptyTitle, { color: palette.text }]}>无法连接到 Kitty Bridge</Text>
              <Text style={[styles.errorStateDesc, { color: palette.danger }]}>{error}</Text>
              <View style={styles.errorStateActions}>
                <TouchableOpacity
                  onPress={() => load(false)}
                  style={[styles.primaryBtn, { backgroundColor: palette.accent }]}
                >
                  <Text style={[styles.primaryBtnText, { color: palette.accentText }]}>重试连接</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={onOpenSettings}
                  style={[
                    styles.secondaryBtn,
                    { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                  ]}
                >
                  <Ionicons name="settings-outline" size={16} color={palette.text} />
                  <Text style={[styles.secondaryBtnText, { color: palette.text }]}>打开设置</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {instances.length === 0 && !error && (
            <View style={styles.center}>
              <Text style={[styles.emptyTitle, { color: palette.text }]}>没有发现活跃的 Kitty 窗口</Text>
              <Text style={[styles.emptyDesc, { color: palette.textMuted }]}>
                请确认电脑上 Kitty 已开启 allow_remote_control 与 listen_on。
              </Text>
            </View>
          )}

          {instances.length > 0 && !hasVisibleWindows && (searchQuery.trim() || filterMode !== 'all') && (
            <View style={styles.center}>
              <Ionicons name="filter-outline" size={36} color={palette.textMuted} />
              <Text style={[styles.emptyTitle, { color: palette.text }]}>没有匹配的会话</Text>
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
                <Text style={[styles.secondaryBtnText, { color: palette.text }]}>清除筛选</Text>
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
              ) : activeOsWindow ? (
                (() => {
                  const activeTabs = activeOsWindow.filteredOsWindow?.tabs ?? [];
                  const activeWindows = activeTabs.flatMap((tab) =>
                    tab.windows.map((win) => ({ tab, win }))
                  );
                  const otherMatchingWindows = osWindowItems.filter(
                    (item) => item.key !== activeOsWindow.key && item.matchingWindowCount > 0
                  );

                  if (activeTabs.length === 0) {
                    if (isFilteringActive && otherMatchingWindows.length > 0) {
                      return (
                        <View style={styles.center}>
                          <Ionicons name="browsers-outline" size={34} color={palette.textMuted} />
                          <Text style={[styles.emptyTitle, { color: palette.text }]}>当前窗口没有匹配的会话</Text>
                          <Text style={[styles.emptyDesc, { color: palette.textMuted }]}>
                            其他窗口中有匹配的会话，点击下方快速切换：
                          </Text>
                          <View style={styles.otherWindowJumpRow}>
                            {otherMatchingWindows.map((item) => (
                              <TouchableOpacity
                                key={item.key}
                                onPress={() => setSelectedOsWindowKey(item.key)}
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
                      );
                    }
                    return null;
                  }

                  return (
                    <View style={styles.instanceSection}>
                      <View style={styles.instanceHeaderRow}>
                        <View style={styles.activeOsHeaderLeft}>
                          <Text
                            style={[styles.instanceHeader, { color: palette.textMuted }]}
                            numberOfLines={1}
                          >
                            {activeOsWindow.label} · {activeTabs.length} TABS
                          </Text>
                        </View>
                        <TouchableOpacity
                          onPress={() => openLaunchDialog(activeOsWindow.inst)}
                          style={[
                            styles.launchTabBtn,
                            { backgroundColor: `${palette.accent}22`, borderColor: `${palette.accent}55` },
                          ]}
                          accessibilityLabel={`New window or tab in ${activeOsWindow.instanceName}`}
                        >
                          <Ionicons name="add" size={18} color={palette.accent} />
                        </TouchableOpacity>
                      </View>

                      {displayMode === 'grid' ? (
                        <View style={styles.gridContainer}>
                          {activeWindows.map(({ tab, win }) =>
                            renderGridWindowCard(activeOsWindow.inst, tab, win, false, true)
                          )}
                        </View>
                      ) : (
                        activeTabs.map((tab) => {
                          if (tab.windows.length > 1) {
                            const tabBusyKey = `${activeOsWindow.socket}-tab-${tab.id}`;
                            const isTabBusy = busyWindowKey === tabBusyKey;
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
                                  <View style={styles.kittyTabGroupActions}>
                                    {isTabBusy ? (
                                      <ActivityIndicator size="small" color={palette.accent} />
                                    ) : (
                                      <>
                                        <TouchableOpacity
                                          onPress={() => handleFocusTab(activeOsWindow.socket, tab)}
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
                                          onPress={() => handleCloseTab(activeOsWindow.socket, tab)}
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
                                </View>
                                <View style={styles.kittyTabGroupBody}>
                                  {tab.windows.map((win) =>
                                    renderWindowCard(activeOsWindow.inst, tab, win, false, false)
                                  )}
                                </View>
                              </View>
                            );
                          }

                          return tab.windows.map((win) =>
                            renderWindowCard(activeOsWindow.inst, tab, win, false, true)
                          );
                        })
                      )}
                    </View>
                  );
                })()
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
                return (
                  <View key={inst.socket} style={styles.instanceSection}>
                    <View style={styles.instanceHeaderRow}>
                      <Text style={[styles.instanceHeader, { color: palette.textMuted }]} numberOfLines={1}>
                        {inst.name}
                      </Text>
                      <TouchableOpacity
                        onPress={() => openLaunchDialog(inst)}
                        style={[
                          styles.launchTabBtn,
                          { backgroundColor: `${palette.accent}22`, borderColor: `${palette.accent}55` },
                        ]}
                        accessibilityLabel={`New window or tab in ${inst.name}`}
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
                <ActivityIndicator size="small" color={palette.accentText} />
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
          <View
            style={[
              styles.modalCard,
              { backgroundColor: palette.surface, borderColor: palette.border },
            ]}
            onStartShouldSetResponder={() => true}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: palette.text }]}>切换服务器</Text>
              <TouchableOpacity onPress={() => setSwitcherOpen(false)}>
                <Ionicons name="close" size={20} color={palette.textMuted} />
              </TouchableOpacity>
            </View>

            <View style={styles.switcherList}>
              {profiles.map((p) => {
                const isActive = p.id === activeProfile?.id;
                return (
                  <TouchableOpacity
                    key={p.id}
                    style={[
                      styles.switcherItem,
                      { backgroundColor: palette.bg, borderColor: palette.border },
                      isActive && { borderColor: palette.success },
                    ]}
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
                      color={isActive ? palette.success : palette.textMuted}
                    />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.switcherItemName, { color: palette.text }]} numberOfLines={1}>
                        {p.name}
                      </Text>
                      <Text style={[styles.switcherItemUrl, { color: palette.textMuted }]} numberOfLines={1}>
                        {p.url}
                      </Text>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>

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
              <Text style={[styles.modalLinkText, { color: palette.accent }]}>管理服务器配置</Text>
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
          <View
            style={[
              styles.modalCard,
              { backgroundColor: palette.surface, borderColor: palette.border },
            ]}
            onStartShouldSetResponder={() => true}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: palette.text }]}>
                新建终端 · {launchTarget?.name ?? ''}
              </Text>
              <TouchableOpacity
                onPress={() => {
                  if (!launching) setLaunchTarget(null);
                }}
              >
                <Ionicons name="close" size={20} color={palette.textMuted} />
              </TouchableOpacity>
            </View>

            <View style={styles.modalField}>
              <Text style={[styles.modalLabel, { color: palette.text }]}>打开方式</Text>
              <View style={styles.segmentedRow}>
                {LAUNCH_MODES.map((m) => {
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
              <Text style={[styles.modalLabel, { color: palette.text }]}>标题（可选）</Text>
              <TextInput
                value={launchTitle}
                onChangeText={setLaunchTitle}
                placeholder="例如：Claude Code"
                placeholderTextColor={palette.textMuted}
                style={[
                  styles.modalInput,
                  { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text },
                ]}
              />
            </View>

            <View style={styles.modalField}>
              <Text style={[styles.modalLabel, { color: palette.text }]}>工作目录 CWD（可选）</Text>
              <TextInput
                value={launchCwd}
                onChangeText={setLaunchCwd}
                placeholder="例如：~/projects/my-app"
                placeholderTextColor={palette.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={[
                  styles.modalInput,
                  { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text },
                ]}
              />
            </View>

            <View style={styles.modalFooter}>
              <TouchableOpacity
                onPress={() => setLaunchTarget(null)}
                disabled={launching}
                style={[styles.modalCancelBtn, { backgroundColor: palette.surfaceElevated }]}
              >
                <Text style={[styles.modalCancelText, { color: palette.text }]}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleConfirmLaunch}
                disabled={launching}
                style={[
                  styles.modalConfirmBtn,
                  { backgroundColor: palette.accent },
                  launching && { opacity: 0.6 },
                ]}
              >
                {launching ? (
                  <ActivityIndicator size="small" color={palette.accentText} />
                ) : (
                  <Text style={[styles.modalConfirmText, { color: palette.accentText }]}>启动</Text>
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
          <View
            style={[
              styles.modalCard,
              { backgroundColor: palette.surface, borderColor: palette.border },
            ]}
            onStartShouldSetResponder={() => true}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: palette.text }]}>重命名窗口</Text>
              <TouchableOpacity
                onPress={() => {
                  if (!renaming) setRenameTarget(null);
                }}
              >
                <Ionicons name="close" size={20} color={palette.textMuted} />
              </TouchableOpacity>
            </View>

            <View style={styles.modalField}>
              <Text style={[styles.modalLabel, { color: palette.text }]}>窗口标题</Text>
              <TextInput
                value={renameText}
                onChangeText={setRenameText}
                placeholder="输入新的窗口标题"
                placeholderTextColor={palette.textMuted}
                autoFocus
                style={[
                  styles.modalInput,
                  { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text },
                ]}
                onSubmitEditing={handleConfirmRename}
              />
            </View>

            <View style={styles.modalFooter}>
              <TouchableOpacity
                onPress={() => setRenameTarget(null)}
                disabled={renaming}
                style={[styles.modalCancelBtn, { backgroundColor: palette.surfaceElevated }]}
              >
                <Text style={[styles.modalCancelText, { color: palette.text }]}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleConfirmRename}
                disabled={renaming || !renameText.trim()}
                style={[
                  styles.modalConfirmBtn,
                  { backgroundColor: palette.accent },
                  (renaming || !renameText.trim()) && { opacity: 0.5 },
                ]}
              >
                {renaming ? (
                  <ActivityIndicator size="small" color={palette.accentText} />
                ) : (
                  <Text style={[styles.modalConfirmText, { color: palette.accentText }]}>保存</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </TouchableOpacity>
      </Modal>

      <ConfirmDialog
        visible={confirmState !== null}
        title={confirmState?.title ?? ''}
        message={confirmState?.message ?? ''}
        confirmText={confirmState?.confirmText ?? '确定'}
        icon={confirmState?.icon}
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
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerTitle: {
    color: '#e6edf3',
    fontSize: 16,
    fontWeight: '700',
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
    letterSpacing: -0.3,
  },
  routeBadge: {
    height: 20,
    paddingHorizontal: 7,
    borderRadius: 6,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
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
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  routeBadgeTextLan: {
    color: '#34d399',
  },
  routeBadgeTextRemote: {
    color: '#58a6ff',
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
    width: 34,
    height: 34,
    borderRadius: 10,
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
    backgroundColor: '#161b22',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#30363d',
    paddingVertical: 8,
    paddingRight: 12,
  },
  osTabBarContent: {
    paddingLeft: 14,
    paddingRight: 8,
    gap: 8,
    alignItems: 'center',
  },
  osTabPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 10,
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
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
  },
  osTabLabelActive: {
    color: '#e6edf3',
    fontWeight: '700',
  },
  osTabCountBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
    backgroundColor: '#21262d',
  },
  osTabCountBadgeActive: {
    backgroundColor: '#388bfd33',
  },
  osTabCountText: {
    color: '#8b949e',
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  osTabCountTextActive: {
    color: '#79c0ff',
  },
  osTabAddBtn: {
    width: 32,
    height: 32,
    borderRadius: 9,
    backgroundColor: '#1f6feb22',
    borderWidth: 1,
    borderColor: '#388bfd55',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 4,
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
    marginTop: 8,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 10,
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
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: '#30363d',
    gap: 6,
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
  instanceTag: {
    color: '#8b949e',
    fontSize: 11,
    maxWidth: 110,
  },
  badges: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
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
    backgroundColor: '#34d399',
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
    color: '#34d399',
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
  tabTitlePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
    maxWidth: 130,
  },
  tabTitlePillText: {
    color: '#8b949e',
    fontSize: 11,
    fontWeight: '600',
    flexShrink: 1,
  },
  activeOsHeaderLeft: {
    flex: 1,
    paddingRight: 8,
  },
  kittyTabGroup: {
    borderRadius: 12,
    backgroundColor: '#0f141b',
    borderWidth: 1,
    borderColor: '#21262d',
    padding: 8,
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
    width: 24,
    height: 24,
    borderRadius: 6,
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
    borderRadius: 12,
    padding: 11,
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
    borderRadius: 5,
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
  gridTabSubtitle: {
    color: '#79c0ff',
    fontSize: 10,
    fontWeight: '600',
    marginTop: -2,
  },
  gridCardTitle: {
    color: '#e6edf3',
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
  },
  gridPreviewBox: {
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 6,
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
    borderColor: '#059669',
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
    backgroundColor: '#059669',
    minWidth: 72,
    alignItems: 'center',
  },
  modalConfirmText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '700',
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
