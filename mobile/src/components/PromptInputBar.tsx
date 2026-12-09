import React, { useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';

const SLASH_COMMANDS = [
  '/compact',
  '/status',
  '/diff',
  '/clear',
  '/help',
  '/model',
  '/plan',
] as const;

interface PromptInputBarProps {
  onSend: (text: string, submit: boolean) => void;
  disabled?: boolean;
}

export function PromptInputBar({ onSend, disabled = false }: PromptInputBarProps) {
  const [text, setText] = useState('');
  const [autoSubmit, setAutoSubmit] = useState(true);
  const [slashOpen, setSlashOpen] = useState(false);

  const handleSend = () => {
    if (disabled) return;
    if (!text.trim() && !autoSubmit) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    onSend(text, autoSubmit);
    setText('');
    setSlashOpen(false);
  };

  const handleToggleSlash = () => {
    if (disabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setSlashOpen((v) => !v);
  };

  const handleSelectSlashCommand = (cmd: string) => {
    if (disabled) return;
    if (text.trim() === cmd) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      onSend(cmd, true);
      setText('');
      setSlashOpen(false);
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setText(cmd);
    setSlashOpen(false);
  };

  const handleLongPressSlashCommand = (cmd: string) => {
    if (disabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    onSend(cmd, true);
    setText('');
    setSlashOpen(false);
  };

  return (
    <View style={styles.wrapper}>
      {slashOpen && !disabled && (
        <View style={styles.slashStrip}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="always"
            contentContainerStyle={styles.slashStripContent}
          >
            {SLASH_COMMANDS.map((cmd) => {
              const isSelected = text.trim() === cmd;
              return (
                <TouchableOpacity
                  key={cmd}
                  activeOpacity={0.75}
                  onPress={() => handleSelectSlashCommand(cmd)}
                  onLongPress={() => handleLongPressSlashCommand(cmd)}
                  style={[styles.slashChip, isSelected && styles.slashChipSelected]}
                  accessibilityLabel={
                    isSelected ? `Send ${cmd} now` : `Insert ${cmd}`
                  }
                >
                  <Text
                    style={[
                      styles.slashChipText,
                      isSelected && styles.slashChipTextSelected,
                    ]}
                  >
                    {cmd}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>
      )}

      <View style={styles.container}>
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={handleToggleSlash}
          disabled={disabled}
          style={[
            styles.slashBtn,
            slashOpen && !disabled && styles.modeBtnActive,
            disabled && styles.btnDisabled,
          ]}
          accessibilityLabel={slashOpen ? 'Close slash commands' : 'Open slash commands'}
        >
          <Text
            style={[
              styles.slashBtnText,
              slashOpen && !disabled && styles.modeTextActive,
            ]}
          >
            /
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.75}
          onPress={() => setAutoSubmit((v) => !v)}
          style={[styles.modeBtn, autoSubmit && styles.modeBtnActive]}
          accessibilityLabel={autoSubmit ? 'Auto-submit enabled' : 'Insert text only'}
        >
          <Text style={[styles.modeText, autoSubmit && styles.modeTextActive]}>
            {autoSubmit ? '↵' : 'Aa'}
          </Text>
        </TouchableOpacity>

        <TextInput
          value={text}
          onChangeText={setText}
          placeholder="输入 Prompt 或命令..."
          placeholderTextColor="#6e7681"
          multiline
          maxLength={8000}
          style={styles.input}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!disabled}
        />

        <TouchableOpacity
          activeOpacity={0.75}
          onPress={handleSend}
          disabled={disabled}
          style={[styles.sendBtn, disabled && styles.sendBtnDisabled]}
        >
          <Ionicons name="arrow-up" size={20} color="#ffffff" />
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    backgroundColor: '#161b22',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#30363d',
  },
  slashStrip: {
    backgroundColor: '#12171e',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#30363d',
  },
  slashStripContent: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 6,
  },
  slashChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
  },
  slashChipSelected: {
    backgroundColor: '#1f6feb22',
    borderColor: '#388bfd',
  },
  slashChipText: {
    color: '#c9d1d9',
    fontSize: 12,
    fontWeight: '600',
  },
  slashChipTextSelected: {
    color: '#79c0ff',
  },
  container: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 6,
    backgroundColor: '#161b22',
  },
  slashBtn: {
    height: 38,
    width: 34,
    borderRadius: 10,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  slashBtnText: {
    color: '#8b949e',
    fontSize: 16,
    fontWeight: '700',
  },
  btnDisabled: {
    opacity: 0.45,
  },
  modeBtn: {
    height: 38,
    width: 36,
    borderRadius: 10,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeBtnActive: {
    backgroundColor: '#1f6feb22',
    borderColor: '#388bfd',
  },
  modeText: {
    color: '#8b949e',
    fontSize: 15,
    fontWeight: '700',
  },
  modeTextActive: {
    color: '#79c0ff',
  },
  input: {
    flex: 1,
    minHeight: 38,
    maxHeight: 120,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
    color: '#e6edf3',
    fontSize: 15,
    lineHeight: 20,
  },
  sendBtn: {
    height: 38,
    width: 38,
    borderRadius: 19,
    backgroundColor: '#238636',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendBtnDisabled: {
    opacity: 0.45,
  },
});
