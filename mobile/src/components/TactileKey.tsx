import React from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type PressableProps,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { MONO_FONT, useAppTheme } from '../lib/appTheme';
import { StatusLed, type LedTone } from './StatusLed';

export type TactileKeyTone = 'default' | 'primary' | 'danger' | 'active';

interface TactileKeyProps {
  label?: string;
  onPress: () => void;
  onLongPress?: () => void;
  tone?: TactileKeyTone;
  ledTone?: LedTone;
  disabled?: boolean;
  busy?: boolean;
  compact?: boolean;
  haptic?: boolean;
  hitSlop?: PressableProps['hitSlop'];
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
  children?: React.ReactNode;
}

export function TactileKey({
  label,
  onPress,
  onLongPress,
  tone = 'default',
  ledTone,
  disabled = false,
  busy = false,
  compact = false,
  haptic = true,
  hitSlop,
  accessibilityLabel,
  style,
  textStyle,
  children,
}: TactileKeyProps) {
  const palette = useAppTheme();
  // Keep the label in layout so a loading indicator doesn't resize the key.
  const showIndicator = busy && !!children;

  const bg =
    tone === 'primary'
      ? `${palette.accent}24`
      : tone === 'danger'
        ? `${palette.danger}22`
        : tone === 'active'
          ? `${palette.accent}1f`
          : palette.surfaceElevated;

  const border =
    tone === 'primary' || tone === 'active'
      ? palette.accent
      : tone === 'danger'
        ? palette.danger
        : palette.border;

  const labelColor =
    tone === 'primary' || tone === 'active'
      ? palette.accent
      : tone === 'danger'
        ? palette.danger
        : palette.text;

  return (
    <Pressable
      disabled={disabled || busy}
      hitSlop={hitSlop}
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy, busy }}
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={() => {
        if (haptic) {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        }
        onPress();
      }}
      onLongPress={
        onLongPress
          ? () => {
              if (haptic) {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
              }
              onLongPress();
            }
          : undefined
      }
      style={({ pressed }) => [
        styles.key,
        compact && styles.keyCompact,
        {
          backgroundColor: bg,
          borderColor: border,
          borderTopColor: tone === 'default' ? palette.bezelLight : border,
          borderBottomColor: tone === 'default' ? palette.bezelDark : border,
          borderBottomWidth: pressed ? 1 : 2.5,
          transform: [{ translateY: pressed ? 1 : 0 }],
          opacity: disabled ? 0.45 : pressed ? 0.92 : 1,
        },
        style,
      ]}
    >
      <View style={[styles.inner, showIndicator && styles.hidden]}>
        {ledTone && <StatusLed tone={ledTone} size={5} />}
        {label ? (
          <Text style={[styles.label, compact && styles.labelCompact, { color: labelColor }, textStyle]}>
            {label}
          </Text>
        ) : null}
        {!showIndicator && children}
      </View>
      {showIndicator && <View style={styles.indicator}>{children}</View>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  key: {
    borderRadius: 4,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 7,
    minHeight: 34,
    justifyContent: 'center',
    alignItems: 'center',
  },
  keyCompact: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    minHeight: 30,
  },
  inner: {
    flexDirection: 'row',
    maxWidth: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  hidden: {
    opacity: 0,
  },
  indicator: {
    position: 'absolute',
  },
  label: {
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.3,
  },
  labelCompact: {
    fontSize: 11,
  },
});
