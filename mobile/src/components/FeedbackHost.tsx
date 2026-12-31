import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import {
  Animated,
  BackHandler,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import Ionicons from '@expo/vector-icons/Ionicons';
import { MONO_FONT, useAppTheme, type AppPalette } from '../lib/appTheme';
import { useI18n } from '../lib/i18n';
import {
  closeFeedbackModal,
  dismissActiveFeedback,
  dismissToast,
  getFeedbackState,
  registerFeedbackHost,
  subscribeFeedback,
  unregisterFeedbackHost,
  type FeedbackActionSheet,
  type FeedbackDialog,
  type FeedbackToast,
  type FeedbackTone,
} from '../lib/feedback';
import { DialogCard } from './ConfirmDialog';
import { StatusLed, type LedTone } from './StatusLed';

let lastHapticToastId = -1;

function resolveToneColor(palette: AppPalette, tone: FeedbackTone): string {
  switch (tone) {
    case 'success':
      return palette.success;
    case 'warning':
      return palette.warning;
    case 'danger':
      return palette.danger;
    case 'info':
    default:
      return palette.accent;
  }
}

function resolveLedTone(tone: FeedbackTone): Exclude<LedTone, 'idle'> {
  return tone === 'info' ? 'accent' : tone;
}

function triggerToastHaptic(toast: FeedbackToast) {
  if (!toast.haptic || Platform.OS === 'web') return;
  if (lastHapticToastId === toast.id) return;
  lastHapticToastId = toast.id;
  try {
    if (toast.tone === 'danger') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
    } else if (toast.tone === 'warning') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    } else if (toast.tone === 'success') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } else {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    }
  } catch {
    // Ignore on platforms where haptics are unavailable
  }
}

function ToastOverlay({ toast }: { toast: FeedbackToast | null }) {
  const palette = useAppTheme();
  const insets = useSafeAreaInsets();
  const [rendered, setRendered] = useState<FeedbackToast | null>(toast);
  const progress = useRef(new Animated.Value(0)).current;
  const activeIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (toast) {
      const isNew = activeIdRef.current !== toast.id;
      activeIdRef.current = toast.id;
      setRendered(toast);
      triggerToastHaptic(toast);
      if (isNew) {
        progress.stopAnimation();
        progress.setValue(0);
        Animated.timing(progress, {
          toValue: 1,
          duration: 180,
          useNativeDriver: true,
        }).start();
      }
      return;
    }

    if (activeIdRef.current !== null) {
      activeIdRef.current = null;
      progress.stopAnimation();
      Animated.timing(progress, {
        toValue: 0,
        duration: 140,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished && activeIdRef.current === null) {
          setRendered(null);
        }
      });
    }
  }, [progress, toast]);

  if (!rendered) return null;

  const toneColor = resolveToneColor(palette, rendered.tone);
  const isBottom = rendered.position === 'bottom';
  const offset = isBottom ? Math.max(insets.bottom, 16) + 12 : insets.top + 10;
  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [isBottom ? 12 : -12, 0],
  });

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.toastAnchor,
        isBottom ? { bottom: offset } : { top: offset },
      ]}
    >
      <Animated.View
        pointerEvents={toast ? 'auto' : 'none'}
        style={[
          styles.toastMotion,
          {
            opacity: progress,
            transform: [{ translateY }],
          },
        ]}
      >
        <Pressable
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          onPress={() => dismissToast(rendered.id)}
          style={({ pressed }) => [
            styles.toastCard,
            {
              backgroundColor: palette.isDark ? palette.surface : palette.surfaceElevated,
              borderColor: `${toneColor}66`,
              shadowOpacity: palette.isDark ? 0.44 : 0.16,
              opacity: pressed ? 0.88 : 1,
            },
          ]}
        >
          <View style={styles.toastCodeBlock}>
            <StatusLed
              tone={resolveLedTone(rendered.tone)}
              shape="bar"
              size={5}
              style={styles.toastLedBar}
            />
            <Text style={[styles.toastCodeText, { color: toneColor }]}>
              {rendered.code}
            </Text>
          </View>
          <View style={[styles.toastDivider, { backgroundColor: palette.hairline }]} />
          <View style={styles.toastBody}>
            <Text style={[styles.toastTitle, { color: palette.text }]} numberOfLines={2}>
              {rendered.title}
            </Text>
            {!!rendered.detail && (
              <Text
                style={[styles.toastDetail, { color: palette.textMuted }]}
                numberOfLines={4}
                ellipsizeMode="tail"
              >
                {rendered.detail}
              </Text>
            )}
          </View>
          <Ionicons name="close" size={14} color={palette.textMuted} style={styles.toastCloseIcon} />
        </Pressable>
      </Animated.View>
    </View>
  );
}

