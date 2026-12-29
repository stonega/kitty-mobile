import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, Text, View } from 'react-native';
import WebView, { type WebViewProps, type WebViewMessageEvent } from 'react-native-webview';
import * as Clipboard from 'expo-clipboard';
import { useAppTheme } from '../../lib/appTheme';
import {
  inlineImage,
  openFile,
  pageSize,
  readDocument,
  release,
  safeDecodePath,
  type FileInfo,
  type Context,
  type Document,
} from '../../lib/preview/client';
import { getCachedPreviewPage, loadPreviewPage } from '../../lib/preview/page';
import { type Labels, errorLabel } from '../../lib/preview/labels';
import { parseTarget, type PreviewTarget } from '../../lib/fileLinks';

const Browser = WebView as unknown as React.ComponentType<WebViewProps & { ref?: React.Ref<WebView> }>;
type Props = {
  systemOpen: React.ReactNode;
  ctx: Context;
  file: FileInfo;
  target: PreviewTarget;
  labels: Labels;
  visible: boolean;
  onLink: (target: PreviewTarget) => void;
};

function Page({
  systemOpen,
  ctx,
  file,
  labels,
  target,
  onLink,
  data,
  end,
  first,
}: Props & { data: Document; end: boolean; first: number }) {
  const p = useAppTheme();
  const browser = useRef<WebView>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const diagram =
    file.kind === 'mermaid' ||
    (['markdown', 'notebook'].includes(file.kind) && data.text.includes('mermaid'));
  const database = file.kind === 'sqlite';
  const [html, setHtml] = useState<string | null>(() => getCachedPreviewPage(p, diagram, database));
  const htmlRef = useRef<string | null>(html);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const cached = getCachedPreviewPage(p, diagram, database);
    if (cached !== null) {
      if (htmlRef.current !== cached) {
        htmlRef.current = cached;
        setLoaded(false);
        setHtml(cached);
      }
      return;
    }
    let cancelled = false;
    htmlRef.current = null;
    setLoaded(false);
    setHtml(null);
    void loadPreviewPage(p, diagram, database)
      .then((nextHtml) => {
        if (!cancelled) {
          htmlRef.current = nextHtml;
          setHtml(nextHtml);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBusy(false);
          setFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [p, diagram, database]);
  const source = useMemo(() => (html ? { html } : null), [html]);
  useEffect(() => {
    const active = new AbortController();
    controller.current = active;
    return () => active.abort();
  }, [data]);
  const send = useCallback((name: string, ...args: unknown[]) => {
    const json = JSON.stringify(args)
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
    browser.current?.injectJavaScript('window.' + name + '(...' + json + ');true;');
  }, []);
  useEffect(() => {
    if (!loaded) return;
    const ext = file.path.split('.').pop()?.toLowerCase();
    send('loadPreview', {
      text: data.text,
      kind: file.kind,
      ext,
      line: target.line,
      column: target.column,
      first,
      end,
      dark: p.isDark,
      labels,
    });
  }, [loaded, file, data, first, end, p, labels, send, target]);
  function message(event: WebViewMessageEvent) {
    try {
      const msg = JSON.parse(event.nativeEvent.data);
      if (msg.type === 'load') {
        setLoaded(true);
      } else if (msg.type === 'ready') {
        setBusy(false);
        setFailed(msg.failed === true);
      } else if (
        msg.type === 'copy' &&
        typeof msg.text === 'string' &&
        data.text.replace(/\r\n/g, '\n').includes(msg.text)
      )
        void Clipboard.setStringAsync(msg.text);
      else if (typeof msg.path === 'string' && msg.path.length <= 4096) {
        if (msg.type === 'link') {
          const link = parseTarget(/^file:/i.test(msg.path) ? msg.path : safeDecodePath(msg.path));
          if (link) onLink(link);
        } else if (msg.type === 'image' && Number.isInteger(msg.index) && msg.index >= 0 && msg.index < 8) {
          const signal = controller.current?.signal;
          if (signal)
            void inlineImage(ctx, file, msg.path, signal)
              .then((uri) => {
                if (uri && !signal.aborted) send('previewImage', msg.index, uri);
              })
              .catch(() => {});
        }
      }
    } catch {
      /* Malformed document links are inert. */
    }
  }
  return (
    <View style={{ flex: 1, backgroundColor: p.bg }}>
      {source && (
        <Browser
          ref={browser}
          source={source}
          originWhitelist={['*']}
          onMessage={message}
          onError={() => {
            setBusy(false);
            setFailed(true);
          }}
          javaScriptEnabled
          allowFileAccess={false}
          allowFileAccessFromFileURLs={false}
          allowUniversalAccessFromFileURLs={false}
          domStorageEnabled={false}
          incognito
          javaScriptCanOpenWindowsAutomatically={false}
          onOpenWindow={() => {}}
          onShouldStartLoadWithRequest={(req) => req.url === 'about:blank' || req.url === 'about:srcdoc'}
          style={{ backgroundColor: p.bg, flex: 1 }}
        />
      )}
      {busy && (
        <ActivityIndicator style={{ position: 'absolute', top: 52, alignSelf: 'center' }} color={p.accent} />
      )}
      {failed && <View style={{ paddingVertical: 18 }}>{systemOpen}</View>}
    </View>
  );
}

export function DocumentView(props: Props) {
  const { ctx, file, target, labels, visible } = props;
  const p = useAppTheme();
  const [doc, setDoc] = useState<Document>();
  const [error, setError] = useState<Error>();
  const [follow, setFollow] = useState(false);
  const [active, setActive] = useState(AppState.currentState !== 'background');
  const [pages, setPages] = useState([{ start: 0, first: 1 }]);
  const current = pages[pages.length - 1];
  const log = file.kind === 'text' && /\.(?:log|out|err)$/i.test(file.path);
  const suspended = follow && (!active || !visible);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (v) => setActive(v === 'active'));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (suspended) return;
    let timer: ReturnType<typeof setTimeout>;
    const cancel = new AbortController();
    const signal = cancel.signal;
    let version = '';
    let tail: Document | undefined;
    async function load() {
      let latest: FileInfo | undefined;
      try {
        if (follow) latest = await openFile(ctx, { path: file.path }, signal);
        const item = latest || file;
        if (version !== item.version) {
          const append = follow && tail && item.size > tail.next && item.size - tail.start <= pageSize;
          const from = follow
            ? append && tail
              ? tail.next
              : Math.max(0, item.size - pageSize)
            : current.start;
          let data = await readDocument(ctx, item, signal, from);
          if (append && tail) data = { start: tail.start, text: tail.text + data.text, next: data.next };
          if (follow) tail = data;
          if (!follow && target.line && current.start === 0 && data.next < item.size) {
            while (
              data.next < item.size &&
              data.next < 2 * 1024 * 1024 &&
              data.text.split('\n').length < target.line
            ) {
              const more = await readDocument(ctx, item, signal, data.next);
              data = { text: data.text + more.text, start: 0, next: more.next };
            }
          }
          version = item.version;
          if (!signal.aborted) {
            setError(undefined);
            setDoc(data);
          }
        }
        if (follow && !signal.aborted) timer = setTimeout(load, 1800);
      } catch (e) {
        if (!signal.aborted) {
          if (follow && e instanceof Error && e.message === 'changed') timer = setTimeout(load, 1800);
          else setError(e instanceof Error ? e : Error('network'));
        }
      } finally {
        if (latest) release(ctx, latest);
      }
    }
    void load();
    return () => {
      cancel.abort();
      clearTimeout(timer);
    };
  }, [ctx, file, target, current, follow, suspended, labels]);
  if (!doc && !error) return <ActivityIndicator style={{ flex: 1 }} color={p.accent} />;
  return (
    <View style={{ flex: 1 }}>
      {error && (
        <View
          style={{
            flex: doc ? undefined : 1,
            justifyContent: 'center',
            alignItems: 'center',
            paddingVertical: 16,
          }}
        >
          <Text style={{ margin: 18, color: p.text, textAlign: 'center' }}>{errorLabel(labels, error)}</Text>
          {['unsupported', 'limit'].includes(error.message) && props.systemOpen}
        </View>
      )}
      {doc && (
        <Page
          key={follow ? 'tail' : String(doc.start)}
          {...props}
          data={doc}
          end={follow}
          first={follow ? 1 : current.first}
        />
      )}
      {doc &&
        (log ||
          pages.length > 1 ||
          (doc.next < file.size && ['text', 'code', 'diff'].includes(file.kind))) && (
          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'space-around',
              padding: 12,
              backgroundColor: p.surface,
            }}
          >
            {!follow && pages.length > 1 && (
              <Pressable hitSlop={10} onPress={() => setPages(pages.slice(0, -1))}>
                <Text style={{ color: p.accent }}>{labels.previous}</Text>
              </Pressable>
            )}
            {log && (
              <Pressable hitSlop={10} onPress={() => setFollow(!follow)}>
                <Text style={{ color: p.accent }}>{follow ? labels.pause : labels.follow}</Text>
              </Pressable>
            )}
            {!follow && doc.next < file.size && (
              <Pressable
                hitSlop={10}
                onPress={() =>
                  setPages([
                    ...pages,
                    { start: doc.next, first: current.first + doc.text.split('\n').length - 1 },
                  ])
                }
              >
                <Text style={{ color: p.accent }}>{labels.next}</Text>
              </Pressable>
            )}
          </View>
        )}
    </View>
  );
}
