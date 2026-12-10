import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../lib/appTheme';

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
  { label: '↑', keySpec: 'up' },
  { label: '↓', keySpec: 'down' },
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
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    if (item.keySpec) {
      onSendKey(item.keySpec);
    } else if (item.text) {
      onSendText(item.text, false);
    }
  };

  const handleToggleMore = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setExpanded((v) => !v);
  };

  const renderChip = (item: ShortcutItem) => (
    <TouchableOpacity
      key={item.label}
      activeOpacity={0.7}
      onPress={() => handlePress(item)}
      style={[
        styles.chip,
        { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
        item.accent === 'primary' && {
          backgroundColor: `${palette.accent}22`,
          borderColor: palette.accent,
        },
        item.accent === 'danger' && {
          backgroundColor: `${palette.danger}22`,
          borderColor: palette.danger,
        },
      ]}
    >
      <Text
        style={[
          styles.chipText,
          { color: palette.text },
          item.accent === 'primary' && { color: palette.accent },
          item.accent === 'danger' && { color: palette.danger },
        ]}
      >
        {item.label}
      </Text>
    </TouchableOpacity>
  );

  return (
    <View style={[styles.wrapper, { backgroundColor: palette.surface, borderTopColor: palette.border }]}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        contentContainerStyle={styles.content}
      >
        {SHORTCUTS.map(renderChip)}
        <TouchableOpacity
          activeOpacity={0.7}
          onPress={handleToggleMore}
          style={[
            styles.chip,
            styles.moreChip,
            { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
            expanded && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
          ]}
          accessibilityLabel={expanded ? 'Hide extra shortcuts' : 'Show more shortcuts'}
        >
          <Text style={[styles.chipText, { color: expanded ? palette.accent : palette.text }]}>
            More
          </Text>
          <Ionicons
            name={expanded ? 'chevron-up' : 'chevron-down'}
            size={13}
            color={expanded ? palette.accent : palette.textMuted}
          />
        </TouchableOpacity>
      </ScrollView>

      {expanded && (
        <View style={[styles.extraRow, { backgroundColor: palette.bg, borderTopColor: palette.border }]}>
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
    backgroundColor: '#161b22',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#30363d',
  },
  content: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 6,
  },
  extraRow: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#30363d',
    backgroundColor: '#12171e',
  },
  extraContent: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 6,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  moreChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
  },
  moreChipActive: {
    backgroundColor: '#1f6feb22',
    borderColor: '#388bfd',
  },
  chipPrimary: {
    backgroundColor: '#1f6feb22',
    borderColor: '#388bfd',
  },
  chipDanger: {
    backgroundColor: '#f8514922',
    borderColor: '#f85149',
  },
  chipText: {
    color: '#e6edf3',
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  moreChipTextActive: {
    color: '#79c0ff',
  },
  chipTextPrimary: {
    color: '#79c0ff',
  },
  chipTextDanger: {
    color: '#ff7b72',
  },
});
