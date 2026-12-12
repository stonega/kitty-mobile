import React from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../lib/appTheme';
import { useI18n } from '../lib/i18n';

export interface ConfirmDialogProps {
  visible: boolean;
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  destructive?: boolean;
  icon?: keyof typeof Ionicons.glyphMap;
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
  icon,
  busy = false,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const palette = useAppTheme();
  const { t } = useI18n();
  const resolvedConfirmText = confirmText ?? t('common.confirm');
  const resolvedCancelText = cancelText ?? t('common.cancel');
  const accentColor = destructive ? palette.danger : palette.accent;
  const confirmTextColor = destructive ? '#ffffff' : palette.accentText;
  const resolvedIcon =
    icon ?? (destructive ? 'warning-outline' : 'help-circle-outline');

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
      <TouchableOpacity
        style={styles.backdrop}
        activeOpacity={1}
        onPress={() => {
          if (!busy) onCancel();
        }}
      >
        <View
          style={[
            styles.card,
            { backgroundColor: palette.surface, borderColor: palette.border },
          ]}
          onStartShouldSetResponder={() => true}
        >
          <View style={styles.headerRow}>
            <View
              style={[
                styles.iconBadge,
                {
                  backgroundColor: `${accentColor}1c`,
                  borderColor: `${accentColor}44`,
                },
              ]}
            >
              <Ionicons name={resolvedIcon} size={18} color={accentColor} />
            </View>
            <Text style={[styles.title, { color: palette.text }]} numberOfLines={1}>
              {title}
            </Text>
          </View>

          <Text style={[styles.message, { color: palette.textMuted }]}>{message}</Text>

          <View style={styles.footer}>
            <TouchableOpacity
              onPress={onCancel}
              disabled={busy}
              style={[
                styles.btn,
                styles.cancelBtn,
                { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                busy && styles.btnDisabled,
              ]}
              accessibilityLabel={resolvedCancelText}
            >
              <Text style={[styles.cancelText, { color: palette.text }]}>{resolvedCancelText}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={handleConfirmPress}
              disabled={busy}
              style={[
                styles.btn,
                styles.confirmBtn,
                { backgroundColor: accentColor },
                busy && styles.btnDisabled,
              ]}
              accessibilityLabel={resolvedConfirmText}
            >
              {busy ? (
                <ActivityIndicator size="small" color={confirmTextColor} />
              ) : (
                <Text style={[styles.confirmText, { color: confirmTextColor }]}>
                  {resolvedConfirmText}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </TouchableOpacity>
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
  },
  card: {
    width: '100%',
    maxWidth: 360,
    borderRadius: 16,
    borderWidth: 1,
    padding: 18,
    gap: 14,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  iconBadge: {
    width: 32,
    height: 32,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
  },
  message: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 4,
  },
  btn: {
    minWidth: 84,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtn: {
    borderWidth: 1,
  },
  confirmBtn: {},
  cancelText: {
    fontSize: 14,
    fontWeight: '600',
  },
  confirmText: {
    fontSize: 14,
    fontWeight: '700',
  },
  btnDisabled: {
    opacity: 0.55,
  },
});
