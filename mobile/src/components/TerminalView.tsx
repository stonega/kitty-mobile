import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview';
import { XTERM_HTML } from '../lib/xtermHtml';
import {
  createInitialTerminalViewState,
  handleLoadError,
  handleProcessTerminated,
  handleReadyMessage,
  handleWatchdogEscalate,
  MAX_ERROR_REMOUNTS,
  MAX_WATCHDOG_REMOUNTS,
  type TerminalViewState,
} from '../lib/terminalViewState';
import type { LinkRequest } from '../lib/fileLinks';
import type { TerminalGraphics, TerminalThemeColors } from '../types/kitty';

const TypedWebView = WebView as unknown as React.ComponentType<
  WebViewProps & { ref?: React.Ref<WebView> }
>;

const XTERM_SOURCE = { html: XTERM_HTML };
const PING_PROBE_SCRIPT = 'window.__kittyPing && window.__kittyPing(); true;';

const WATCHDOG_FIRST_PING_MS = 400;
const WATCHDOG_SECOND_PING_MS = 1200;
const WATCHDOG_REMOUNT_MS = 2500;

const THEME_BACKGROUNDS: Record<string, string> = {
  'kitty-sync': '#0d1117',
  'github-dark': '#0d1117',
  'github-light': '#ffffff',
  'catppuccin-mocha': '#1e1e2e',
  'catppuccin-latte': '#eff1f5',
  'tokyo-night': '#1a1b26',
  'solarized-dark': '#002b36',
  'solarized-light': '#fdf6e3',
};

const DEFAULT_DARK_THEME: TerminalThemeColors = {
  background: '#0d1117',
  foreground: '#e6edf3',
  cursor: '#58a6ff',
  selectionBackground: '#264f78',
  selectionForeground: '#ffffff',
};

export type TerminalScrollAnchor = 'live' | 'bottom' | 'above-live' | 'preserve';

export interface TerminalScrollState {
  baseY: number;
  viewportY: number;
  totalLines: number;
  atBottom: boolean;
  rows: number;
  epoch: number;
}

interface TerminalViewProps {
  sessionKey?: string;
  ansi: string;
  graphics?: TerminalGraphics | null;
  cols: number;
  rows: number;
  fontSize: number;
  onFontSizeChange?: (size: number) => void;
  onReadyChange?: (ready: boolean) => void;
  onInputTap: () => void;
  onLinks: (request: LinkRequest) => void;
  listLinksRef: React.RefObject<(() => void) | null>;
  scrollToBottom?: boolean;
  scrollAnchor?: TerminalScrollAnchor;
  scrollEpoch?: number;
  pullDeltaY?: number;
  onRequestScrollback?: (info: { trigger: 'pull'; deltaY: number }) => void;
  onScrollStateChange?: (state: TerminalScrollState) => void;
  theme?: string;
  customTheme?: TerminalThemeColors | null;
}

