import React from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { MONO_FONT, useAppTheme } from '../lib/appTheme';

export interface PortMatrixItem {
  key: string;
  portLabel: string;
  instanceName?: string;
  title: string;
  isRunning: boolean;
  isAI: boolean;
  isPinned?: boolean;
  onPress: () => void;
}

interface PortMatrixStripProps {
  items: PortMatrixItem[];
  runningCount: number;
  aiCount: number;
}

export function PortMatrixStrip({ items, runningCount, aiCount }: PortMatrixStripProps) {
  const palette = useAppTheme();
  if (items.length === 0) return null;

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: palette.recessed,
          borderColor: palette.border,
          borderTopColor: palette.bezelDark,
          borderBottomColor: palette.bezelLight,
        },
      ]}
    >
      <View style={[styles.metaRow, { borderRightColor: palette.border }]}>
        <Text style={[styles.silkLabel, { color: palette.text }]}>
          PORTS {String(items.length).padStart(2, '0')}
        </Text>
        <View style={styles.legendRow}>
          <View style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: palette.success }]} />
            <Text style={[styles.legendText, { color: palette.textMuted }]}>
              RUN {runningCount}
            </Text>
          </View>
          {aiCount > 0 && (
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: palette.warning }]} />
              <Text style={[styles.legendText, { color: palette.textMuted }]}>
                AI {aiCount}
              </Text>
            </View>
          )}
        </View>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.portsRow}
      >
        {items.map((item) => {
          const runLedColor = item.isRunning ? palette.success : palette.ledOff;
          const borderColor = item.isPinned
            ? palette.accent
            : item.isRunning
              ? `${palette.success}88`
              : item.isAI
                ? `${palette.warning}55`
                : palette.hairline;

          return (
            <TouchableOpacity
              key={item.key}
              activeOpacity={0.75}
              onPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                item.onPress();
              }}
              accessibilityLabel={`${item.instanceName ?? ''} Port ${item.portLabel} ${item.title}`.trim()}
              accessibilityRole="button"
              style={[
                styles.portCell,
                {
                  backgroundColor: palette.surface,
                  borderColor,
                },
              ]}
            >
              <View style={styles.portLedRow}>
                <View
                  style={[
                    styles.portLed,
                    { backgroundColor: runLedColor },
                    item.isRunning && {
                      shadowColor: runLedColor,
                      shadowOpacity: 0.85,
                      shadowRadius: 3,
                      shadowOffset: { width: 0, height: 0 },
                    },
                  ]}
                />
                {item.isAI && (
                  <View
                    style={[
                      styles.portMiniDot,
                      {
                        backgroundColor: palette.warning,
                        shadowColor: palette.warning,
                        shadowOpacity: 0.85,
                        shadowRadius: 2.5,
                        shadowOffset: { width: 0, height: 0 },
                      },
                    ]}
                  />
                )}
              </View>
              <Text
                style={[
                  styles.portNum,
                  { color: item.isPinned ? palette.accent : item.isRunning ? palette.text : palette.textMuted },
                ]}
                numberOfLines={1}
              >
                {item.instanceName ? `${item.instanceName} · ${item.portLabel}` : item.portLabel}
              </Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
  );
}

interface SegmentedMeterProps {
  value: number;
  max: number;
  segments?: number;
  tone?: 'accent' | 'success' | 'warning' | 'danger';
}

export function SegmentedMeter({
  value,
  max,
  segments = 10,
  tone = 'accent',
}: SegmentedMeterProps) {
  const palette = useAppTheme();
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const activeCount = Math.round(ratio * segments);
  const activeColor =
    tone === 'success'
      ? palette.success
      : tone === 'warning'
        ? palette.warning
        : tone === 'danger'
          ? palette.danger
          : palette.accent;

  return (
    <View style={styles.meterRow}>
      {Array.from({ length: segments }).map((_, idx) => {
        const lit = idx < activeCount;
        return (
          <View
            key={idx}
            style={[
              styles.meterSeg,
              {
                backgroundColor: lit ? activeColor : palette.ledOff,
                opacity: lit ? 1 : 0.55,
              },
            ]}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 14,
    marginTop: 2,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 5,
    borderWidth: 1,
    gap: 10,
  },
  metaRow: {
    gap: 4,
    paddingRight: 10,
    borderRightWidth: 1,
  },
  silkLabel: {
    fontFamily: MONO_FONT,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  legendDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
  },
  legendText: {
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  portsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  portCell: {
    minWidth: 36,
    minHeight: 36,
    borderRadius: 3,
    borderWidth: 1,
    paddingHorizontal: 5,
    paddingVertical: 4,
    justifyContent: 'center',
    gap: 4,
    alignItems: 'center',
  },
  portLedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  portLed: {
    width: 10,
    height: 3,
    borderRadius: 1,
  },
  portMiniDot: {
    width: 3,
    height: 3,
    borderRadius: 1.5,
  },
  portNum: {
    fontFamily: MONO_FONT,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  meterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2.5,
  },
  meterSeg: {
    flex: 1,
    height: 5,
    borderRadius: 1,
  },
});
