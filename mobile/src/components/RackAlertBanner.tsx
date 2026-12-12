import React from 'react';
import {
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MONO_FONT, useAppTheme } from '../lib/appTheme';
import { StatusLed, type LedTone } from './StatusLed';

interface RackAlertBannerProps {
  tone: Exclude<LedTone, 'idle'>;
  code: string;
  message: string;
  pulse?: boolean;
  variant?: 'card' | 'bar';
  onPress?: () => void;
  actionLabel?: string;
  onAction?: () => void;
  actionDisabled?: boolean;
  onDismiss?: () => void;
  rightSlot?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}

export function RackAlertBanner({
  tone,
  code,
  message,
  pulse = false,
  variant = 'card',
  onPress,
  actionLabel,
  onAction,
  actionDisabled = false,
  onDismiss,
  rightSlot,
  style,
}: RackAlertBannerProps) {
  const palette = useAppTheme();

  const toneColor =
    tone === 'success'
      ? palette.success
      : tone === 'warning'
        ? palette.warning
        : tone === 'danger'
          ? palette.danger
          : palette.accent;

  const isCard = variant === 'card';

  const body = (
    <View style={styles.mainRow}>
      <View style={styles.codeBlock}>
        <StatusLed tone={tone} pulse={pulse} shape="bar" size={4} style={styles.ledBar} />
        <Text style={[styles.codeText, { color: toneColor }]}>{code}</Text>
      </View>
      <View style={[styles.divider, { backgroundColor: palette.hairline }]} />
      <Text style={[styles.message, { color: palette.text }]} numberOfLines={2}>
        {message}
      </Text>
      {onPress && !actionLabel && (
        <Ionicons name="chevron-forward" size={14} color={toneColor} />
      )}
    </View>
  );

  return (
    <View
      style={[
        styles.base,
        isCard ? styles.card : styles.bar,
        {
          backgroundColor: palette.recessed,
          borderColor: `${toneColor}55`,
          borderLeftColor: toneColor,
        },
        style,
      ]}
    >
      {onPress ? (
        <TouchableOpacity activeOpacity={0.75} onPress={onPress} style={styles.pressArea}>
          {body}
        </TouchableOpacity>
      ) : (
        <View style={styles.pressArea}>{body}</View>
      )}

      {actionLabel && onAction && (
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={onAction}
          disabled={actionDisabled}
          style={[
            styles.actionBtn,
            {
              backgroundColor: `${toneColor}1c`,
              borderColor: `${toneColor}66`,
            },
            actionDisabled && styles.disabled,
          ]}
        >
          <Text style={[styles.actionText, { color: toneColor }]}>{actionLabel}</Text>
        </TouchableOpacity>
      )}

      {rightSlot}

      {onDismiss && (
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={onDismiss}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityLabel="Dismiss notification"
          style={[
            styles.dismissBtn,
            {
              backgroundColor: palette.surface,
              borderColor: palette.hairline,
            },
          ]}
        >
          <Ionicons name="close" size={13} color={palette.textMuted} />
        </TouchableOpacity>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderLeftWidth: 3,
  },
  card: {
    marginHorizontal: 14,
    marginTop: 8,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 4,
    borderWidth: 1,
  },
  bar: {
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  pressArea: {
    flex: 1,
  },
  mainRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  codeBlock: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  ledBar: {
    width: 3,
    height: 10,
  },
  codeText: {
    fontFamily: MONO_FONT,
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  divider: {
    width: 1,
    height: 12,
  },
  message: {
    flex: 1,
    fontSize: 12,
    fontWeight: '500',
    lineHeight: 16,
  },
  actionBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 3,
    borderWidth: 1,
  },
  actionText: {
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  dismissBtn: {
    width: 22,
    height: 22,
    borderRadius: 3,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabled: {
    opacity: 0.45,
  },
});
