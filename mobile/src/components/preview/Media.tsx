import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  AppState,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEvent } from 'expo';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useAppTheme } from '../../lib/appTheme';
import type { Labels } from '../../lib/preview/labels';
import type { source } from '../../lib/preview/client';

type MediaProps = { media: ReturnType<typeof source>; labels: Labels; systemOpen: React.ReactNode };
function Action({
  label,
  onPress,
  icon,
}: {
  label: string;
  onPress: () => void;
  icon?: keyof typeof Ionicons.glyphMap;
}) {
  const p = useAppTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        { backgroundColor: p.surfaceElevated, opacity: pressed ? 0.6 : 1 },
      ]}
    >
      {icon ? (
        <Ionicons name={icon} size={23} color={p.accent} />
      ) : (
        <Text style={{ color: p.accent, fontWeight: '600' }}>{label}</Text>
      )}
    </Pressable>
  );
}
function Notice({ labels, systemOpen }: Pick<MediaProps, 'labels' | 'systemOpen'>) {
  const p = useAppTheme();
  return (
    <View style={[styles.fill, styles.center]}>
      <Text style={{ padding: 24, color: p.text, textAlign: 'center' }}>{labels.unsupported}</Text>
      {systemOpen}
    </View>
  );
}
function usePauseInBackground(player: { pause: () => void }) {
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') player.pause();
    });
    return () => sub.remove();
  }, [player]);
}
function imageGestures(size: { width: number; height: number }) {
  const motion = { x: new Animated.Value(0), y: new Animated.Value(0), scale: new Animated.Value(1) };
  let position = { x: 0, y: 0, scale: 1 };
  function update(x: number, y: number, scale: number) {
    const limit = (v: number, d: number) =>
      Math.max((-d * (scale - 1)) / 2, Math.min(v, (d * (scale - 1)) / 2));
    position = { x: limit(x, size.width), y: limit(y, size.height), scale };
    motion.x.setValue(position.x);
    motion.y.setValue(position.y);
    motion.scale.setValue(scale);
  }

  let start = position,
    count = 0,
    dist = 1,
    x = 0,
    y = 0;
  let last = 0;
  const pan = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderGrant: () => {
      count = 0;
    },
    onPanResponderMove: ({ nativeEvent: { touches } }, g) => {
      const [a, b] = touches;
      if (!a) return;
      const d = b ? Math.max(1, Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY)) : 1;
      if (count !== touches.length) {
        count = touches.length;
        dist = d;
        start = position;
        x = g.dx;
        y = g.dy;
      }
      update(start.x + g.dx - x, start.y + g.dy - y, Math.min(8, Math.max(1, (start.scale * d) / dist)));
    },
    onPanResponderRelease: (_, g) => {
      if (count > 1 || Math.hypot(g.dx, g.dy) > 5) return;
      if (Date.now() - last < 320) update(0, 0, position.scale === 1 ? 2 : 1);
      last = Date.now();
    },
  });
  return { motion, pan, update, scale: () => position.scale };
}

