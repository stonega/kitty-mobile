import React, { useEffect, useState } from 'react';
import {
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomSheet, BottomSheetView } from '@expo/ui/community/bottom-sheet';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../lib/appTheme';
import { useI18n } from '../lib/i18n';

interface AppSheetProps {
  visible: boolean;
  onClose: () => void;
  onShow?: () => void;
  title: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
  count?: number;
  action?: React.ReactNode;
  children: React.ReactNode;
}

export function AppSheet({
  visible, onClose, onShow, title, icon, count, action, children,
}: AppSheetProps) {
  const palette = useAppTheme();
  const { t } = useI18n();
  const sheet = React.useRef<BottomSheet>(null);
  const { height, width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [keyboardTop, setKeyboardTop] = useState<number | null>(null);

  useEffect(() => {
    if (visible) onShow?.();
  }, [visible, onShow]);

  useEffect(() => {
    if (!visible) return;
    const show = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillChangeFrame' : 'keyboardDidShow',
      ({ endCoordinates }) => setKeyboardTop(endCoordinates.screenY)
    );
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardTop(null));
    return () => {
      show.remove();
      hide.remove();
      setKeyboardTop(null);
    };
  }, [visible]);

  // Use a window-relative cap, not a percentage of the content-sized native host.
  // On Android the window may already have been resized for the keyboard.
  const bottom = Math.min(height - insets.bottom, keyboardTop ?? height);
  const maxHeight = Math.max(0, bottom - insets.top - 8);

  return (
    <BottomSheet
      ref={sheet}
      index={visible ? 0 : -1}
      enableDynamicSizing
      enablePanDownToClose
      handleComponent={null}
      onClose={visible ? onClose : undefined}
      backgroundStyle={{ backgroundColor: palette.surface }}
    >
      <BottomSheetView style={{ maxHeight, backgroundColor: palette.surface }}>
        <View style={styles.gripArea}>
          <View style={[styles.grip, { backgroundColor: palette.textMuted }]} />
        </View>
        <View style={[styles.header, { borderBottomColor: palette.border }]}>
          {width >= 360 && <Ionicons name={icon} size={20} color={palette.accent} />}
          <Text accessibilityRole="header" style={[styles.title, { color: palette.text }]} numberOfLines={2}>
            {title}
          </Text>
          {!!count && (
            <View style={[styles.badge, { backgroundColor: palette.surfaceElevated }]}>
              <Text style={[styles.count, { color: palette.textMuted }]}>{count}</Text>
            </View>
          )}
          <View style={styles.actions}>
            {action}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
              onPress={() => sheet.current?.close()}
              hitSlop={5}
              style={({ pressed }) => [
                styles.close,
                { backgroundColor: palette.surfaceElevated, opacity: pressed ? 0.6 : 1 },
              ]}
            >
              <Ionicons name="close" size={19} color={palette.text} />
            </Pressable>
          </View>
        </View>
        {children}
      </BottomSheetView>
    </BottomSheet>
  );
}

export function SheetFooter({ children }: React.PropsWithChildren) {
  const palette = useAppTheme();
  return <View style={[styles.footer, { borderTopColor: palette.border }]}>{children}</View>;
}

const styles = StyleSheet.create({
  footer: {
    paddingHorizontal: 18,
    paddingVertical: 12,
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  gripArea: { alignItems: 'center', paddingTop: 10, paddingBottom: 4 },
  grip: { width: 36, height: 4, borderRadius: 2, opacity: 0.55 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingTop: 6,
    paddingBottom: 12,
    gap: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { flexShrink: 1, fontSize: 17, fontWeight: '700' },
  badge: { borderRadius: 12, paddingHorizontal: 8, paddingVertical: 3 },
  count: { fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  actions: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 12 },
  close: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
});
