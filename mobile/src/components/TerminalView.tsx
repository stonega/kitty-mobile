import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview';
import { getCachedXtermHtml, loadXtermHtml } from '../lib/xtermHtml';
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
  supportsThemeSync?: boolean;
  supportsGraphics?: boolean;
}

interface SentRenderSnapshot {
  token: string;
  sessionKey: string | undefined;
  ansi: string;
  cols: number;
  rows: number;
  isScrollback: boolean;
  effectiveScrollAnchor: TerminalScrollAnchor;
  scrollEpoch: number;
  pullDeltaY: number | undefined;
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
  supportsThemeSync = true,
  supportsGraphics = true,
  onInputTap,
  onLinks,
  listLinksRef,
}: TerminalViewProps) {
  const webViewRef = useRef<WebView>(null);
  const [xtermHtml, setXtermHtml] = useState<string | null>(getCachedXtermHtml);
  const [viewState, setViewState] = useState<TerminalViewState>(
    createInitialTerminalViewState,
  );
  const { readyGen, webviewKey } = viewState;
  const isReady = readyGen > 0;
  const effectiveScrollAnchor: TerminalScrollAnchor =
    scrollAnchor ?? (scrollToBottom ? 'bottom' : 'live');
  const isScrollback = effectiveScrollAnchor !== 'live';

  useEffect(() => {
    if (xtermHtml !== null) return;
    let cancelled = false;
    void loadXtermHtml()
      .then((html) => {
        if (!cancelled) setXtermHtml(html);
      })
      .catch(() => {
        // Leave xtermHtml null on unexpected asset load failure.
      });
    return () => {
      cancelled = true;
    };
  }, [xtermHtml]);

  const xtermSource = useMemo(
    () => (xtermHtml ? { html: xtermHtml } : null),
    [xtermHtml],
  );

  const lastInitTokenRef = useRef('');
  const lastSentFontSizeRef = useRef<{ token: string; fontSize: number } | null>(null);
  const lastSentThemeRef = useRef<{
    token: string;
    theme: string | undefined;
    customTheme: TerminalThemeColors | null | undefined;
  } | null>(null);
  const lastSentRenderRef = useRef<SentRenderSnapshot | null>(null);
  const lastSentGraphicsRef = useRef<{
    token: string;
    sessionKey: string | undefined;
    graphics: TerminalGraphics | null;
  } | null>(null);

  const effectiveCustomTheme = supportsThemeSync ? customTheme : null;
  const effectiveGraphics = supportsGraphics ? (graphics ?? null) : null;

  const latestPropsRef = useRef({
    sessionKey,
    ansi,
    graphics: effectiveGraphics,
    cols,
    rows,
    fontSize,
    isScrollback,
    effectiveScrollAnchor,
    scrollEpoch,
    pullDeltaY,
    theme,
    customTheme: effectiveCustomTheme,
  });
  latestPropsRef.current = {
    sessionKey,
    ansi,
    graphics: effectiveGraphics,
    cols,
    rows,
    fontSize,
    isScrollback,
    effectiveScrollAnchor,
    scrollEpoch,
    pullDeltaY,
    theme,
    customTheme: effectiveCustomTheme,
  };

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

  // Watchdog while unready (once WebView source is mounted): re-probe twice, then escalate to a bounded remount.
  useEffect(() => {
    if (!xtermSource || readyGen > 0) return;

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
  }, [xtermSource, readyGen, webviewKey, injectPingProbe]);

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

  // Batch initial fontSize, theme, render, and graphics into a single JS-bridge
  // roundtrip when the WebView becomes ready.
  useEffect(() => {
    if (readyGen === 0) {
      lastInitTokenRef.current = '';
      lastSentFontSizeRef.current = null;
      lastSentThemeRef.current = null;
      lastSentRenderRef.current = null;
      lastSentGraphicsRef.current = null;
      return;
    }
    const token = `${webviewKey}:${readyGen}`;
    if (lastInitTokenRef.current === token) return;

    const cur = latestPropsRef.current;
    const initPayload: Record<string, unknown> = {
      type: 'init',
      fontSize: cur.fontSize,
      render: {
        sessionKey: cur.sessionKey,
        ansi: cur.ansi,
        cols: cur.cols,
        rows: cur.rows,
        scrollToBottom: cur.isScrollback,
        scrollAnchor: cur.effectiveScrollAnchor,
        scrollEpoch: cur.scrollEpoch,
        ...(typeof cur.pullDeltaY === 'number' ? { pullDeltaY: cur.pullDeltaY } : {}),
        force: true,
      },
      graphics: cur.graphics,
    };

    if (cur.theme === 'kitty-sync' && cur.customTheme) {
      initPayload.customTheme = cur.customTheme;
    } else if (cur.theme === 'kitty-sync') {
      initPayload.customTheme = DEFAULT_DARK_THEME;
    } else if (cur.theme && cur.theme !== 'kitty-sync') {
      initPayload.theme = cur.theme;
    }

    lastInitTokenRef.current = token;
    lastSentFontSizeRef.current = { token, fontSize: cur.fontSize };
    lastSentThemeRef.current = { token, theme: cur.theme, customTheme: cur.customTheme };
    lastSentRenderRef.current = {
      token,
      sessionKey: cur.sessionKey,
      ansi: cur.ansi,
      cols: cur.cols,
      rows: cur.rows,
      isScrollback: cur.isScrollback,
      effectiveScrollAnchor: cur.effectiveScrollAnchor,
      scrollEpoch: cur.scrollEpoch,
      pullDeltaY: cur.pullDeltaY,
    };
    lastSentGraphicsRef.current = {
      token,
      sessionKey: cur.sessionKey,
      graphics: cur.graphics,
    };

    sendPayload(initPayload);
  }, [readyGen, webviewKey, sendPayload]);

  useEffect(() => {
    if (readyGen === 0) return;
    const token = `${webviewKey}:${readyGen}`;
    if (lastInitTokenRef.current !== token) return;
    const prev = lastSentFontSizeRef.current;
    if (prev && prev.token === token && prev.fontSize === fontSize) return;
    lastSentFontSizeRef.current = { token, fontSize };
    sendPayload({ type: 'fontSize', size: fontSize });
  }, [readyGen, webviewKey, fontSize, sendPayload]);

  useEffect(() => {
    if (readyGen === 0) return;
    const token = `${webviewKey}:${readyGen}`;
    if (lastInitTokenRef.current !== token) return;
    const prev = lastSentThemeRef.current;
    if (
      prev &&
      prev.token === token &&
      prev.theme === theme &&
      prev.customTheme === effectiveCustomTheme
    ) {
      return;
    }
    lastSentThemeRef.current = { token, theme, customTheme: effectiveCustomTheme };
    if (theme === 'kitty-sync' && effectiveCustomTheme) {
      sendPayload({ type: 'customTheme', theme: effectiveCustomTheme });
    } else if (theme === 'kitty-sync') {
      sendPayload({ type: 'customTheme', theme: DEFAULT_DARK_THEME });
    } else if (theme && theme !== 'kitty-sync') {
      sendPayload({ type: 'theme', name: theme });
    }
  }, [readyGen, webviewKey, theme, effectiveCustomTheme, sendPayload]);

  useEffect(() => {
    if (readyGen === 0) return;
    const token = `${webviewKey}:${readyGen}`;
    if (lastInitTokenRef.current !== token) return;
    const prev = lastSentRenderRef.current;
    if (
      prev &&
      prev.token === token &&
      prev.sessionKey === sessionKey &&
      prev.ansi === ansi &&
      prev.cols === cols &&
      prev.rows === rows &&
      prev.isScrollback === isScrollback &&
      prev.effectiveScrollAnchor === effectiveScrollAnchor &&
      prev.scrollEpoch === scrollEpoch &&
      prev.pullDeltaY === pullDeltaY
    ) {
      return;
    }
    lastSentRenderRef.current = {
      token,
      sessionKey,
      ansi,
      cols,
      rows,
      isScrollback,
      effectiveScrollAnchor,
      scrollEpoch,
      pullDeltaY,
    };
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
    if (readyGen === 0) return;
    const token = `${webviewKey}:${readyGen}`;
    if (lastInitTokenRef.current !== token) return;
    const nextGraphics = effectiveGraphics;
    const prev = lastSentGraphicsRef.current;
    if (prev && prev.token === token && prev.sessionKey === sessionKey && prev.graphics === nextGraphics) {
      return;
    }
    lastSentGraphicsRef.current = { token, sessionKey, graphics: nextGraphics };
    sendPayload({ type: 'graphics', image: nextGraphics });
  }, [readyGen, webviewKey, sessionKey, effectiveGraphics, sendPayload]);

  const bgColor =
    (theme === 'kitty-sync' && effectiveCustomTheme?.background) ||
    (theme && THEME_BACKGROUNDS[theme]) ||
    '#0d1117';

  return (
    <View style={[styles.container, { backgroundColor: bgColor }]}>
      {xtermSource && (
        <TypedWebView
          key={webviewKey}
          ref={webViewRef}
          originWhitelist={['*']}
          source={xtermSource}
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
      )}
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
