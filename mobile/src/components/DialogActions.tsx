import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useAppTheme } from '../lib/appTheme';
import { useI18n } from '../lib/i18n';
import { KittyLoader } from './KittyLoader';
import { TactileKey } from './TactileKey';

interface DialogActionsProps {
  confirmText: string;
  cancelText?: string;
  destructive?: boolean;
  busy: boolean;
  confirmDisabled?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function DialogActions({
  confirmText,
  cancelText,
  destructive = false,
  busy,
  confirmDisabled = false,
  onCancel,
  onConfirm,
}: DialogActionsProps) {
  const palette = useAppTheme();
  const { t } = useI18n();
  const tone = destructive ? 'danger' : 'accent';
  const color = palette.isDark ? palette[tone] : palette.text;

  return (
    <View style={styles.row}>
      <TactileKey
        label={cancelText ?? t('common.cancel')}
        onPress={onCancel}
        disabled={busy}
        haptic={false}
        style={styles.button}
        textStyle={styles.label}
      />
      <TactileKey
        label={busy ? undefined : confirmText}
        accessibilityLabel={confirmText}
        tone={destructive ? 'danger' : 'primary'}
        ledTone={busy ? undefined : tone}
        onPress={onConfirm}
        disabled={confirmDisabled}
        busy={busy}
        haptic={false}
        style={styles.button}
        textStyle={[styles.label, { color }]}
      >
        {busy && <KittyLoader size="xs" color={color} />}
      </TactileKey>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  button: {
    flex: 1,
    minHeight: 48,
    paddingHorizontal: 8,
  },
  label: {
    flexShrink: 1,
    textAlign: 'center',
    fontSize: 14,
    fontWeight: '700',
  },
});
