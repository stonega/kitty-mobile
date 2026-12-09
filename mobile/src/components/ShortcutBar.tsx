import React from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as Haptics from 'expo-haptics';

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

interface ShortcutBarProps {
  onSendKey: (key: string) => void;
  onSendText: (text: string, submit: boolean) => void;
}

export function ShortcutBar({ onSendKey, onSendText }: ShortcutBarProps) {
  const handlePress = (item: ShortcutItem) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    if (item.keySpec) {
      onSendKey(item.keySpec);
    } else if (item.text) {
      onSendText(item.text, false);
    }
  };

  return (
    <View style={styles.wrapper}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        contentContainerStyle={styles.content}
      >
        {SHORTCUTS.map((item) => (
          <TouchableOpacity
            key={item.label}
            activeOpacity={0.7}
            onPress={() => handlePress(item)}
            style={[
              styles.chip,
              item.accent === 'primary' && styles.chipPrimary,
              item.accent === 'danger' && styles.chipDanger,
            ]}
          >
            <Text
              style={[
                styles.chipText,
                item.accent === 'primary' && styles.chipTextPrimary,
                item.accent === 'danger' && styles.chipTextDanger,
              ]}
            >
              {item.label}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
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
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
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
  chipTextPrimary: {
    color: '#79c0ff',
  },
  chipTextDanger: {
    color: '#ff7b72',
  },
});
