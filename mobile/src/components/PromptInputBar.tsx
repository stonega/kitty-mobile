import React, { useCallback, useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore } from 'react';
import {
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TextInputKeyPressEvent,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import Ionicons from '@expo/vector-icons/Ionicons';
import { ButtonLoader } from './ButtonLoader';
import { formatByteSize } from '../lib/api';
import type { SlashAgentId } from '../lib/agentDetect';
import { MONO_FONT, useAppTheme } from '../lib/appTheme';
import type { SlashCommandItem } from '../lib/slashCommands';
import { pickAttachmentFile } from '../lib/fileUpload';
import { useI18n } from '../lib/i18n';
import {
  isPendingFile,
  promptDrafts,
  type DeliverPrompt,
  type PendingFile,
  type PromptDraft,
} from '../lib/promptDrafts';
import type { Context as PreviewContext } from '../lib/preview/client';
import { CommandAutocompleteBar } from './CommandAutocompleteBar';
import { RackAlertBanner } from './RackAlertBanner';
import { SlashCommandsPanel } from './SlashCommandsPanel';
import { VoiceInputIcon } from './VoiceInputIcon';
import { dictation } from '../lib/speechModels';
import { MAX_PROMPT } from '../lib/dictation';

let cachedDictationScreen: typeof import('./DictationScreen').DictationScreen | null = null;
function getDictationScreen() {
  if (!cachedDictationScreen) {
    cachedDictationScreen = (
      require('./DictationScreen') as typeof import('./DictationScreen')
    ).DictationScreen;
  }
  return cachedDictationScreen;
}

let cachedCaptureImages: typeof import('../lib/captureImages') | null = null;
function getCaptureImages() {
  if (!cachedCaptureImages) {
    cachedCaptureImages = require('../lib/captureImages') as typeof import('../lib/captureImages');
  }
  return cachedCaptureImages;
}

const RAW_SENTINEL = ' ';

function computeImageFingerprint(data: string): string {
  const len = data.length;
  const head = data.slice(0, 32);
  const tail = len > 32 ? data.slice(-32) : data;
  return `${len}:${head}:${tail}`;
}

function parseClipboardImageData(raw: string): {
  previewUri: string;
  dataBase64: string;
  mimeType: string;
} | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('data:')) {
    const marker = ';base64,';
    const idx = trimmed.indexOf(marker);
    if (idx > 5) {
      const mimeType = trimmed.slice(5, idx) || 'image/png';
      const dataBase64 = trimmed.slice(idx + marker.length);
      if (!dataBase64) return null;
      return { previewUri: trimmed, mimeType, dataBase64 };
    }
  }
  return {
    previewUri: `data:image/png;base64,${trimmed}`,
    mimeType: 'image/png',
    dataBase64: trimmed,
  };
}