function DialogOverlay({ dialog }: { dialog: FeedbackDialog }) {
  const { t } = useI18n();
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    progress.stopAnimation();
    progress.setValue(0);
    Animated.timing(progress, {
      toValue: 1,
      duration: 160,
      useNativeDriver: true,
    }).start();
  }, [dialog.id, progress]);

  const scale = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.96, 1],
  });

  return (
    <Animated.View style={[StyleSheet.absoluteFill, styles.dialogBackdrop, { opacity: progress }]}>
      <Pressable
        style={StyleSheet.absoluteFill}
        accessibilityRole="button"
        accessibilityLabel={t('common.close')}
        onPress={() => {
          if (dialog.cancelable) {
            closeFeedbackModal(dialog.id, true);
          }
        }}
      />
      <Animated.View style={[styles.dialogWrap, { transform: [{ scale }] }]}>
        <DialogCard
          title={dialog.title}
          message={dialog.message}
          actions={dialog.actions.map((action) => ({
            label: action.label,
            tone: action.tone,
            onPress: () => {
              if (!closeFeedbackModal(dialog.id, false)) return;
              action.onPress?.();
            },
          }))}
        />
      </Animated.View>
    </Animated.View>
  );
}

function ActionSheetOverlay({ sheet }: { sheet: FeedbackActionSheet }) {
  const palette = useAppTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    progress.stopAnimation();
    progress.setValue(0);
    Animated.timing(progress, {
      toValue: 1,
      duration: 180,
      useNativeDriver: true,
    }).start();
  }, [sheet.id, progress]);

  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [28, 0],
  });

  const cancelLabel = sheet.cancelLabel ?? t('common.close');

  return (
    <Animated.View style={[StyleSheet.absoluteFill, styles.sheetBackdrop, { opacity: progress }]}>
      <Pressable
        style={StyleSheet.absoluteFill}
        accessibilityRole="button"
        accessibilityLabel={cancelLabel}
        onPress={() => closeFeedbackModal(sheet.id, true)}
      />
      <Animated.View
        style={[
          styles.sheetCard,
          {
            backgroundColor: palette.surface,
            borderColor: palette.border,
            maxHeight: Math.max(240, windowHeight - insets.top - 24),
            paddingBottom: Math.max(insets.bottom, 12),
            transform: [{ translateY }],
          },
        ]}
      >
        <View style={styles.sheetGripWrap}>
          <View style={[styles.sheetGrip, { backgroundColor: palette.textMuted }]} />
        </View>
        <View style={[styles.sheetHeader, { borderBottomColor: palette.hairline }]}>
          <Text
            style={[styles.sheetTitle, { color: palette.text }]}
            numberOfLines={1}
            ellipsizeMode="middle"
          >
            {sheet.title}
          </Text>
          {!!sheet.subtitle && (
            <Text
              style={[styles.sheetSubtitle, { color: palette.textMuted }]}
              numberOfLines={2}
              ellipsizeMode="middle"
            >
              {sheet.subtitle}
            </Text>
          )}
        </View>
        <ScrollView style={styles.sheetScroll} bounces={false}>
          {sheet.actions.map((action, index) => {
            const isDanger = action.tone === 'danger';
            const isPrimary = action.tone === 'primary';
            const iconColor = isDanger ? palette.danger : palette.accent;
            const textColor = isDanger
              ? palette.danger
              : isPrimary
                ? palette.accent
                : palette.text;

            return (
              <Pressable
                key={`${index}-${action.label}`}
                accessibilityRole="button"
                onPress={() => {
                  if (!closeFeedbackModal(sheet.id, false)) return;
                  if (Platform.OS !== 'web') {
                    Haptics.impactAsync(
                      isDanger
                        ? Haptics.ImpactFeedbackStyle.Medium
                        : Haptics.ImpactFeedbackStyle.Light
                    ).catch(() => {});
                  }
                  action.onPress?.();
                }}
                style={({ pressed }) => [
                  styles.sheetRow,
                  index > 0 && {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: palette.hairline,
                  },
                  {
                    backgroundColor: pressed ? palette.surfaceElevated : 'transparent',
                  },
                ]}
              >
                {!!action.icon && (
                  <Ionicons
                    name={action.icon as keyof typeof Ionicons.glyphMap}
                    size={19}
                    color={iconColor}
                  />
                )}
                <Text
                  style={[styles.sheetRowLabel, { color: textColor }]}
                  numberOfLines={1}
                  ellipsizeMode="tail"
                >
                  {action.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
        <View style={[styles.sheetFooter, { borderTopColor: palette.hairline }]}>
          <Pressable
            accessibilityRole="button"
            onPress={() => closeFeedbackModal(sheet.id, true)}
            style={({ pressed }) => [
              styles.sheetCancelBtn,
              {
                backgroundColor: palette.surfaceElevated,
                borderColor: palette.border,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <Text style={[styles.sheetCancelLabel, { color: palette.text }]}>
              {cancelLabel}
            </Text>
          </Pressable>
        </View>
      </Animated.View>
    </Animated.View>
  );
}

export interface FeedbackHostProps {
  active?: boolean;
}

export function FeedbackHost({ active = true }: FeedbackHostProps) {
  const hostId = useId();
  const state = useSyncExternalStore(
    subscribeFeedback,
    getFeedbackState,
    getFeedbackState
  );

  useEffect(() => {
    if (!active) return;
    registerFeedbackHost(hostId);
    return () => {
      unregisterFeedbackHost(hostId);
    };
  }, [active, hostId]);

  const topHostId = state.hostStack[state.hostStack.length - 1];
  const isTopHost = active && topHostId === hostId;
  const hasModal = state.modal !== null;

  useEffect(() => {
    if (Platform.OS !== 'android' || !isTopHost || !hasModal) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      return dismissActiveFeedback();
    });
    return () => sub.remove();
  }, [isTopHost, hasModal]);

  if (!isTopHost) return null;

  return (
    <View style={[StyleSheet.absoluteFill, styles.root]} pointerEvents="box-none">
      {state.modal?.kind === 'dialog' && <DialogOverlay dialog={state.modal} />}
      {state.modal?.kind === 'sheet' && <ActionSheetOverlay sheet={state.modal} />}
      <ToastOverlay toast={state.toast} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    zIndex: 9999,
    elevation: 9999,
  },
  toastAnchor: {
    position: 'absolute',
    left: 14,
    right: 14,
    alignItems: 'center',
  },
  toastMotion: {
    width: '100%',
    maxWidth: 460,
  },
  toastCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    shadowColor: '#000000',
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  toastCodeBlock: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  toastLedBar: {
    width: 3,
    height: 12,
  },
  toastCodeText: {
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  toastDivider: {
    width: 1,
    alignSelf: 'stretch',
    minHeight: 16,
  },
  toastBody: {
    flex: 1,
    gap: 2,
  },
  toastTitle: {
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
  },
  toastDetail: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  toastCloseIcon: {
    opacity: 0.75,
    marginLeft: 2,
  },
  dialogBackdrop: {
    backgroundColor: 'rgba(0, 0, 0, 0.62)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 24,
  },
  dialogWrap: {
    width: '100%',
    maxWidth: 360,
    maxHeight: '100%',
  },
  sheetBackdrop: {
    backgroundColor: 'rgba(0, 0, 0, 0.62)',
    justifyContent: 'flex-end',
  },
  sheetCard: {
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  sheetGripWrap: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 4,
  },
  sheetGrip: {
    width: 36,
    height: 4,
    borderRadius: 2,
    opacity: 0.55,
  },
  sheetHeader: {
    paddingHorizontal: 18,
    paddingTop: 4,
    paddingBottom: 12,
    gap: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  sheetSubtitle: {
    fontFamily: MONO_FONT,
    fontSize: 11.5,
    lineHeight: 16,
  },
  sheetScroll: {
    maxHeight: 360,
    flexGrow: 0,
    flexShrink: 1,
  },
  sheetRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  sheetRowLabel: {
    flex: 1,
    fontSize: 15,
    fontWeight: '600',
  },
  sheetFooter: {
    paddingHorizontal: 16,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  sheetCancelBtn: {
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  sheetCancelLabel: {
    fontSize: 14,
    fontWeight: '600',
  },
});
