import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview';
import { XTERM_HTML } from '../lib/xtermHtml';

const TypedWebView = WebView as unknown as React.ComponentType<
  WebViewProps & { ref?: React.Ref<WebView> }
>;

interface TerminalViewProps {
  ansi: string;
  cols: number;
  rows: number;
  fontSize: number;
  scrollToBottom?: boolean;
}

export function TerminalView({
  ansi,
  cols,
  rows,
  fontSize,
  scrollToBottom = false,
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
    sendPayload({ type: 'fontSize', size: fontSize });
  }, [ready, fontSize]);

  useEffect(() => {
    if (!ready) return;
    sendPayload({
      type: 'render',
      ansi,
      cols,
      rows,
      scrollToBottom,
    });
  }, [ready, ansi, cols, rows, scrollToBottom]);

  return (
    <View style={styles.container}>
      <TypedWebView
        ref={webViewRef}
        originWhitelist={['*']}
        source={{ html: XTERM_HTML }}
        style={styles.webview}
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
