import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { buildWindowWsUrl, formatCwd } from '../lib/api';
import { TerminalView } from '../components/TerminalView';
import { ShortcutBar } from '../components/ShortcutBar';
import { PromptInputBar } from '../components/PromptInputBar';
import type { ScreenFrameMessage, SelectedWindow, ServerConfig } from '../types/kitty';

interface TerminalScreenProps {
  config: ServerConfig;
  selected: SelectedWindow;
  onBack: () => void;
}

export function TerminalScreen({ config, selected, onBack }: TerminalScreenProps) {
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollbackModeRef = useRef(false);

  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [ansi, setAnsi] = useState('');
  const [cols, setCols] = useState(selected.window.columns || 120);
  const [rows, setRows] = useState(selected.window.lines || 40);
  const [title, setTitle] = useState(selected.window.title || selected.tabTitle);
  const [cwd, setCwd] = useState(selected.window.cwd || '');
  const [status, setStatus] = useState<'running' | 'idle'>('idle');
  const [fontSize, setFontSize] = useState(10);
  const [scrollbackMode, setScrollbackMode] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    scrollbackModeRef.current = scrollbackMode;
  }, [scrollbackMode]);

  const connect = useCallback(() => {
    if (reconnectTimer.current) {
      clearTimeout(reconnectTimer.current);
      reconnectTimer.current = null;
    }
    const prev = wsRef.current;
    wsRef.current = null;
    prev?.close();

    const wsUrl = buildWindowWsUrl(config, selected.socket, selected.window.id);
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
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
          if (msg.status) setStatus(msg.status);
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
      setConnected(false);
      setReconnecting(false);
      if (wsRef.current === ws) {
        reconnectTimer.current = setTimeout(connect, 1800);
      }
    };
  }, [config, selected.socket, selected.window.id]);

  const handleManualReconnect = useCallback(() => {
    setReconnecting(true);
    setErrorMsg(null);
    connect();
  }, [connect]);

  useEffect(() => {
    connect();
    return () => {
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
      sendWS({ type: 'send_text', text, submit });
    },
    [sendWS]
  );

  const handleSendKey = useCallback(
    (key: string) => {
      setScrollbackMode(false);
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

  const statusLabel = !connected ? 'OFFLINE' : status === 'running' ? 'LIVE' : 'IDLE';

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 48 : 0}
    >
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.backBtn}>
          <Ionicons name="chevron-back" size={22} color="#e6edf3" />
        </TouchableOpacity>

        <View style={styles.titleBlock}>
          <View style={styles.titleRow}>
            <View
              style={[
                styles.statusPill,
                !connected
                  ? styles.pillOffline
                  : status === 'running'
                    ? styles.pillLive
                    : styles.pillIdle,
              ]}
            >
              <View
                style={[
                  styles.dot,
                  !connected
                    ? styles.dotDisconnected
                    : status === 'running'
                      ? styles.dotRunning
                      : styles.dotIdle,
                ]}
              />
              <Text
                style={[
                  styles.statusPillText,
                  !connected
                    ? styles.pillTextOffline
                    : status === 'running'
                      ? styles.pillTextLive
                      : styles.pillTextIdle,
                ]}
              >
                {statusLabel}
              </Text>
            </View>
            <Text style={styles.title} numberOfLines={1}>
              {title || `Window #${selected.window.id}`}
            </Text>
          </View>
          <Text style={styles.subtitle} numberOfLines={1}>
            {formatCwd(cwd)} · {cols}×{rows}
          </Text>
        </View>

        <View style={styles.controls}>
          <TouchableOpacity
            onPress={() => setFontSize((s) => Math.max(7, s - 1))}
            style={styles.ctrlBtn}
          >
            <Text style={styles.ctrlText}>A-</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setFontSize((s) => Math.min(18, s + 1))}
            style={styles.ctrlBtn}
          >
            <Text style={styles.ctrlText}>A+</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={toggleScrollback}
            style={[styles.ctrlBtn, scrollbackMode && styles.ctrlBtnActive]}
          >
            <Ionicons
              name="time-outline"
              size={16}
              color={scrollbackMode ? '#79c0ff' : '#c9d1d9'}
            />
          </TouchableOpacity>
        </View>
      </View>

      {(!connected || errorMsg) && (
        <View style={styles.errorBar}>
          <Text style={styles.errorText} numberOfLines={2}>
            {errorMsg || (reconnecting ? '正在重新连接...' : '连接已断开')}
          </Text>
          {!connected && (
            <TouchableOpacity
              onPress={handleManualReconnect}
              disabled={reconnecting}
              style={[styles.reconnectBtn, reconnecting && styles.reconnectBtnDisabled]}
            >
              <Ionicons name="refresh" size={13} color="#e6edf3" />
              <Text style={styles.reconnectBtnText}>
                {reconnecting ? '重连中' : '重连'}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {scrollbackMode && (
        <TouchableOpacity onPress={toggleScrollback} style={styles.scrollbackBanner}>
          <Text style={styles.scrollbackText}>
            正在查看历史滚屏（点击切回实时画面）
          </Text>
        </TouchableOpacity>
      )}

      <TerminalView
        ansi={ansi}
        cols={cols}
        rows={rows}
        fontSize={fontSize}
        scrollToBottom={scrollbackMode}
      />

      <ShortcutBar onSendKey={handleSendKey} onSendText={handleSendText} />
      <PromptInputBar onSend={handleSendText} disabled={!connected} />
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
    paddingHorizontal: 8,
    paddingVertical: 8,
    backgroundColor: '#161b22',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#30363d',
    gap: 6,
  },
  backBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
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
    backgroundColor: '#23863626',
    borderColor: '#3fb95055',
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
    color: '#3fb950',
  },
  pillTextIdle: {
    color: '#8b949e',
  },
  pillTextOffline: {
    color: '#ff7b72',
  },
  dotRunning: {
    backgroundColor: '#3fb950',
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
    flex: 1,
  },
  subtitle: {
    color: '#8b949e',
    fontSize: 11,
    marginTop: 1,
  },
  controls: {
    flexDirection: 'row',
    gap: 4,
  },
  ctrlBtn: {
    height: 30,
    minWidth: 30,
    paddingHorizontal: 6,
    borderRadius: 6,
    backgroundColor: '#21262d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctrlBtnActive: {
    backgroundColor: '#1f6feb22',
    borderWidth: 1,
    borderColor: '#388bfd',
  },
  ctrlText: {
    color: '#c9d1d9',
    fontSize: 11,
    fontWeight: '700',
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
});
