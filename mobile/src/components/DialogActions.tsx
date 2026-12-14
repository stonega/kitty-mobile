import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useAppTheme } from '../lib/appTheme';
import { useI18n } from '../lib/i18n';
import { KittyLoader } from './KittyLoader';
import { TactileKey } from './TactileKey';

const touchPadding = 4;
const buttonHitSlop = { top: touchPadding, bottom: touchPadding };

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
        hitSlop={buttonHitSlop}
        style={styles.button}
        textStyle={styles.label}
      />
      <TactileKey
        label={confirmText}
        tone={destructive ? 'danger' : 'primary'}
        ledTone={tone}
        onPress={onConfirm}
        disabled={confirmDisabled}
        busy={busy}
        haptic={false}
        hitSlop={buttonHitSlop}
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
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    columnGap: 8,
    rowGap: 12,
    paddingVertical: touchPadding,
  },
  button: {
    minWidth: 88,
    flexShrink: 1,
    minHeight: 40,
    paddingHorizontal: 12,
  },
  label: {
    flexShrink: 1,
    textAlign: 'center',
    fontSize: 13,
    fontWeight: '600',
  },
});
