import React from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { DialogActions } from './DialogActions';
import { TactileKey } from './TactileKey';
import { useAppTheme } from '../lib/appTheme';
import { useI18n } from '../lib/i18n';

const touchPadding = 4;
const buttonHitSlop = { top: touchPadding, bottom: touchPadding };

export interface DialogCardAction {
  label: string;
  tone?: 'default' | 'primary' | 'danger';
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  haptic?: boolean;
}

export interface DialogCardProps {
  title: string;
  message?: string;
  actions?: DialogCardAction[];
  confirmText?: string;
  cancelText?: string;
  destructive?: boolean;
  busy?: boolean;
  onCancel?: () => void;
  onConfirm?: () => void;
}

export function DialogCard({
  title,
  message,
  actions,
  confirmText,
  cancelText,
  destructive = false,
  busy = false,
  onCancel,
  onConfirm,
}: DialogCardProps) {
  const palette = useAppTheme();
  const { t } = useI18n();

  const triggerAction = (action: DialogCardAction) => {
    if (action.disabled || action.busy) return;
    if (Platform.OS !== 'web' && action.haptic !== false && action.tone && action.tone !== 'default') {
      Haptics.impactAsync(
        action.tone === 'danger'
          ? Haptics.ImpactFeedbackStyle.Medium
          : Haptics.ImpactFeedbackStyle.Light
      ).catch(() => {});
    }
    action.onPress();
  };

  const stacked = !!actions && actions.length > 2;

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: palette.surface, borderColor: palette.border },
      ]}
    >
      <Text style={[styles.title, { color: palette.text }]} numberOfLines={2}>
        {title}
      </Text>

      {!!message && (
        <ScrollView
          style={styles.messageScroll}
          bounces={false}
          showsVerticalScrollIndicator
        >
          <Text style={[styles.message, { color: palette.textMuted }]}>{message}</Text>
        </ScrollView>
      )}

      {actions ? (
        <View style={stacked ? styles.stackedActions : styles.rowActions}>
          {actions.map((action, index) => {
            const tone = action.tone ?? 'default';
            const ledTone =
              tone === 'danger' ? 'danger' : tone === 'primary' ? 'accent' : undefined;
            const color =
              tone === 'danger'
                ? palette.isDark
                  ? palette.danger
                  : palette.text
                : tone === 'primary'
                  ? palette.isDark
                    ? palette.accent
                    : palette.text
                  : palette.text;

            return (
              <TactileKey
                key={`${index}-${action.label}`}
                label={action.label}
                tone={tone}
                ledTone={ledTone}
                onPress={() => triggerAction(action)}
                disabled={action.disabled}
                busy={action.busy}
                haptic={false}
                hitSlop={stacked ? undefined : buttonHitSlop}
                style={stacked ? styles.stackedButton : styles.rowButton}
                textStyle={[styles.actionLabel, { color }]}
              />
            );
          })}
        </View>
      ) : (
        <DialogActions
          cancelText={cancelText}
          confirmText={confirmText ?? t('common.confirm')}
          destructive={destructive}
          busy={busy}
          onCancel={onCancel ?? (() => {})}
          onConfirm={onConfirm ?? (() => {})}
        />
      )}
    </View>
  );
}

export interface ConfirmDialogProps {
  visible: boolean;
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  destructive?: boolean;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDialog({
  visible,
  title,
  message,
  confirmText,
  cancelText,
  destructive = false,
  busy = false,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const { t } = useI18n();

  const handleConfirmPress = () => {
    if (busy) return;
    if (Platform.OS !== 'web') {
      Haptics.impactAsync(
        destructive ? Haptics.ImpactFeedbackStyle.Medium : Haptics.ImpactFeedbackStyle.Light
      ).catch(() => {});
    }
    onConfirm();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => {
        if (!busy) onCancel();
      }}
    >
      <View style={styles.backdrop}>
        <Pressable
          style={StyleSheet.absoluteFill}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
          onPress={() => {
            if (!busy) onCancel();
          }}
        />
        <DialogCard
          title={title}
          message={message}
          confirmText={confirmText ?? t('common.confirm')}
          cancelText={cancelText}
          destructive={destructive}
          busy={busy}
          onCancel={onCancel}
          onConfirm={handleConfirmPress}
        />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.62)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 24,
  },
  card: {
    width: '100%',
    maxWidth: 360,
    maxHeight: '100%',
    borderRadius: 16,
    borderWidth: 1,
    padding: 18,
    gap: 14,
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
  },
  messageScroll: {
    maxHeight: 280,
    flexGrow: 0,
    flexShrink: 1,
  },
  message: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  rowActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    columnGap: 8,
    rowGap: 12,
    paddingVertical: touchPadding,
  },
  rowButton: {
    minWidth: 88,
    flexShrink: 1,
    minHeight: 40,
    paddingHorizontal: 12,
  },
  stackedActions: {
    gap: 8,
    paddingTop: 2,
  },
  stackedButton: {
    width: '100%',
    minHeight: 42,
    paddingHorizontal: 14,
  },
  actionLabel: {
    flexShrink: 1,
    textAlign: 'center',
    fontSize: 13,
    fontWeight: '600',
  },
});
