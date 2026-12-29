import React, { useMemo, useState } from 'react';
import { Keyboard, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import Ionicons from '@expo/vector-icons/Ionicons';
import { MONO_FONT, useAppTheme } from '../lib/appTheme';
import { useI18n } from '../lib/i18n';
import { DEFAULT_SHORTCUTS, type ShortcutItem } from '../lib/shortcuts';
import { TactileKey } from './TactileKey';

interface ShortcutBarProps {
  shortcuts?: ShortcutItem[];
  onSendKey: (key: string) => void;
  onSendText: (text: string, submit: boolean) => void;
  onManageShortcuts?: () => void;
}

type NumpadButton =
  | { kind: 'digit'; label: string; value: string }
  | { kind: 'key'; label: string; keySpec: string; icon?: React.ComponentProps<typeof Ionicons>['name']; tone?: 'default' | 'primary' | 'danger' };

const NUMPAD_ROWS: NumpadButton[][] = [
  [
    { kind: 'digit', label: '1', value: '1' },
    { kind: 'digit', label: '2', value: '2' },
    { kind: 'digit', label: '3', value: '3' },
    { kind: 'key', label: 'Bksp', keySpec: 'backspace', icon: 'backspace-outline' },
  ],
  [
    { kind: 'digit', label: '4', value: '4' },
    { kind: 'digit', label: '5', value: '5' },
    { kind: 'digit', label: '6', value: '6' },
    { kind: 'key', label: '↵', keySpec: 'enter', tone: 'primary' },
  ],
  [
    { kind: 'digit', label: '7', value: '7' },
    { kind: 'digit', label: '8', value: '8' },
    { kind: 'digit', label: '9', value: '9' },
    { kind: 'key', label: 'Esc', keySpec: 'escape', tone: 'danger' },
  ],
  [
    { kind: 'digit', label: '-', value: '-' },
    { kind: 'digit', label: '0', value: '0' },
    { kind: 'digit', label: '.', value: '.' },
    { kind: 'key', label: '␣', keySpec: 'space' },
  ],
];

export function ShortcutBar({
  shortcuts = DEFAULT_SHORTCUTS,
  onSendKey,
  onSendText,
  onManageShortcuts,
}: ShortcutBarProps) {
  const palette = useAppTheme();
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [numpadOpen, setNumpadOpen] = useState(false);
  const [numpadAutoEnter, setNumpadAutoEnter] = useState(false);

  const primaryShortcuts = useMemo(
    () => shortcuts.filter((item) => item.enabled !== false && item.group === 'primary'),
    [shortcuts]
  );
  const extraShortcuts = useMemo(
    () => shortcuts.filter((item) => item.enabled !== false && item.group === 'extra'),
    [shortcuts]
  );

  const handlePress = (item: ShortcutItem) => {
    if (item.type === 'numpad') {
      setNumpadOpen((prev) => {
        const next = !prev;
        if (next) Keyboard.dismiss();
        return next;
      });
      return;
    }
    if (item.type === 'key' && item.keySpec) {
      onSendKey(item.keySpec);
    } else if (item.type === 'text' && item.text) {
      onSendText(item.text, Boolean(item.submit));
    }
  };

  const handleNumpadButton = (btn: NumpadButton) => {
    if (btn.kind === 'digit') {
      onSendText(btn.value, numpadAutoEnter);
    } else {
      onSendKey(btn.keySpec);
    }
  };

  const handleToggleMore = () => {
    setExpanded((v) => !v);
  };

  const renderChip = (item: ShortcutItem) => {
    const isNumpad = item.type === 'numpad';
    const isActive = isNumpad && numpadOpen;
    const tone = isActive
      ? 'active'
      : item.accent === 'primary'
        ? 'primary'
        : item.accent === 'danger'
          ? 'danger'
          : 'default';
    return (
      <TactileKey
        key={item.id}
        label={item.label}
        compact
        tone={tone}
        ledTone={
          isActive
            ? 'accent'
            : item.accent === 'danger'
              ? 'danger'
              : item.accent === 'primary'
                ? 'accent'
                : undefined
        }
        onPress={() => handlePress(item)}
        accessibilityLabel={isNumpad ? t('shortcuts.numpadToggle') : item.label}
      >
        {isNumpad ? (
          <Ionicons
            name="keypad-outline"
            size={12}
            color={isActive || item.accent === 'primary' ? palette.accent : palette.textMuted}
          />
        ) : null}
      </TactileKey>
    );
  };

  return (
    <View
      style={[
        styles.wrapper,
        {
          backgroundColor: palette.surface,
          borderTopColor: palette.border,
        },
      ]}
    >
      <View style={[styles.topBezel, { backgroundColor: palette.bezelLight }]} />

      {numpadOpen && (
        <View
          style={[
            styles.numpadContainer,
            {
              backgroundColor: palette.recessed,
              borderBottomColor: palette.border,
            },
          ]}
        >
          <View style={styles.numpadHeader}>
            <View style={styles.numpadTitleRow}>
              <Ionicons name="keypad-outline" size={13} color={palette.accent} />
              <Text style={[styles.numpadTitle, { color: palette.textMuted }]}>
                {t('shortcuts.numpadTitle')}
              </Text>
            </View>
            <View style={styles.numpadHeaderActions}>
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  setNumpadAutoEnter((v) => !v);
                }}
                style={[
                  styles.numpadModeChip,
                  {
                    backgroundColor: numpadAutoEnter ? `${palette.accent}22` : palette.surfaceElevated,
                    borderColor: numpadAutoEnter ? palette.accent : palette.border,
                  },
                ]}
                accessibilityLabel={t('shortcuts.numpadAutoEnter')}
              >
                <Text
                  style={[
                    styles.numpadModeText,
                    { color: numpadAutoEnter ? palette.accent : palette.textMuted },
                  ]}
                >
                  {t('shortcuts.numpadAutoEnter')}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  setNumpadOpen(false);
                }}
                hitSlop={6}
                style={[
                  styles.numpadCloseBtn,
                  { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                ]}
                accessibilityLabel={t('common.close')}
              >
                <Ionicons name="close" size={14} color={palette.textMuted} />
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.numpadGrid}>
            {NUMPAD_ROWS.map((row, rowIdx) => (
              <View key={rowIdx} style={styles.numpadRow}>
                {row.map((btn) => (
                  <TactileKey
                    key={btn.kind === 'digit' ? `d-${btn.value}` : `k-${btn.keySpec}`}
                    label={btn.kind === 'key' && btn.icon ? undefined : btn.label}
                    tone={btn.kind === 'key' ? btn.tone : 'default'}
                    onPress={() => handleNumpadButton(btn)}
                    style={styles.numpadKey}
                    textStyle={btn.kind === 'digit' ? styles.numpadDigitText : styles.numpadActionText}
                    accessibilityLabel={btn.label}
                  >
                    {btn.kind === 'key' && btn.icon ? (
                      <Ionicons name={btn.icon} size={17} color={palette.text} />
                    ) : null}
                  </TactileKey>
                ))}
              </View>
            ))}
          </View>
        </View>
      )}

      <View style={styles.shortcutRow}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          contentContainerStyle={styles.content}
        >
          {primaryShortcuts.map(renderChip)}
        </ScrollView>
        <TactileKey
          label="FN"
          compact
          style={styles.fnKey}
          tone={expanded ? 'active' : 'default'}
          onPress={handleToggleMore}
          accessibilityLabel={expanded ? 'Hide extra shortcuts' : 'Show more shortcuts'}
        >
          <Ionicons
            name={expanded ? 'chevron-up' : 'chevron-down'}
            size={12}
            color={expanded ? palette.accent : palette.textMuted}
          />
        </TactileKey>
      </View>

      {expanded && (
        <View
          style={[
            styles.extraRow,
            {
              backgroundColor: palette.recessed,
              borderTopColor: palette.hairline,
            },
          ]}
        >
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="always"
            contentContainerStyle={styles.extraContent}
          >
            {extraShortcuts.map(renderChip)}
            {onManageShortcuts && (
              <TactileKey
                label={t('shortcuts.manageShort')}
                compact
                tone="default"
                onPress={onManageShortcuts}
                accessibilityLabel={t('shortcuts.manageTitle')}
              >
                <Ionicons name="options-outline" size={12} color={palette.textMuted} />
              </TactileKey>
            )}
          </ScrollView>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    borderTopWidth: 1,
  },
  topBezel: {
    height: 1,
    width: '100%',
  },
  numpadContainer: {
    paddingHorizontal: 10,
    paddingTop: 7,
    paddingBottom: 9,
    gap: 7,
    borderBottomWidth: 1,
  },
  numpadHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  numpadTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  numpadTitle: {
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.9,
  },
  numpadHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  numpadModeChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
    borderWidth: 1,
  },
  numpadModeText: {
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
  },
  numpadCloseBtn: {
    width: 24,
    height: 24,
    borderRadius: 4,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  numpadGrid: {
    gap: 6,
  },
  numpadRow: {
    flexDirection: 'row',
    gap: 6,
  },
  numpadKey: {
    flex: 1,
    minHeight: 38,
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  numpadDigitText: {
    fontSize: 16,
    fontWeight: '700',
  },
  numpadActionText: {
    fontSize: 13,
    fontWeight: '700',
  },
  shortcutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: 10,
    gap: 6,
  },
  fnKey: {
    paddingHorizontal: 7,
  },
  content: {
    paddingLeft: 10,
    paddingVertical: 7,
    gap: 6,
  },
  extraRow: {
    borderTopWidth: 1,
  },
  extraContent: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 6,
  },
});
