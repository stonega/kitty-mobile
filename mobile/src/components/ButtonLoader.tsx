import React from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useReducedMotion } from 'react-native-reanimated';
import { useAppTheme } from '../lib/appTheme';

const STEP_MS = 240;
// Start all three lights in phase with the first sweep, even on a short request.
const DELAYS = [0, -2 * STEP_MS, -STEP_MS];
const pulse = {
  from: { opacity: 1 },
  '33%': { opacity: 0.28 },
  '67%': { opacity: 0.28 },
  to: { opacity: 1 },
};

export function ButtonLoader({ color }: { color?: string }) {
  const palette = useAppTheme();
  const reducedMotion = useReducedMotion();

  return (
    <View accessible accessibilityRole="progressbar" accessibilityState={{ busy: true }} style={styles.row}>
      {DELAYS.map((delay) => (
        <Animated.View
          key={delay}
          style={[
            styles.light,
            { backgroundColor: color ?? palette.accent },
            !reducedMotion && {
              animationName: pulse,
              animationDuration: STEP_MS * 3,
              animationDelay: delay,
              animationIterationCount: 'infinite',
              animationTimingFunction: 'linear',
            },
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
