import React, { useEffect, useState } from 'react';
import { Animated, StyleSheet, View, type ViewStyle } from 'react-native';
import { useAppTheme } from '../lib/appTheme';

export type LedTone = 'success' | 'warning' | 'danger' | 'accent' | 'idle';

interface StatusLedProps {
  tone?: LedTone;
  pulse?: boolean;
  size?: number;
  shape?: 'dot' | 'bar';
  style?: ViewStyle;
}

export function StatusLed({
  tone = 'idle',
  pulse = false,
  size = 7,
  shape = 'dot',
  style,
}: StatusLedProps) {
  const palette = useAppTheme();
  const [opacity] = useState(() => new Animated.Value(1));

  useEffect(() => {
    if (!pulse || tone === 'idle') {
      opacity.setValue(1);
      return;
    }
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.35,
          duration: 620,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 620,
          useNativeDriver: true,
        }),
      ])
    );
    anim.start();
    return () => anim.stop();
  }, [opacity, pulse, tone]);

  const color =
    tone === 'success'
      ? palette.success
      : tone === 'warning'
        ? palette.warning
        : tone === 'danger'
          ? palette.danger
          : tone === 'accent'
            ? palette.accent
            : palette.ledOff;

  const isLit = tone !== 'idle';

  if (shape === 'bar') {
    return (
      <Animated.View
        style={[
          styles.bar,
          {
            width: Math.max(3, Math.round(size * 0.45)),
            height: Math.max(12, Math.round(size * 2)),
            backgroundColor: color,
            opacity,
          },
          isLit && {
            shadowColor: color,
            shadowOpacity: 0.75,
            shadowRadius: 4,
            shadowOffset: { width: 0, height: 0 },
          },
          style,
        ]}
      />
    );
  }

  return (
    <View
      style={[
        styles.socket,
        {
          width: size + 4,
          height: size + 4,
          borderRadius: (size + 4) / 2,
          backgroundColor: palette.recessed,
          borderColor: palette.hairline,
        },
        style,
      ]}
    >
      <Animated.View
        style={[
          {
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: color,
            opacity,
          },
          isLit && {
            shadowColor: color,
            shadowOpacity: 0.85,
            shadowRadius: 4,
            shadowOffset: { width: 0, height: 0 },
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  socket: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  bar: {
    borderRadius: 1.5,
  },
});
