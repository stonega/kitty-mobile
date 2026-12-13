import React, { useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';
import { useAppTheme } from '../lib/appTheme';

interface KittyLoaderProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  color?: string;
  label?: string;
  horizontal?: boolean;
}

const PIXEL_SIZE = { xs: 1, sm: 2, md: 2.5, lg: 3 };

export function KittyLoader({ size = 'md', color, label, horizontal = false }: KittyLoaderProps) {
  const palette = useAppTheme();
  const fill = color ?? palette.accent;
  const p = PIXEL_SIZE[size];
  const [clock] = useState(() => new Animated.Value(0));

  useEffect(() => {
    const blink = Animated.loop(
      Animated.timing(clock, {
        toValue: 1600,
        duration: 1600,
        easing: Easing.linear,
        useNativeDriver: true,
        isInteraction: false,
      })
    );
    blink.start();
    return () => blink.stop();
  }, [clock]);

  // The two eyes share a single blink. Close the pupil gap as each eye becomes a line.
  const scaleY = clock.interpolate({
    inputRange: [0, 260, 340, 430, 540, 1600],
    outputRange: [1, 1, 0.125, 0.125, 1, 1],
  });
  const lid = scaleY.interpolate({ inputRange: [0.125, 0.35, 1], outputRange: [1, 0, 0] });
  const tip = { width: 4 * p, height: p, backgroundColor: fill };
  const rim = { width: 6 * p, height: p, backgroundColor: fill };

  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityState={{ busy: true }}
      accessibilityLabel={label}
      style={[styles.root, horizontal && styles.horizontal]}
    >
      <Animated.View style={{ flexDirection: 'row', gap: 6 * p, transform: [{ scaleY }] }}>
        {['left', 'right'].map((side) => (
          <View key={side} style={styles.eye}>
            <View style={tip} />
            <View style={rim} />
            <View style={{ borderColor: fill, borderLeftWidth: 3 * p, borderRightWidth: 3 * p }}>
              <Animated.View style={{ width: 2 * p, height: 4 * p, backgroundColor: fill, opacity: lid }} />
            </View>
            <View style={rim} />
            <View style={tip} />
          </View>
        ))}
      </Animated.View>
      {!!label && (
        <Text style={[styles.label, { color: palette.textMuted, fontSize: size === 'sm' ? 12 : 13 }]}>
          {label}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    minHeight: 20,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  horizontal: {
    flexDirection: 'row',
    gap: 10,
  },
  eye: {
    alignItems: 'center',
  },
  label: {
    flexShrink: 1,
    fontWeight: '600',
  },
});
