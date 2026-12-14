import React, { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../lib/appTheme';
import { TactileKey } from './TactileKey';

interface ShortcutItem {
  label: string;
  keySpec?: string;
  text?: string;
  accent?: 'danger' | 'primary';
}

const SHORTCUTS: ShortcutItem[] = [
  { label: 'Enter', keySpec: 'enter', accent: 'primary' },
  { label: 'Esc', keySpec: 'escape' },
  { label: 'Tab', keySpec: 'tab' },
  { label: 'Ctrl+U', keySpec: 'ctrl+u' },
  { label: '↑', keySpec: 'up' },
  { label: '↓', keySpec: 'down' },
  { label: 'Alt+↑', keySpec: 'alt+up' },
  { label: 'Alt+↓', keySpec: 'alt+down' },
  { label: '←', keySpec: 'left' },
  { label: '→', keySpec: 'right' },
  { label: 'Ctrl+C', keySpec: 'ctrl+c', accent: 'danger' },
  { label: 'Ctrl+D', keySpec: 'ctrl+d' },
  { label: 'y', text: 'y' },
  { label: 'n', text: 'n' },
  { label: 'Space', keySpec: 'space' },
];

const EXTRA_SHORTCUTS: ShortcutItem[] = [
  { label: 'Shift+Tab', keySpec: 'shift+tab' },
  { label: 'Ctrl+L', keySpec: 'ctrl+l' },
  { label: 'Ctrl+A', keySpec: 'ctrl+a' },
  { label: 'Ctrl+E', keySpec: 'ctrl+e' },
  { label: 'Ctrl+R', keySpec: 'ctrl+r' },
  { label: 'Ctrl+Z', keySpec: 'ctrl+z' },
  { label: 'PgUp', keySpec: 'page_up' },
  { label: 'PgDn', keySpec: 'page_down' },
  { label: 'Home', keySpec: 'home' },
  { label: 'End', keySpec: 'end' },
];

interface ShortcutBarProps {
  onSendKey: (key: string) => void;
  onSendText: (text: string, submit: boolean) => void;
}

export function ShortcutBar({ onSendKey, onSendText }: ShortcutBarProps) {
  const palette = useAppTheme();
  const [expanded, setExpanded] = useState(false);

  const handlePress = (item: ShortcutItem) => {
    if (item.keySpec) {
      onSendKey(item.keySpec);
    } else if (item.text) {
      onSendText(item.text, false);
    }
  };

  const handleToggleMore = () => {
    setExpanded((v) => !v);
  };

  const renderChip = (item: ShortcutItem) => (
    <TactileKey
      key={item.label}
      label={item.label}
      compact
      tone={
        item.accent === 'primary'
          ? 'primary'
          : item.accent === 'danger'
            ? 'danger'
            : 'default'
      }
      ledTone={item.accent === 'danger' ? 'danger' : item.accent === 'primary' ? 'accent' : undefined}
      onPress={() => handlePress(item)}
    />
  );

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
      <View style={styles.shortcutRow}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          contentContainerStyle={styles.content}
        >
          {SHORTCUTS.map(renderChip)}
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
            {EXTRA_SHORTCUTS.map(renderChip)}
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