function fileIconName(file: PendingFile): React.ComponentProps<typeof Ionicons>['name'] {
  const mime = file.mimeType.toLowerCase();
  const ext = file.name.includes('.') ? file.name.slice(file.name.lastIndexOf('.')).toLowerCase() : '';
  if (mime.startsWith('image/')) return 'image-outline';
  if (mime.startsWith('video/')) return 'film-outline';
  if (mime.startsWith('audio/')) return 'musical-notes-outline';
  if (
    mime.includes('zip') ||
    mime.includes('tar') ||
    mime.includes('gzip') ||
    mime.includes('compressed') ||
    ['.zip', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar'].includes(ext)
  ) {
    return 'archive-outline';
  }
  if (
    mime.includes('json') ||
    mime.includes('javascript') ||
    mime.includes('typescript') ||
    mime.includes('xml') ||
    mime.includes('yaml') ||
    ['.ts', '.tsx', '.js', '.jsx', '.json', '.py', '.go', '.rs', '.java', '.kt', '.swift', '.c', '.cpp', '.h', '.sh', '.yaml', '.yml', '.toml', '.sql', '.html', '.css'].includes(ext)
  ) {
    return 'code-slash-outline';
  }
  if (
    mime.startsWith('text/') ||
    mime === 'application/pdf' ||
    ['.pdf', '.txt', '.md', '.csv', '.log', '.doc', '.docx'].includes(ext)
  ) {
    return 'document-text-outline';
  }
  return 'document-outline';
}

export interface PromptInputBarHandle {
  focus(): void;
}

interface PromptInputBarProps {
  ref?: React.Ref<PromptInputBarHandle>;
  sessionKey: string;
  voiceFirst: boolean;
  cwd?: string;
  detectedAgent?: SlashAgentId;
  getPreviewContext?: () => PreviewContext;
  onSend: DeliverPrompt;
  onSendRawText: (text: string) => void;
  onSendRawKey: (key: string) => void;
  disabled?: boolean;
}

export function PromptInputBar({
  ref,
  onSend,
  onSendRawText,
  onSendRawKey,
  sessionKey,
  voiceFirst,
  cwd,
  detectedAgent = 'generic',
  getPreviewContext,
  disabled = false,
}: PromptInputBarProps) {
  const palette = useAppTheme();
  const { t } = useI18n();
  const { width, fontScale } = useWindowDimensions();
  const draft = useSyncExternalStore(promptDrafts.subscribe, () => promptDrafts.get(sessionKey));
  const floatingImage = useSyncExternalStore(promptDrafts.subscribe, promptDrafts.getFloatingImage);
  const { text, autoSubmit } = draft;
  const pendingAttachment = draft.file ?? draft.image ?? floatingImage;
  const sending = Boolean(draft.sending);
  const setText = (value: string) => promptDrafts.update(sessionKey, { text: value });
  const [slashOpen, setSlashOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const [rawMode, setRawMode] = useState(false);
  const [dictating, setDictating] = useState<PromptDraft | null>(null);
  const [typing, setTyping] = useState(false);
  const [inputFocused, setInputFocused] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [agentOverride, setAgentOverride] = useState<SlashAgentId | null>(null);
  const effectiveAgent: SlashAgentId = agentOverride ?? detectedAgent;

  useEffect(() => {
    setAgentOverride(null);
  }, [sessionKey]);
  // Restored drafts, slash commands and unconfirmed sends stay visible for review.
  const showVoiceButton = !!dictation && voiceFirst && !typing && !text;
  const [rawState, setRawState] = useState({ value: RAW_SENTINEL, rev: 0 });
  const backspaceFromKeyPressRef = useRef(false);
  const lastKeyPressBackspaceAtRef = useRef(0);
  const checkingClipboardRef = useRef(false);
  const mounted = useRef(false);
  const inputRef = useRef<React.ComponentRef<typeof TextInput>>(null);

  useImperativeHandle(ref, () => ({
    focus() {
      if (disabled || dictating) return;
      if (!rawMode && showVoiceButton) {
        setTyping(true); // Mount the text editor with autoFocus.
        return;
      }
      const input = inputRef.current;
      // Android Back can leave a focused editor with no visible keyboard.
      if (Platform.OS === 'android' && input?.isFocused() && !Keyboard.isVisible()) {
        input.blur();
      }
      input?.focus();
    },
  }), [disabled, dictating, rawMode, showVoiceButton]);

  useEffect(() => {
    if (!voiceFirst || !typing) return;
    // Android's Back button can hide the IME without blurring the editor.
    const sub = Keyboard.addListener('keyboardDidHide', () => setTyping(false));
    return () => sub.remove();
  }, [voiceFirst, typing]);

  const startDictation = () => {
    Keyboard.dismiss();
    setTyping(false);
    setSlashOpen(false);
    setAttachOpen(false);
    setDictating(draft);
  };

  const checkClipboardImage = useCallback(async (automatic = true) => {
    if (Platform.OS === 'web' || checkingClipboardRef.current) return;
    if (automatic && promptDrafts.getAttachment(sessionKey)) return;
    checkingClipboardRef.current = true;
    try {
      const hasImage = await Clipboard.hasImageAsync();
      if (!hasImage) return;
      const img = await Clipboard.getImageAsync({ format: 'png' });
      if (!img?.data) return;
      const parsed = parseClipboardImageData(img.data);
      if (!parsed) return;
      const fingerprint = computeImageFingerprint(parsed.dataBase64);
      if (!mounted.current) return;
      if (!automatic) setPickError(null);
      promptDrafts.attach(sessionKey, {
        previewUri: parsed.previewUri,
        dataBase64: parsed.dataBase64,
        mimeType: parsed.mimeType,
        fingerprint,
        source: 'clipboard',
      }, automatic);
    } catch {
      // Ignore clipboard permission or platform errors
    } finally {
      checkingClipboardRef.current = false;
    }
  }, [sessionKey]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (Platform.OS === 'web' || rawMode || dictating) return;
    let cancelled = false;
    let stopWatching: (() => void) | null = null;
    const timer = setTimeout(() => {
      if (cancelled) return;
      stopWatching = getCaptureImages().watchPromptImages(sessionKey, checkClipboardImage);
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      stopWatching?.();
    };
  }, [sessionKey, checkClipboardImage, rawMode, dictating]);

  const handleDismissPendingAttachment = () => {
    if (sending) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setPickError(null);
    promptDrafts.dismissAttachment(sessionKey);
  };

  const handlePickImage = async () => {
    if (sending) return;
    setAttachOpen(false);
    setPickError(null);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        base64: true,
        quality: 0.85,
      });
      if (!mounted.current || result.canceled || !result.assets?.length) return;
      const asset = result.assets[0];
      if (!asset?.base64) return;
      const mimeType = asset.mimeType || 'image/jpeg';
      const previewUri = asset.uri || `data:${mimeType};base64,${asset.base64}`;
      const fingerprint = computeImageFingerprint(asset.base64);
      promptDrafts.attach(sessionKey, {
        previewUri,
        dataBase64: asset.base64,
        mimeType,
        fingerprint,
        source: 'gallery',
      });
    } catch {
      // Ignore picker errors or cancellation
    }
  };

  const handlePickFile = async () => {
    if (sending) return;
    setAttachOpen(false);
    setPickError(null);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    try {
      const outcome = await pickAttachmentFile();
      if (!mounted.current || outcome.status === 'canceled') return;
      if (outcome.status === 'too_large') {
        setPickError(t('terminal.fileTooLarge'));
        return;
      }
      promptDrafts.attach(sessionKey, outcome.file);
    } catch {
      // Ignore picker errors or cancellation
    }
  };

  const handleToggleAttach = () => {
    if (sending) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setSlashOpen(false);
    setAttachOpen((v) => !v);
  };

  const resetRawSentinel = () => {
    setRawState((prev) => ({ value: RAW_SENTINEL, rev: prev.rev + 1 }));
  };

  const emitRawText = (delta: string) => {
    if (!delta || disabled) return;
    onSendRawText(delta);
  };

  const emitRawKey = (key: string) => {
    if (!disabled) onSendRawKey(key);
  };

  const handleToggleRawMode = () => {
    if (!rawMode && (disabled || sending)) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setRawMode((prev) => {
      const next = !prev;
      if (next) {
        setSlashOpen(false);
        setAttachOpen(false);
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

  const handleSend = (command?: string) => {
    if (disabled || sending || dictating) return;
    if (!command && !pendingAttachment && !text.trim() && !autoSubmit) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    setSlashOpen(false);
    setAttachOpen(false);
    setPickError(null);
    void promptDrafts.send(sessionKey, draft, onSend, command).finally(() => {
      if (mounted.current) setHistoryVersion((v) => v + 1);
    });
  };

  const handleToggleSlash = () => {
    if (disabled || sending) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setAttachOpen(false);
    setSlashOpen((v) => !v);
  };

  const handleSelectSlashCommand = (item: SlashCommandItem) => {
    if (disabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setText(item.takesArgs ? `${item.command} ` : item.command);
    setSlashOpen(false);
    if (voiceFirst) setTyping(true);
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (Platform.OS === 'android' && input?.isFocused() && !Keyboard.isVisible()) {
        input.blur();
      }
      input?.focus();
    });
  };

  const handleRunSlashCommand = (item: SlashCommandItem) => {
    if (disabled) return;
    if (item.takesArgs) {
      handleSelectSlashCommand(item);
      return;
    }
    handleSend(item.command);
  };

  const failureBannerMessage = draft.failed
    ? draft.failedReason === 'too_large'
      ? t('terminal.fileTooLarge')
      : draft.failedReason === 'unsupported'
        ? t('terminal.fileUploadUnsupported')
        : t('terminal.sendUnconfirmed')
    : pickError;

  return (
    <View style={styles.outerContainer}>
      {dictating && (() => {
        const DictationScreen = getDictationScreen();
        return (
          <DictationScreen sessionKey={sessionKey} onClose={() => setDictating(null)}
            completion={disabled || draft !== dictating ? 'draft' : { draft, send: onSend }} />
        );
      })()}
      {failureBannerMessage && (
        <RackAlertBanner
          variant="bar"
          tone="danger"
          code={draft.failed ? 'SEND' : 'FILE'}
          message={failureBannerMessage}
          onDismiss={() => {
            setPickError(null);
            if (draft.failed) {
              promptDrafts.update(sessionKey, { failed: false, failedReason: undefined });
            }
          }}
        />
      )}
      {pendingAttachment && !rawMode && (
        <View style={styles.floatingPreviewRow} pointerEvents="box-none">
          {isPendingFile(pendingAttachment) ? (
            <View
              style={[
                styles.filePreviewCard,
                { backgroundColor: palette.surface, borderColor: palette.border },
              ]}
            >
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => handleSend()}
                disabled={disabled || sending}
                style={styles.filePreviewTouch}
                accessibilityLabel={t('terminal.sendPendingFile', { name: pendingAttachment.name })}
              >
                <View style={styles.filePreviewBody}>
                  {pendingAttachment.mimeType.toLowerCase().startsWith('image/') &&
                  pendingAttachment.uri.startsWith('file://') ? (
                    <Image
                      source={{ uri: pendingAttachment.uri }}
                      style={styles.filePreviewThumb}
                      contentFit="cover"
                    />
                  ) : (
                    <View
                      style={[
                        styles.filePreviewIconBox,
                        { backgroundColor: `${palette.accent}1a`, borderColor: `${palette.accent}44` },
                      ]}
                    >
                      <Ionicons
                        name={fileIconName(pendingAttachment)}
                        size={18}
                        color={palette.accent}
                      />
                    </View>
                  )}
                  <View style={styles.filePreviewMeta}>
                    <Text
                      style={[styles.filePreviewName, { color: palette.text }]}
                      numberOfLines={2}
                      ellipsizeMode="middle"
                    >
                      {pendingAttachment.name}
                    </Text>
                    <Text style={[styles.filePreviewSize, { color: palette.textMuted }]} numberOfLines={1}>
                      {formatByteSize(pendingAttachment.size)}
                    </Text>
                  </View>
                </View>
                <View style={[styles.previewSendBadge, { backgroundColor: palette.success }]}>
                  <Ionicons name="paper-plane" size={10} color="#ffffff" />
                  <Text style={styles.previewSendBadgeText}>{t('common.send')}</Text>
                </View>
                {sending && (
                  <View style={styles.previewSendingOverlay}>
                    <ButtonLoader color="#ffffff" />
                  </View>
                )}
              </TouchableOpacity>
              {!sending && (
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={handleDismissPendingAttachment}
                  hitSlop={6}
                  style={[
                    styles.previewDismissBtn,
                    { backgroundColor: `${palette.surface}dd`, borderColor: palette.border },
                  ]}
                  accessibilityLabel={t('terminal.dismissAttachment')}
                >
                  <Ionicons name="close" size={12} color={palette.text} />
                </TouchableOpacity>
              )}
            </View>
          ) : (
            <View
              style={[
                styles.previewCard,
                { backgroundColor: palette.surface, borderColor: palette.border },
              ]}
            >
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => handleSend()}
                disabled={disabled || sending}
                style={styles.previewImageTouch}
                accessibilityLabel="Send pending image"
              >
                <Image
                  source={{ uri: pendingAttachment.previewUri }}
                  style={[styles.previewImage, pendingAttachment.source === 'capture' && styles.capturePreview]}
                  contentFit={pendingAttachment.source === 'capture' ? 'contain' : 'cover'}
                />
                <View style={[styles.previewSendBadge, { backgroundColor: palette.success }]}>
                  <Ionicons name="paper-plane" size={10} color="#ffffff" />
                  <Text style={styles.previewSendBadgeText}>{t('common.send')}</Text>
                </View>
                {sending && (
                  <View style={styles.previewSendingOverlay}>
                    <ButtonLoader color="#ffffff" />
                  </View>
                )}
              </TouchableOpacity>
              {!sending && (
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={handleDismissPendingAttachment}
                  hitSlop={6}
                  style={[
                    styles.previewDismissBtn,
                    { backgroundColor: `${palette.surface}dd`, borderColor: palette.border },
                  ]}
                  accessibilityLabel={t('terminal.dismissAttachment')}
                >
                  <Ionicons name="close" size={12} color={palette.text} />
                </TouchableOpacity>
              )}
            </View>
          )}
        </View>
      )}
      <View style={[styles.wrapper, { backgroundColor: palette.surface, borderTopColor: palette.border }]}>
      {!rawMode && attachOpen && !sending && (
        <View style={[styles.slashStrip, { backgroundColor: palette.bg, borderBottomColor: palette.border }]}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="always"
            contentContainerStyle={styles.slashStripContent}
          >
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => void handlePickImage()}
              style={[
                styles.attachChip,
                { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              ]}
              accessibilityLabel={t('terminal.pickImage')}
            >
              <Ionicons name="image-outline" size={14} color={palette.accent} />
              <Text style={[styles.attachChipText, { color: palette.text }]}>
                {t('terminal.attachPhoto')}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => void handlePickFile()}
              style={[
                styles.attachChip,
                { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              ]}
              accessibilityLabel={t('terminal.pickFile')}
            >
              <Ionicons name="document-outline" size={14} color={palette.accent} />
              <Text style={[styles.attachChipText, { color: palette.text }]}>
                {t('terminal.attachFile')}
              </Text>
            </TouchableOpacity>

            {Platform.OS !== 'web' && (
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => {
                  setAttachOpen(false);
                  void checkClipboardImage(false);
                }}
                style={[
                  styles.attachChip,
                  { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                ]}
                accessibilityLabel={t('terminal.pasteImage')}
              >
                <Ionicons name="clipboard-outline" size={14} color={palette.textMuted} />
                <Text style={[styles.attachChipText, { color: palette.text }]}>
                  {t('terminal.pasteImage')}
                </Text>
              </TouchableOpacity>
            )}
          </ScrollView>
        </View>
      )}
      {!rawMode && (
        <CommandAutocompleteBar
          visible={
            inputFocused &&
            !disabled &&
            !slashOpen &&
            !attachOpen &&
            !sending &&
            !dictating &&
            !showVoiceButton &&
            text.length > 0
          }
          text={text}
          cwd={cwd}
          agentId={effectiveAgent}
          getPreviewContext={getPreviewContext}
          historyVersion={historyVersion}
          onApply={setText}
        />
      )}
      {!rawMode && (
        <SlashCommandsPanel
          visible={slashOpen}
          currentText={text}
          disabled={disabled}
          detectedAgent={detectedAgent}
          agentOverride={agentOverride}
          onSelectAgent={setAgentOverride}
          onSelect={handleSelectSlashCommand}
          onSend={handleRunSlashCommand}
          onClose={() => setSlashOpen(false)}
        />
      )}

      {rawMode ? (
        <View style={[styles.container, styles.rawContainer, { backgroundColor: palette.surface }]}>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={handleToggleRawMode}
            style={[
              styles.rawToggleChip,
              { backgroundColor: `${palette.warning}22`, borderColor: palette.warning },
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
                ref={inputRef}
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
                rejectResponderTermination={false}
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
        <View style={[styles.container, width < 400 && { gap: 3, paddingHorizontal: 5 }, { backgroundColor: palette.surface }]}>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={handleToggleSlash}
            disabled={disabled || sending}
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
            disabled={disabled || sending}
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
            onPress={() => promptDrafts.update(sessionKey, { autoSubmit: !autoSubmit })}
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

          {showVoiceButton ? (
            <TouchableOpacity
              accessibilityRole="button" accessibilityLabel={t('voice.title')}
              activeOpacity={0.75} disabled={sending} onPress={startDictation}
              style={[styles.voiceButton, { backgroundColor: palette.accent }, sending && styles.btnDisabled]}
            >
              <VoiceInputIcon size={20} color={palette.accentText} />
              <Text
                style={[styles.voiceButtonLabel, { color: palette.accentText }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
              >
                {t('voice.title')}
              </Text>
            </TouchableOpacity>
          ) : (
            <TextInput
              ref={inputRef}
              value={text}
              onChangeText={setText}
              autoFocus={typing}
              onFocus={() => {
                setInputFocused(true);
                if (voiceFirst) setTyping(true);
                void checkClipboardImage();
              }}
              onBlur={() => {
                setInputFocused(false);
                setTyping(false);
              }}
              accessibilityLabel={t('terminal.promptPlaceholder')}
              placeholder={disabled
                ? t('terminal.offlineDraft')
                : t(width < 440 * fontScale ? 'terminal.promptShort' : 'terminal.promptPlaceholder')}
              placeholderTextColor={palette.textMuted}
              multiline
              maxLength={MAX_PROMPT}
              rejectResponderTermination={false}
              style={[
                styles.input,
                {
                  backgroundColor: palette.recessed,
                  borderColor: palette.border,
                  borderTopColor: palette.bezelDark,
                  borderBottomColor: palette.bezelLight,
                  color: palette.text,
                },
              ]}
              autoCapitalize="none"
              autoCorrect={false}
            />
          )}

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={handleToggleAttach}
            onLongPress={() => {
              setAttachOpen(false);
              void checkClipboardImage(false);
            }}
            disabled={sending}
            style={[
              styles.imagePickerBtn,
              { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              (attachOpen || pendingAttachment) && {
                backgroundColor: `${palette.accent}22`,
                borderColor: palette.accent,
              },
              sending && styles.btnDisabled,
            ]}
            accessibilityLabel={t('terminal.attach')}
            accessibilityHint={t('terminal.pasteImageHint')}
          >
            <Ionicons
              name="attach-outline"
              size={19}
              color={attachOpen || pendingAttachment ? palette.accent : palette.textMuted}
            />
          </TouchableOpacity>

          {dictation && (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={t(showVoiceButton ? 'voice.keyboard' : 'voice.title')}
              disabled={sending}
              onPress={showVoiceButton ? () => setTyping(true) : startDictation}
              style={[
                styles.imagePickerBtn,
                { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                sending && styles.btnDisabled,
              ]}
            >
              {showVoiceButton
                ? <Ionicons name="keypad-outline" size={21} color={palette.text} />
                : <VoiceInputIcon size={21} color={palette.accent} />}
            </TouchableOpacity>
          )}

          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => handleSend()}
            accessibilityLabel={t('common.send')}
            disabled={disabled || sending}
            style={[
              styles.sendBtn,
              { backgroundColor: palette.accent },
              (disabled || sending) && styles.sendBtnDisabled,
            ]}
          >
            {sending
              ? <ButtonLoader color={palette.accentText} />
              : <Ionicons name="arrow-up" size={20} color={palette.accentText} />}
          </TouchableOpacity>
        </View>
      )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  outerContainer: {
    position: 'relative',
    overflow: 'visible',
    zIndex: 20,
    backgroundColor: 'transparent',
  },
  floatingPreviewRow: {
    position: 'absolute',
    right: 12,
    bottom: '100%',
    marginBottom: 10,
    zIndex: 30,
    elevation: 10,
    backgroundColor: 'transparent',
  },
  previewCard: {
    width: 74,
    height: 74,
    borderRadius: 12,
    borderWidth: 1.5,
    overflow: 'hidden',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.35,
    shadowRadius: 6,
    elevation: 6,
  },
  filePreviewCard: {
    minWidth: 148,
    maxWidth: 220,
    borderRadius: 12,
    borderWidth: 1.5,
    overflow: 'hidden',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.35,
    shadowRadius: 6,
    elevation: 6,
  },
  filePreviewTouch: {
    width: '100%',
  },
  filePreviewBody: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 8,
    paddingRight: 26,
    paddingTop: 8,
    paddingBottom: 24,
  },
  filePreviewThumb: {
    width: 34,
    height: 34,
    borderRadius: 6,
  },
  filePreviewIconBox: {
    width: 34,
    height: 34,
    borderRadius: 7,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filePreviewMeta: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  filePreviewName: {
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 15,
  },
  filePreviewSize: {
    fontFamily: MONO_FONT,
    fontSize: 10,
  },
  attachChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 4,
    borderWidth: 1,
  },
  attachChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  previewImageTouch: {
    width: '100%',
    height: '100%',
  },
  previewImage: {
    width: '100%',
    height: '100%',
  },
  capturePreview: {
    // Keep the complete screenshot visible above the send badge.
    flex: 1,
    marginBottom: 18,
  },
  previewDismissBtn: {
    position: 'absolute',
    top: 3,
    right: 3,
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewSendBadge: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    paddingVertical: 3,
  },
  previewSendBadgeText: {
    color: '#ffffff',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  previewSendingOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  imagePickerBtn: {
    height: 38,
    width: 34,
    borderRadius: 4,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
    alignItems: 'center',
    justifyContent: 'center',
  },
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
    borderRadius: 4,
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
    fontFamily: MONO_FONT,
    fontSize: 11,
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
    borderRadius: 4,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  slashBtnText: {
    color: '#8b949e',
    fontFamily: MONO_FONT,
    fontSize: 15,
    fontWeight: '700',
  },
  btnDisabled: {
    opacity: 0.45,
  },
  modeBtn: {
    height: 38,
    width: 36,
    borderRadius: 4,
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
    fontFamily: MONO_FONT,
    fontSize: 14,
    fontWeight: '700',
  },
  modeTextActive: {
    color: '#79c0ff',
  },
  voiceButton: {
    flex: 1,
    height: 38,
    flexDirection: 'row',
    gap: 4,
    paddingHorizontal: 4,
    borderRadius: 5,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: 2,
    borderBottomColor: '#0003',
  },
  voiceButtonLabel: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '600',
  },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: 38,
    maxHeight: 120,
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderRadius: 4,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
    color: '#e6edf3',
    fontSize: 14,
    lineHeight: 20,
  },
  sendBtn: {
    height: 38,
    width: 38,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    backgroundColor: '#059669',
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
    borderRadius: 4,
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
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.6,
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
    borderRadius: 4,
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
    borderRadius: 3,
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
    fontFamily: MONO_FONT,
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.8,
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
    borderRadius: 5,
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
