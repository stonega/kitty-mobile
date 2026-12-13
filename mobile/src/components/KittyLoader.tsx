import React, { useEffect, useMemo, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';
import { useAppTheme } from '../lib/appTheme';

interface KittyLoaderProps {
  size?: 'sm' | 'md' | 'lg';
  color?: string;
  eyeColor?: string;
  label?: string;
  horizontal?: boolean;
  blinkOnly?: boolean;
}

// 21x13 pixel-art kitty with stepped pointed ears, inner-ear cutouts, whiskers, 2x2 eyes & cat mouth
const KITTY_GRID = [
  '....#...........#....',
  '...###.........###...',
  '...#.##.......##.#...',
  '...#..#########..#...',
  '...##..#######..##...',
  '...###############...',
  '...###############...',
  '##.###..#####..###.##',
  '...###..#####..###...',
  '##.#######.#######.##',
  '...######.#.######...',
  '....#############....',
  '......#########......',
] as const;

const GRID_COLS = KITTY_GRID[0].length; // 21
const GRID_ROWS = KITTY_GRID.length; // 13

// Pixel unit size per loader preset (keeps all pixels razor sharp on integer grid)
const PIXEL_SIZE = {
  sm: 2, // 42 x 26
  md: 3, // 63 x 39
  lg: 4, // 84 x 52
} as const;

interface PixelSpan {
  x: number;
  y: number;
  w: number;
}

function buildSpans(grid: readonly string[]): PixelSpan[] {
  const spans: PixelSpan[] = [];
  for (let y = 0; y < grid.length; y++) {
    const row = grid[y];
    let x = 0;
    while (x < row.length) {
      if (row[x] === '#') {
        const start = x;
        while (x < row.length && row[x] === '#') x++;
        spans.push({ x: start, y, w: x - start });
      } else {
        x++;
      }
    }
  }
  return spans;
}

const KITTY_SPANS = buildSpans(KITTY_GRID);

export function KittyLoader({
  size = 'md',
  color,
  label,
  horizontal = false,
  blinkOnly = false,
}: KittyLoaderProps) {
  const palette = useAppTheme();
  const fill = color ?? palette.accent;
  const p = PIXEL_SIZE[size];

  const [bounce] = useState(() => new Animated.Value(0));
  const [eyelid] = useState(() => new Animated.Value(0));

  useEffect(() => {
    const blinkLoop = Animated.loop(
      Animated.sequence([
        Animated.delay(blinkOnly ? 1200 : 1700),
        Animated.timing(eyelid, {
          toValue: 1,
          duration: 30,
          useNativeDriver: true,
        }),
        Animated.delay(110),
        Animated.timing(eyelid, {
          toValue: 0,
          duration: 30,
          useNativeDriver: true,
        }),
        Animated.delay(180),
        Animated.timing(eyelid, {
          toValue: 1,
          duration: 30,
          useNativeDriver: true,
        }),
        Animated.delay(95),
        Animated.timing(eyelid, {
          toValue: 0,
          duration: 30,
          useNativeDriver: true,
        }),
      ])
    );

    blinkLoop.start();

    let bounceLoop: Animated.CompositeAnimation | null = null;
    if (!blinkOnly) {
      bounceLoop = Animated.loop(
        Animated.sequence([
          Animated.timing(bounce, {
            toValue: 1,
            duration: 360,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(bounce, {
            toValue: 0,
            duration: 400,
            easing: Easing.in(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.delay(140),
        ])
      );
      bounceLoop.start();
    } else {
      bounce.setValue(0);
    }

    return () => {
      blinkLoop.stop();
      bounceLoop?.stop();
    };
  }, [blinkOnly, bounce, eyelid]);

  const spriteW = GRID_COLS * p;
  const spriteH = GRID_ROWS * p;
  const hopPx = p * 2;

  const translateY = bounce.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -hopPx],
  });

  const shadowScaleX = bounce.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 0.72],
  });

  const shadowOpacity = bounce.interpolate({
    inputRange: [0, 1],
    outputRange: [0.28, 0.1],
  });

  const renderedSpans = useMemo(
    () =>
      KITTY_SPANS.map((span, idx) => (
        <View
          key={idx}
          style={{
            position: 'absolute',
            left: span.x * p,
            top: span.y * p,
            width: span.w * p,
            height: p,
            backgroundColor: fill,
          }}
        />
      )),
    [fill, p]
  );

  return (
    <View style={[styles.root, horizontal && styles.rootHorizontal]}>
      <View
        style={[
          styles.stage,
          {
            width: spriteW,
            height: blinkOnly ? spriteH : spriteH + hopPx + p * 2,
          },
        ]}
      >
        <Animated.View
          style={{
            width: spriteW,
            height: spriteH,
            position: 'relative',
            transform: blinkOnly ? undefined : [{ translateY }],
          }}
        >
          {renderedSpans}

          {/* Pixel eyelids: cover top half of 2x2 eyes (row 7, cols 6-7 & 13-14) to form crisp '- -' blink */}
          <Animated.View
            style={{
              position: 'absolute',
              left: 6 * p,
              top: 7 * p,
              width: 2 * p,
              height: p,
              backgroundColor: fill,
              opacity: eyelid,
            }}
          />
          <Animated.View
            style={{
              position: 'absolute',
              left: 13 * p,
              top: 7 * p,
              width: 2 * p,
              height: p,
              backgroundColor: fill,
              opacity: eyelid,
            }}
          />
        </Animated.View>

        {/* Crisp pixel ground shadow (only when bouncing) */}
        {!blinkOnly && (
          <Animated.View
            style={{
              width: 11 * p,
              height: p,
              backgroundColor: fill,
              marginTop: p,
              opacity: shadowOpacity,
              transform: [{ scaleX: shadowScaleX }],
            }}
          />
        )}
      </View>

      {!!label && (
        <Text
          style={[
            styles.label,
            size === 'sm' && styles.labelSm,
            { color: palette.textMuted },
          ]}
        >
          {label}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  rootHorizontal: {
    flexDirection: 'row',
    gap: 10,
  },
  stage: {
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
  },
  labelSm: {
    fontSize: 12,
  },
});
