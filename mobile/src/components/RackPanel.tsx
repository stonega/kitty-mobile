import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { MONO_FONT, useAppTheme } from '../lib/appTheme';
import { StatusLed, type LedTone } from './StatusLed';

interface RackPanelProps {
  title?: string;
  code?: string;
  ledTone?: LedTone;
  ledPulse?: boolean;
  rightSlot?: React.ReactNode;
  showScrews?: boolean;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
}

export function RackPanel({
  title,
  code,
  ledTone,
  ledPulse,
  rightSlot,
  showScrews = false,
  children,
  style,
  contentStyle,
}: RackPanelProps) {
  const palette = useAppTheme();

  return (
    <View
      style={[
        styles.panel,
        {
          backgroundColor: palette.surface,
          borderColor: palette.border,
          borderTopColor: palette.bezelLight,
          borderBottomColor: palette.bezelDark,
        },
        style,
      ]}
    >
      {(title || code || rightSlot || ledTone) && (
        <View
          style={[
            styles.header,
            {
              backgroundColor: palette.recessed,
              borderBottomColor: palette.hairline,
            },
          ]}
        >
          <View style={styles.headerLeft}>
            {showScrews && (
              <View
                style={[
                  styles.screw,
                  { backgroundColor: palette.ledOff, borderColor: palette.bezelDark },
                ]}
              />
            )}
            {ledTone && <StatusLed tone={ledTone} pulse={ledPulse} size={6} />}
            {title && (
              <Text style={[styles.title, { color: palette.textMuted }]} numberOfLines={1}>
                {title}
              </Text>
            )}
            {code && (
              <Text style={[styles.code, { color: palette.accent }]} numberOfLines={1}>
                {code}
              </Text>
            )}
          </View>
          <View style={styles.headerRight}>
            {rightSlot}
            {showScrews && (
              <View
                style={[
                  styles.screw,
                  { backgroundColor: palette.ledOff, borderColor: palette.bezelDark },
                ]}
              />
            )}
          </View>
        </View>
      )}
      <View style={[styles.content, contentStyle]}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    borderRadius: 6,
    borderWidth: 1,
    borderBottomWidth: 2,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderBottomWidth: 1,
    gap: 8,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flexShrink: 1,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  title: {
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.2,
    textTransform: 'uppercase',
  },
  code: {
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  screw: {
    width: 4,
    height: 4,
    borderRadius: 2,
    borderWidth: 0.5,
    opacity: 0.65,
  },
  content: {
    padding: 12,
  },
});
