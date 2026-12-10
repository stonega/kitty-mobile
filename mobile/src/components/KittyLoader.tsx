import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';
import { useAppTheme } from '../lib/appTheme';

interface KittyLoaderProps {
  size?: 'sm' | 'md' | 'lg';
  color?: string;
  eyeColor?: string;
  label?: string;
  horizontal?: boolean;
}

const SIZE_MAP = {
  sm: 26,
  md: 48,
  lg: 64,
} as const;

export function KittyLoader({
  size = 'md',
  color,
  eyeColor,
  label,
  horizontal = false,
}: KittyLoaderProps) {
  const palette = useAppTheme();
  const fill = color ?? palette.accent;
  const cutout = eyeColor ?? palette.bg;
  const px = SIZE_MAP[size];

  const bounce = useRef(new Animated.Value(0)).current;
  const blink = useRef(new Animated.Value(1)).current;
  const tilt = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const bounceLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(bounce, {
          toValue: 1,
          duration: 380,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(bounce, {
          toValue: 0,
          duration: 420,
          easing: Easing.in(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.delay(120),
      ])
    );

    const tiltLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(tilt, {
          toValue: 1,
          duration: 460,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(tilt, {
          toValue: -1,
          duration: 460,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ])
    );

    const blinkLoop = Animated.loop(
      Animated.sequence([
        Animated.delay(1900),
        Animated.timing(blink, {
          toValue: 0.12,
          duration: 90,
          useNativeDriver: true,
        }),
        Animated.timing(blink, {
          toValue: 1,
          duration: 110,
          useNativeDriver: true,
        }),
        Animated.delay(220),
        Animated.timing(blink, {
          toValue: 0.12,
          duration: 80,
          useNativeDriver: true,
        }),
        Animated.timing(blink, {
          toValue: 1,
          duration: 100,
          useNativeDriver: true,
        }),
      ])
    );

    bounceLoop.start();
    tiltLoop.start();
    blinkLoop.start();

    return () => {
      bounceLoop.stop();
      tiltLoop.stop();
      blinkLoop.stop();
    };
  }, [bounce, blink, tilt]);

  const translateY = bounce.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -Math.max(3, Math.round(px * 0.15))],
  });

  const scaleX = bounce.interpolate({
    inputRange: [0, 0.25, 1],
    outputRange: [1.05, 0.96, 0.97],
  });

  const scaleY = bounce.interpolate({
    inputRange: [0, 0.25, 1],
    outputRange: [0.94, 1.04, 1.03],
  });

  const rotate = tilt.interpolate({
    inputRange: [-1, 1],
    outputRange: ['-5deg', '5deg'],
  });

  const shadowScale = bounce.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 0.72],
  });

  const shadowOpacity = bounce.interpolate({
    inputRange: [0, 1],
    outputRange: [0.28, 0.1],
  });

  const headW = px;
  const headH = Math.round(px * 0.78);
  const earSize = Math.round(px * 0.34);
  const earOffset = Math.round(px * 0.08);
  const eyeW = Math.max(3, Math.round(px * 0.13));
  const eyeH = Math.max(4, Math.round(px * 0.17));
  const noseW = Math.max(3, Math.round(px * 0.11));
  const noseH = Math.max(2, Math.round(px * 0.08));
  const whiskerW = Math.max(4, Math.round(px * 0.2));
  const whiskerH = Math.max(1.5, Math.round(px * 0.045));

  return (
    <View style={[styles.root, horizontal && styles.rootHorizontal]}>
      <View style={[styles.stage, { width: px + whiskerW, height: px + Math.round(px * 0.22) }]}>
        <Animated.View
          style={[
            styles.kittyWrap,
            {
              transform: [{ translateY }, { rotate }, { scaleX }, { scaleY }],
            },
          ]}
        >
          {/* Left & Right Pointy Ears */}
          <View
            style={[
              styles.ear,
              {
                width: earSize,
                height: earSize,
                left: earOffset,
                top: 0,
                backgroundColor: fill,
                borderTopLeftRadius: Math.round(earSize * 0.25),
                transform: [{ rotate: '-18deg' }],
              },
            ]}
          />
          <View
            style={[
              styles.ear,
              {
                width: earSize,
                height: earSize,
                right: earOffset,
                top: 0,
                backgroundColor: fill,
                borderTopRightRadius: Math.round(earSize * 0.25),
                transform: [{ rotate: '18deg' }],
              },
            ]}
          />

          {/* Side Whiskers */}
          <View
            style={[
              styles.whisker,
              {
                width: whiskerW,
                height: whiskerH,
                left: -Math.round(whiskerW * 0.45),
                top: Math.round(headH * 0.62),
                backgroundColor: fill,
                transform: [{ rotate: '8deg' }],
              },
            ]}
          />
          <View
            style={[
              styles.whisker,
              {
                width: whiskerW,
                height: whiskerH,
                left: -Math.round(whiskerW * 0.4),
                top: Math.round(headH * 0.8),
                backgroundColor: fill,
                transform: [{ rotate: '-8deg' }],
              },
            ]}
          />
          <View
            style={[
              styles.whisker,
              {
                width: whiskerW,
                height: whiskerH,
                right: -Math.round(whiskerW * 0.45),
                top: Math.round(headH * 0.62),
                backgroundColor: fill,
                transform: [{ rotate: '-8deg' }],
              },
            ]}
          />
          <View
            style={[
              styles.whisker,
              {
                width: whiskerW,
                height: whiskerH,
                right: -Math.round(whiskerW * 0.4),
                top: Math.round(headH * 0.8),
                backgroundColor: fill,
                transform: [{ rotate: '8deg' }],
              },
            ]}
          />

          {/* Solid Rounded Kitty Head */}
          <View
            style={[
              styles.head,
              {
                width: headW,
                height: headH,
                marginTop: Math.round(earSize * 0.42),
                borderRadius: Math.round(headH * 0.48),
                backgroundColor: fill,
              },
            ]}
          >
            {/* Blinking Eyes */}
            <View style={[styles.eyesRow, { gap: Math.round(headW * 0.24) }]}>
              <Animated.View
                style={{
                  width: eyeW,
                  height: eyeH,
                  borderRadius: eyeW,
                  backgroundColor: cutout,
                  transform: [{ scaleY: blink }],
                }}
              />
              <Animated.View
                style={{
                  width: eyeW,
                  height: eyeH,
                  borderRadius: eyeW,
                  backgroundColor: cutout,
                  transform: [{ scaleY: blink }],
                }}
              />
            </View>
            {/* Cute Tiny Nose */}
            <View
              style={{
                width: noseW,
                height: noseH,
                borderRadius: noseW,
                backgroundColor: cutout,
                marginTop: Math.max(2, Math.round(px * 0.06)),
                opacity: 0.9,
              }}
            />
          </View>
        </Animated.View>

        {/* Ground Shadow */}
        <Animated.View
          style={{
            width: Math.round(headW * 0.64),
            height: Math.max(3, Math.round(px * 0.08)),
            borderRadius: 999,
            backgroundColor: fill,
            marginTop: Math.max(3, Math.round(px * 0.08)),
            opacity: shadowOpacity,
            transform: [{ scaleX: shadowScale }],
          }}
        />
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
  kittyWrap: {
    position: 'relative',
    alignItems: 'center',
  },
  ear: {
    position: 'absolute',
  },
  whisker: {
    position: 'absolute',
    borderRadius: 999,
    opacity: 0.85,
  },
  head: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 2,
  },
  eyesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
  },
  labelSm: {
    fontSize: 12,
  },
});
