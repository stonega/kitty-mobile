import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, View } from 'react-native';
import { useAppTheme } from '../lib/appTheme';

const STEP_MS = 240;
const CYCLE_MS = STEP_MS * 3;
// Three bars phase-shifted by 0, -2*STEP_MS, and -STEP_MS over a 3-step linear sweep.
const INPUT_RANGE = [0, 1 / 3, 2 / 3, 1];
const OUTPUT_RANGES: readonly (readonly number[])[] = [
  [1, 0.28, 0.28, 1],
  [0.28, 1, 0.28, 0.28],
  [0.28, 0.28, 1, 0.28],
];

export function ButtonLoader({ color }: { color?: string }) {
  const palette = useAppTheme();
  const [reducedMotion, setReducedMotion] = useState(false);
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (active) setReducedMotion(enabled);
      })
      .catch(() => {});
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
      setReducedMotion(enabled);
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (reducedMotion) {
      progress.stopAnimation();
      progress.setValue(0);
      return;
    }
    progress.setValue(0);
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: CYCLE_MS,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [progress, reducedMotion]);

  const opacities = useMemo(
    () =>
      OUTPUT_RANGES.map((outputRange) =>
        progress.interpolate({
          inputRange: INPUT_RANGE,
          outputRange: [...outputRange],
        }),
      ),
    [progress],
  );

  const barColor = color ?? palette.accent;

  return (
    <View accessible accessibilityRole="progressbar" accessibilityState={{ busy: true }} style={styles.row}>
      {opacities.map((opacity, index) => (
        <Animated.View
          key={index}
          style={[
            styles.light,
            { backgroundColor: barColor },
            !reducedMotion && { opacity },
          ]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    width: 22,
    height: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  light: {
    width: 3,
    height: 14,
    borderRadius: 1.5,
  },
});
