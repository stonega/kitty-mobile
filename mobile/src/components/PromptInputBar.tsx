import React, { useState } from 'react';
import {
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';

interface PromptInputBarProps {
  onSend: (text: string, submit: boolean) => void;
  disabled?: boolean;
}

export function PromptInputBar({ onSend, disabled = false }: PromptInputBarProps) {
  const [text, setText] = useState('');
  const [autoSubmit, setAutoSubmit] = useState(true);

  const handleSend = () => {
    if (disabled) return;
    if (!text.trim() && !autoSubmit) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    onSend(text, autoSubmit);
    setText('');
  };

  return (
    <View style={styles.container}>
      <TouchableOpacity
        activeOpacity={0.75}
        onPress={() => setAutoSubmit((v) => !v)}
        style={[styles.modeBtn, autoSubmit && styles.modeBtnActive]}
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
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 8,
    backgroundColor: '#161b22',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#30363d',
  },
  modeBtn: {
    height: 38,
    width: 38,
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
