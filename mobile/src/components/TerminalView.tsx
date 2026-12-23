import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview';
import { XTERM_HTML } from '../lib/xtermHtml';
import type { LinkRequest } from '../lib/fileLinks';
import type { TerminalGraphics, TerminalThemeColors } from '../types/kitty';

const TypedWebView = WebView as unknown as React.ComponentType<
  WebViewProps & { ref?: React.Ref<WebView> }
>;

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

interface TerminalViewProps {
  sessionKey?: string;
  ansi: string;
  graphics?: TerminalGraphics | null;
  cols: number;
  rows: number;
  fontSize: number;
  onFontSizeChange?: (size: number) => void;
  onInputTap: () => void;
  onLinks: (request: LinkRequest) => void;
  listLinksRef: React.RefObject<(() => void) | null>;
  scrollToBottom?: boolean;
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
  scrollToBottom = false,
  theme,
  customTheme,
  onInputTap,
  onLinks,
  listLinksRef,
}: TerminalViewProps) {
  const webViewRef = useRef<WebView>(null);
  const [ready, setReady] = useState(false);

  const sendPayload = (payload: Record<string, unknown>) => {
    if (!webViewRef.current) return;
    const serialized = JSON.stringify(payload);
    webViewRef.current.injectJavaScript(
      `window.__kittyRender && window.__kittyRender(${serialized}); true;`
    );
  };

  useEffect(() => {
    if (!ready) return;
    listLinksRef.current = () => sendPayload({ type: 'links' });
    return () => { listLinksRef.current = null; };
  }, [ready, listLinksRef]);

  useEffect(() => {
    if (!ready) return;
    sendPayload({ type: 'fontSize', size: fontSize });
  }, [ready, fontSize]);

  useEffect(() => {
    if (!ready) return;
    if (theme === 'kitty-sync' && customTheme) {
      sendPayload({ type: 'customTheme', theme: customTheme });
    } else if (theme === 'kitty-sync') {
      sendPayload({ type: 'customTheme', theme: DEFAULT_DARK_THEME });
    } else if (theme && theme !== 'kitty-sync') {
      sendPayload({ type: 'theme', name: theme });
    }
  }, [ready, theme, customTheme]);

  useEffect(() => {
    if (!ready) return;
    sendPayload({
      type: 'render',
      sessionKey,
      ansi,
      cols,
      rows,
      scrollToBottom,
    });
  }, [ready, sessionKey, ansi, cols, rows, scrollToBottom]);

  // Keep large images off the frequent ANSI update path.
  useEffect(() => {
    if (ready) sendPayload({ type: 'graphics', image: graphics ?? null });
  }, [ready, sessionKey, graphics]);

  const bgColor =
    (theme === 'kitty-sync' && customTheme?.background) ||
    (theme && THEME_BACKGROUNDS[theme]) ||
    '#0d1117';

  return (
    <View style={[styles.container, { backgroundColor: bgColor }]}>
      <TypedWebView
        ref={webViewRef}
        originWhitelist={['*']}
        source={{ html: XTERM_HTML }}
        style={[styles.webview, { backgroundColor: bgColor }]}
        javaScriptEnabled
        domStorageEnabled
        bounces={false}
        overScrollMode="never"
        showsHorizontalScrollIndicator
        showsVerticalScrollIndicator
        onMessage={(event: WebViewMessageEvent) => {
          try {
            const msg = JSON.parse(event.nativeEvent.data);
            if (msg.type === 'ready') {
              setReady(true);
            } else if (msg.type === 'inputTap' && !scrollToBottom) {
              onInputTap();
            } else if (msg.type === 'links' && Array.isArray(msg.links) &&
              ['list', 'tap', 'nearby', 'menu'].includes(msg.mode)) {
              onLinks({ links: msg.links, mode: msg.mode });
            } else if (msg.type === 'fontSizeChange' && typeof msg.size === 'number') {
              onFontSizeChange?.(msg.size);
            }
          } catch {
            // ignore
          }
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
  webview: {
    flex: 1,
    backgroundColor: '#0d1117',
  },
});