export function TerminalView({
  sessionKey,
  ansi,
  graphics,
  cols,
  rows,
  fontSize,
  onFontSizeChange,
  onReadyChange,
  scrollToBottom = false,
  scrollAnchor,
  scrollEpoch = 0,
  pullDeltaY,
  onRequestScrollback,
  onScrollStateChange,
  theme,
  customTheme,
  onInputTap,
  onLinks,
  listLinksRef,
}: TerminalViewProps) {
  const webViewRef = useRef<WebView>(null);
  const [viewState, setViewState] = useState<TerminalViewState>(
    createInitialTerminalViewState,
  );
  const { readyGen, webviewKey } = viewState;
  const isReady = readyGen > 0;
  const lastRenderedTokenRef = useRef('');
  const effectiveScrollAnchor: TerminalScrollAnchor =
    scrollAnchor ?? (scrollToBottom ? 'bottom' : 'live');
  const isScrollback = effectiveScrollAnchor !== 'live';

  const latestCallbacksRef = useRef({
    isScrollback,
    onInputTap,
    onLinks,
    onFontSizeChange,
    onReadyChange,
    onRequestScrollback,
    onScrollStateChange,
  });
  latestCallbacksRef.current = {
    isScrollback,
    onInputTap,
    onLinks,
    onFontSizeChange,
    onReadyChange,
    onRequestScrollback,
    onScrollStateChange,
  };

  const sendPayload = useCallback((payload: Record<string, unknown>) => {
    if (!webViewRef.current) return;
    const serialized = JSON.stringify(payload)
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
    webViewRef.current.injectJavaScript(
      `window.__kittyRender && window.__kittyRender(${serialized}); true;`,
    );
  }, []);

  const injectPingProbe = useCallback(() => {
    webViewRef.current?.injectJavaScript(PING_PROBE_SCRIPT);
  }, []);

  const handleLoadEnd = useCallback(() => {
    injectPingProbe();
  }, [injectPingProbe]);

  const handleProcessFailure = useCallback(() => {
    setViewState((prev) => handleProcessTerminated(prev));
  }, []);

  const handleWebViewError = useCallback(() => {
    setViewState((prev) => handleLoadError(prev, MAX_ERROR_REMOUNTS));
  }, []);

  const handleMessage = useCallback((event: WebViewMessageEvent) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data);
      const {
        isScrollback: latestIsScrollback,
        onInputTap: latestOnInputTap,
        onLinks: latestOnLinks,
        onFontSizeChange: latestOnFontSizeChange,
        onRequestScrollback: latestOnRequestScrollback,
        onScrollStateChange: latestOnScrollStateChange,
      } = latestCallbacksRef.current;

      if (msg.type === 'ready') {
        const bootId = typeof msg.bootId === 'string' ? msg.bootId : null;
        setViewState((prev) => handleReadyMessage(prev, bootId));
      } else if (msg.type === 'inputTap' && !latestIsScrollback) {
        latestOnInputTap();
      } else if (
        msg.type === 'links' &&
        Array.isArray(msg.links) &&
        ['list', 'tap', 'nearby', 'menu'].includes(msg.mode)
      ) {
        latestOnLinks({ links: msg.links, mode: msg.mode });
      } else if (msg.type === 'fontSizeChange' && typeof msg.size === 'number') {
        latestOnFontSizeChange?.(msg.size);
      } else if (
        msg.type === 'requestScrollback' &&
        msg.trigger === 'pull' &&
        typeof msg.deltaY === 'number'
      ) {
        latestOnRequestScrollback?.({ trigger: 'pull', deltaY: msg.deltaY });
      } else if (
        msg.type === 'scrollState' &&
        typeof msg.baseY === 'number' &&
        typeof msg.viewportY === 'number' &&
        typeof msg.totalLines === 'number' &&
        typeof msg.atBottom === 'boolean' &&
        typeof msg.rows === 'number' &&
        typeof msg.epoch === 'number'
      ) {
        latestOnScrollStateChange?.({
          baseY: msg.baseY,
          viewportY: msg.viewportY,
          totalLines: msg.totalLines,
          atBottom: msg.atBottom,
          rows: msg.rows,
          epoch: msg.epoch,
        });
      }
    } catch {
      // ignore malformed messages
    }
  }, []);

  useEffect(() => {
    latestCallbacksRef.current.onReadyChange?.(isReady);
  }, [isReady]);

  useEffect(() => {
    return () => {
      latestCallbacksRef.current.onReadyChange?.(false);
    };
  }, []);

  // Watchdog while unready: re-probe twice, then escalate to a bounded remount.
  useEffect(() => {
    if (readyGen > 0) return;

    const firstPing = setTimeout(injectPingProbe, WATCHDOG_FIRST_PING_MS);
    const secondPing = setTimeout(injectPingProbe, WATCHDOG_SECOND_PING_MS);
    const escalate = setTimeout(() => {
      setViewState((prev) => handleWatchdogEscalate(prev, MAX_WATCHDOG_REMOUNTS));
    }, WATCHDOG_REMOUNT_MS);

    return () => {
      clearTimeout(firstPing);
      clearTimeout(secondPing);
      clearTimeout(escalate);
    };
  }, [readyGen, webviewKey, injectPingProbe]);

  useEffect(() => {
    if (readyGen === 0) {
      listLinksRef.current = null;
      return;
    }
    listLinksRef.current = () => sendPayload({ type: 'links' });
    return () => {
      listLinksRef.current = null;
    };
  }, [readyGen, webviewKey, listLinksRef, sendPayload]);

  useEffect(() => {
    if (readyGen === 0) return;
    sendPayload({ type: 'fontSize', size: fontSize });
  }, [readyGen, webviewKey, fontSize, sendPayload]);

  useEffect(() => {
    if (readyGen === 0) return;
    if (theme === 'kitty-sync' && customTheme) {
      sendPayload({ type: 'customTheme', theme: customTheme });
    } else if (theme === 'kitty-sync') {
      sendPayload({ type: 'customTheme', theme: DEFAULT_DARK_THEME });
    } else if (theme && theme !== 'kitty-sync') {
      sendPayload({ type: 'theme', name: theme });
    }
  }, [readyGen, webviewKey, theme, customTheme, sendPayload]);

  useEffect(() => {
    if (readyGen === 0) {
      lastRenderedTokenRef.current = '';
      return;
    }
    const token = `${webviewKey}:${readyGen}`;
    const force = lastRenderedTokenRef.current !== token;
    lastRenderedTokenRef.current = token;
    sendPayload({
      type: 'render',
      sessionKey,
      ansi,
      cols,
      rows,
      scrollToBottom: isScrollback,
      scrollAnchor: effectiveScrollAnchor,
      scrollEpoch,
      ...(typeof pullDeltaY === 'number' ? { pullDeltaY } : {}),
      ...(force ? { force: true } : {}),
    });
  }, [
    readyGen,
    webviewKey,
    sessionKey,
    ansi,
    cols,
    rows,
    isScrollback,
    effectiveScrollAnchor,
    scrollEpoch,
    pullDeltaY,
    sendPayload,
  ]);

  // Keep large images off the frequent ANSI update path.
  useEffect(() => {
    if (readyGen > 0) {
      sendPayload({ type: 'graphics', image: graphics ?? null });
    }
  }, [readyGen, webviewKey, sessionKey, graphics, sendPayload]);

  const bgColor =
    (theme === 'kitty-sync' && customTheme?.background) ||
    (theme && THEME_BACKGROUNDS[theme]) ||
    '#0d1117';

  return (
    <View style={[styles.container, { backgroundColor: bgColor }]}>
      <TypedWebView
        key={webviewKey}
        ref={webViewRef}
        originWhitelist={['*']}
        source={XTERM_SOURCE}
        style={[styles.webview, { backgroundColor: bgColor }]}
        javaScriptEnabled
        domStorageEnabled
        bounces={false}
        overScrollMode="never"
        showsHorizontalScrollIndicator
        showsVerticalScrollIndicator
        onLoadEnd={handleLoadEnd}
        onRenderProcessGone={handleProcessFailure}
        onContentProcessDidTerminate={handleProcessFailure}
        onError={handleWebViewError}
        onMessage={handleMessage}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0d1117',
  },
  webview: {
    flex: 1,
    backgroundColor: '#0d1117',
  },
});
