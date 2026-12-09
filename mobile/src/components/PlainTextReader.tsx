import React, { useMemo } from 'react';
import {
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';

interface PlainTextReaderProps {
  ansi: string;
  fontSize?: number;
  onClose?: () => void;
}

/**
 * Strips ANSI escape sequences (CSI, OSC, DCS/SOS/PM/APC, 2-byte ESC, and stray control chars)
 * so terminal output renders cleanly as selectable plain text.
 */
export function stripAnsi(input: string): string {
  if (!input) return '';
  return input
    // OSC sequences: ESC ] ... (BEL | ST)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    // DCS, SOS, PM, APC sequences: ESC [PX^_] ... (ST | BEL)
    .replace(/\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07)/g, '')
    // CSI sequences: ESC [ <params> <intermediates> <final>
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    // 8-bit CSI sequences
    .replace(/\x9b[0-?]*[ -/]*[@-~]/g, '')
    // Character set designation & 3-byte ESC sequences
    .replace(/\x1b[()*+\-./][0-9A-Za-z]/g, '')
    // Remaining 2-byte ESC sequences
    .replace(/\x1b[@-Z\\-_]/g, '')
    // Normalize line endings
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Strip remaining C0 control characters except \n and \t
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    // Trim trailing whitespace-only lines
    .replace(/\n+$/, '');
}

export function PlainTextReader({
  ansi,
  fontSize = 12,
  onClose,
}: PlainTextReaderProps) {
  const plainText = useMemo(() => stripAnsi(ansi), [ansi]);
  const lineCount = useMemo(
    () => (plainText ? plainText.split('\n').length : 0),
    [plainText]
  );

  const handleShare = async () => {
    if (!plainText) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    try {
      await Share.share({ message: plainText });
    } catch {
      // ignore share dismissal or error
    }
  };

  const readerFontSize = Math.max(11, Math.min(18, fontSize + 1));

  return (
    <View style={styles.container}>
      <View style={styles.toolbar}>
        <View style={styles.toolbarLeft}>
          <Ionicons name="document-text-outline" size={15} color="#79c0ff" />
          <Text style={styles.toolbarTitle}>Plain-Text Reader</Text>
          <Text style={styles.toolbarMeta}>{lineCount} lines</Text>
        </View>

        <View style={styles.toolbarActions}>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={handleShare}
            disabled={!plainText}
            style={[styles.shareBtn, !plainText && styles.shareBtnDisabled]}
          >
            <Ionicons name="share-outline" size={14} color="#e6edf3" />
            <Text style={styles.shareBtnText}>Share / Copy</Text>
          </TouchableOpacity>

          {onClose && (
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={onClose}
              style={styles.closeBtn}
            >
              <Ionicons name="close" size={16} color="#8b949e" />
            </TouchableOpacity>
          )}
        </View>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator
      >
        <Text
          selectable
          style={[
            styles.text,
            { fontSize: readerFontSize, lineHeight: Math.round(readerFontSize * 1.45) },
          ]}
        >
          {plainText || '(No terminal output yet)'}
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0d1117',
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 7,
    backgroundColor: '#161b22',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#30363d',
    gap: 8,
  },
  toolbarLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
  },
  toolbarTitle: {
    color: '#e6edf3',
    fontSize: 12,
    fontWeight: '700',
  },
  toolbarMeta: {
    color: '#8b949e',
    fontSize: 11,
  },
  toolbarActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  shareBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
    backgroundColor: '#1f6feb',
  },
  shareBtnDisabled: {
    opacity: 0.45,
  },
  shareBtnText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '600',
  },
  closeBtn: {
    width: 28,
    height: 28,
    borderRadius: 7,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 12,
    paddingBottom: 24,
  },
  text: {
    color: '#e6edf3',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
});