export function Picture({ media, labels, systemOpen }: MediaProps) {
  const [angle, setAngle] = useState(0);
  const [status, setStatus] = useState('loading');
  const [size, setSize] = useState({ width: 1, height: 1 });
  const { motion, pan, update, scale } = useMemo(() => imageGestures(size), [size]);
  if (status === 'error') return <Notice labels={labels} systemOpen={systemOpen} />;
  return (
    <View style={styles.fill}>
      <View
        style={[styles.fill, styles.center, { overflow: 'hidden' }]}
        onLayout={(e) => setSize(e.nativeEvent.layout)}
        {...pan.panHandlers}
      >
        <Animated.View
          style={{
            width: angle % 180 ? size.height : size.width,
            height: angle % 180 ? size.width : size.height,
            transform: [
              { translateX: motion.x },
              { translateY: motion.y },
              { scale: motion.scale },
              { rotate: angle + 'deg' },
            ],
          }}
        >
          {size.width > 1 && size.height > 1 && (
            <Image
              style={styles.fill}
              source={media}
              contentFit="contain"
              cachePolicy="none"
              onLoad={() => setStatus('ready')}
              onError={() => setStatus('error')}
            />
          )}
        </Animated.View>
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <View style={[styles.fill, styles.center]}>{status === 'loading' && <ActivityIndicator />}</View>
        </View>
      </View>
      <View style={styles.actions}>
        <Action label="−" onPress={() => update(0, 0, Math.max(1, scale() / 1.5))} />
        <Action
          label={labels.reset}
          onPress={() => {
            setAngle(0);
            update(0, 0, 1);
          }}
        />
        <Action label="+" onPress={() => update(0, 0, Math.min(8, scale() * 1.5))} />
        <Action
          label={labels.rotate}
          icon="refresh"
          onPress={() => {
            setAngle((a) => (a + 90) % 360);
            update(0, 0, 1);
          }}
        />
      </View>
    </View>
  );
}
const rates = [0.5, 1, 1.25, 1.5, 2];
function setVideoRate(player: ReturnType<typeof useVideoPlayer>, rate: number) {
  player.playbackRate = rate;
}
export function Movie({ media, labels, systemOpen }: MediaProps) {
  const player = useVideoPlayer(media);
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  const [index, setIndex] = useState(1);
  usePauseInBackground(player);
  if (status === 'error') return <Notice labels={labels} systemOpen={systemOpen} />;
  return (
    <View style={styles.fill}>
      <VideoView
        player={player}
        style={styles.fill}
        contentFit="contain"
        nativeControls
        fullscreenOptions={{ enable: true }}
      />
      <View style={styles.actions}>
        {status === 'loading' && <ActivityIndicator />}
        <Action
          label={rates[index] + '×'}
          onPress={() => {
            const n = (index + 1) % rates.length;
            setVideoRate(player, rates[n]);
            setIndex(n);
          }}
        />
      </View>
    </View>
  );
}
function clock(n: number) {
  return Math.floor(n / 60) + ':' + String(Math.floor(n % 60)).padStart(2, '0');
}
export function Sound({ media, labels, systemOpen }: MediaProps) {
  const player = useAudioPlayer(media);
  const status = useAudioPlayerStatus(player);
  const p = useAppTheme();
  const [width, setWidth] = useState(1);
  const [index, setIndex] = useState(1);
  const [error, setError] = useState(false);
  usePauseInBackground(player);
  useEffect(() => {
    if (status.isLoaded) return;
    const timer = setTimeout(() => setError(true), 15000);
    return () => clearTimeout(timer);
  }, [status.isLoaded]);
  const { currentTime, duration, playing } = status;
  function seek(time: number) {
    void player.seekTo(Math.max(0, Math.min(duration, time))).catch(() => setError(true));
  }
  return (
    <View style={[styles.fill, styles.center, { paddingHorizontal: 24 }]}>
      <Ionicons name="musical-notes-outline" color={p.accent} size={78} />
      {!status.isLoaded ? (
        error ? (
          <Notice labels={labels} systemOpen={systemOpen} />
        ) : (
          <ActivityIndicator />
        )
      ) : (
        <>
          <View
            style={{ width: '100%', height: 44, justifyContent: 'center' }}
            onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
            onStartShouldSetResponder={() => true}
            onMoveShouldSetResponder={() => true}
            onResponderRelease={(e) => seek((e.nativeEvent.locationX / width) * duration)}
          >
            <View pointerEvents="none" style={{ backgroundColor: p.border, height: 6, borderRadius: 3 }}>
              <View
                style={{
                  backgroundColor: p.accent,
                  height: 6,
                  borderRadius: 3,
                  width: duration ? Math.min(1, currentTime / duration) * width : 0,
                }}
              />
            </View>
          </View>
          <Text style={{ color: p.textMuted, fontVariant: ['tabular-nums'] }}>
            {clock(currentTime)} / {clock(duration)}
          </Text>
          <View style={styles.actions}>
            <Action label="−15" onPress={() => seek(currentTime - 15)} />
            <Action
              label={playing ? labels.pause : labels.play}
              icon={playing ? 'pause' : 'play'}
              onPress={() => (playing ? player.pause() : player.play())}
            />
            <Action label="+15" onPress={() => seek(currentTime + 15)} />
            <Action
              label={rates[index] + '×'}
              onPress={() => {
                const n = (index + 1) % rates.length;
                player.setPlaybackRate(rates[n]);
                setIndex(n);
              }}
            />
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  actions: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 14,
  },
  action: {
    minWidth: 44,
    height: 44,
    paddingHorizontal: 12,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
