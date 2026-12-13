import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useAppTheme } from '../lib/appTheme';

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
