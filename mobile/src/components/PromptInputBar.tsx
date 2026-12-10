import React, { useRef, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TextInputKeyPressEvent,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../lib/appTheme';

const SLASH_COMMANDS = [
  '/compact',
  '/status',
  '/diff',
  '/clear',
  '/help',
  '/model',
  '/plan',
] as const;

const RAW_SENTINEL = ' ';

interface PromptInputBarProps {
  onSend: (text: string, submit: boolean) => void;
  onSendRawText?: (text: string) => void;
  onSendRawKey?: (key: string) => void;
  disabled?: boolean;
}

export function PromptInputBar({
  onSend,
  onSendRawText,
  onSendRawKey,
  disabled = false,
}: PromptInputBarProps) {
  const palette = useAppTheme();
  const [text, setText] = useState('');
  const [autoSubmit, setAutoSubmit] = useState(true);
  const [slashOpen, setSlashOpen] = useState(false);
  const [rawMode, setRawMode] = useState(false);
  const [rawState, setRawState] = useState({ value: RAW_SENTINEL, rev: 0 });
  const backspaceFromKeyPressRef = useRef(false);
  const lastKeyPressBackspaceAtRef = useRef(0);

  const resetRawSentinel = () => {
    setRawState((prev) => ({ value: RAW_SENTINEL, rev: prev.rev + 1 }));
  };

  const emitRawText = (delta: string) => {
    if (!delta || disabled) return;
    if (onSendRawText) {
      onSendRawText(delta);
    } else {
      onSend(delta, false);
    }
  };

  const emitRawKey = (key: string) => {
    if (disabled) return;
    if (onSendRawKey) {
      onSendRawKey(key);
    } else if (key === 'enter') {
      onSend('', true);
    }
  };

  const handleToggleRawMode = () => {
    if (disabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setRawMode((prev) => {
      const next = !prev;
      if (next) {
        setSlashOpen(false);
        backspaceFromKeyPressRef.current = false;
        resetRawSentinel();
      }
      return next;
    });
  };

  const handleRawKeyPress = (e: TextInputKeyPressEvent) => {
    if (disabled) return;
    const key = e.nativeEvent.key;
    if (key === 'Backspace') {
      backspaceFromKeyPressRef.current = true;
      lastKeyPressBackspaceAtRef.current = Date.now();
      emitRawKey('backspace');
    }
  };

  const handleRawChangeText = (next: string) => {
    if (disabled) {
      resetRawSentinel();
      return;
    }

    if (next.length < RAW_SENTINEL.length) {
      const recentlyHandled =
        backspaceFromKeyPressRef.current &&
        Date.now() - lastKeyPressBackspaceAtRef.current < 100;
      backspaceFromKeyPressRef.current = false;
      if (!recentlyHandled) {
        emitRawKey('backspace');
      }
      resetRawSentinel();
      return;
    }

    backspaceFromKeyPressRef.current = false;

    let delta = '';
    if (next.length > RAW_SENTINEL.length) {
      if (next.startsWith(RAW_SENTINEL)) {
        delta = next.slice(RAW_SENTINEL.length);
      } else if (next.endsWith(RAW_SENTINEL)) {
        delta = next.slice(0, -RAW_SENTINEL.length);
      } else {
        delta = next;
      }
    } else if (next !== RAW_SENTINEL) {
      delta = next;
    }

    if (delta === '\n' || delta === '\r') {
      emitRawKey('enter');
    } else if (delta.length > 0) {
      emitRawText(delta);
    }

    resetRawSentinel();
  };

  const handleRawSubmit = () => {
    if (disabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    emitRawKey('enter');
    resetRawSentinel();
  };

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
    <View style={[styles.wrapper, { backgroundColor: palette.surface, borderTopColor: palette.border }]}>
      {!rawMode && slashOpen && !disabled && (
        <View style={[styles.slashStrip, { backgroundColor: palette.bg, borderBottomColor: palette.border }]}>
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
                  style={[
                    styles.slashChip,
                    { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                    isSelected && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
                  ]}
                  accessibilityLabel={
                    isSelected ? `Send ${cmd} now` : `Insert ${cmd}`
                  }
                >
                  <Text
                    style={[
                      styles.slashChipText,
                      { color: isSelected ? palette.accent : palette.text },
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

      {rawMode ? (
        <View style={[styles.container, styles.rawContainer, { backgroundColor: palette.surface }]}>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={handleToggleRawMode}
            disabled={disabled}
            style={[
              styles.rawToggleChip,
              { backgroundColor: `${palette.warning}22`, borderColor: palette.warning },
              disabled && styles.btnDisabled,
            ]}
            accessibilityLabel="Switch to chat prompt mode"
          >
            <Text style={[styles.rawToggleText, { color: palette.warning }]}>RAW</Text>
          </TouchableOpacity>

          <View
            style={[
              styles.rawInputBox,
              { backgroundColor: palette.bg, borderColor: `${palette.accent}88` },
              disabled && styles.btnDisabled,
            ]}
          >
            <View
              style={[
                styles.rawBadge,
                { backgroundColor: `${palette.accent}22`, borderColor: `${palette.accent}66` },
              ]}
            >
              <View style={[styles.rawBadgeDot, { backgroundColor: palette.accent }]} />
              <Text style={[styles.rawBadgeText, { color: palette.accent }]}>RAW</Text>
            </View>
            <View style={styles.rawInputInner}>
              <Text
                style={[styles.rawHintText, { color: palette.textMuted }]}
                numberOfLines={1}
                pointerEvents="none"
              >
                Live keys (vim, fzf, TUI)...
              </Text>
              <TextInput
                value={rawState.value}
                onChangeText={handleRawChangeText}
                onKeyPress={handleRawKeyPress}
                onSubmitEditing={handleRawSubmit}
                submitBehavior="submit"
                multiline={false}
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                autoComplete="off"
                returnKeyType="send"
                editable={!disabled}
                style={styles.rawTextInput}
                accessibilityLabel="Raw live keystroke input"
              />
            </View>
          </View>

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={handleRawSubmit}
            disabled={disabled}
            style={[
              styles.rawEnterBtn,
              { backgroundColor: `${palette.warning}33`, borderColor: palette.warning },
              disabled && styles.sendBtnDisabled,
            ]}
            accessibilityLabel="Send Enter key"
          >
            <Text style={[styles.rawEnterBtnText, { color: palette.warning }]}>↵</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={[styles.container, { backgroundColor: palette.surface }]}>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={handleToggleSlash}
            disabled={disabled}
            style={[
              styles.slashBtn,
              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              slashOpen && !disabled && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
              disabled && styles.btnDisabled,
            ]}
            accessibilityLabel={slashOpen ? 'Close slash commands' : 'Open slash commands'}
          >
            <Text
              style={[
                styles.slashBtnText,
                { color: slashOpen && !disabled ? palette.accent : palette.textMuted },
              ]}
            >
              /
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={handleToggleRawMode}
            disabled={disabled}
            style={[
              styles.rawToggleChip,
              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              disabled && styles.btnDisabled,
            ]}
            accessibilityLabel="Switch to raw live keystroke mode"
          >
            <Text style={[styles.rawToggleText, { color: palette.textMuted }]}>RAW</Text>
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => setAutoSubmit((v) => !v)}
            style={[
              styles.modeBtn,
              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              autoSubmit && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
            ]}
            accessibilityLabel={autoSubmit ? 'Auto-submit enabled' : 'Insert text only'}
          >
            <Text style={[styles.modeText, { color: autoSubmit ? palette.accent : palette.textMuted }]}>
              {autoSubmit ? '↵' : 'Aa'}
            </Text>
          </TouchableOpacity>

          <TextInput
            value={text}
            onChangeText={setText}
            placeholder="输入 Prompt 或命令..."
            placeholderTextColor={palette.textMuted}
            multiline
            maxLength={8000}
            style={[
              styles.input,
              {
                backgroundColor: palette.bg,
                borderColor: palette.border,
                color: palette.text,
              },
            ]}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!disabled}
          />

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={handleSend}
            disabled={disabled}
            style={[
              styles.sendBtn,
              { backgroundColor: palette.accent },
              disabled && styles.sendBtnDisabled,
            ]}
          >
            <Ionicons name="arrow-up" size={20} color={palette.accentText} />
          </TouchableOpacity>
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
  rawContainer: {
    alignItems: 'center',
  },
  rawToggleChip: {
    height: 38,
    paddingHorizontal: 7,
    borderRadius: 10,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rawToggleChipActive: {
    backgroundColor: '#d2992222',
    borderColor: '#d29922',
  },
  rawToggleText: {
    color: '#8b949e',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  rawToggleTextActive: {
    color: '#f2cc60',
  },
  rawInputBox: {
    flex: 1,
    height: 38,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 8,
    paddingRight: 10,
    borderRadius: 12,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#39c5cf88',
  },
  rawBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: '#39c5cf22',
    borderWidth: 1,
    borderColor: '#39c5cf66',
  },
  rawBadgeDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: '#39c5cf',
  },
  rawBadgeText: {
    color: '#56d4dd',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  rawInputInner: {
    flex: 1,
    height: '100%',
    justifyContent: 'center',
  },
  rawHintText: {
    position: 'absolute',
    left: 0,
    right: 0,
    color: '#6e7681',
    fontSize: 13,
  },
  rawTextInput: {
    flex: 1,
    height: '100%',
    paddingVertical: 0,
    paddingHorizontal: 0,
    color: 'transparent',
    fontSize: 15,
  },
  rawEnterBtn: {
    height: 38,
    width: 38,
    borderRadius: 19,
    backgroundColor: '#d2992233',
    borderWidth: 1,
    borderColor: '#d29922',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rawEnterBtnText: {
    color: '#f2cc60',
    fontSize: 18,
    fontWeight: '700',
  },
});
