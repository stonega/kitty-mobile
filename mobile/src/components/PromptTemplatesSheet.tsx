import React, { useCallback, useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import {
  addCustomTemplate,
  DEFAULT_PROMPT_TEMPLATES,
  deleteCustomTemplate,
  loadCustomTemplates,
  type PromptTemplate,
} from '../lib/promptStore';

interface PromptTemplatesSheetProps {
  visible: boolean;
  onClose: () => void;
  onSendTemplate: (prompt: string, submit: boolean) => void;
  disabled?: boolean;
}

export function PromptTemplatesSheet({
  visible,
  onClose,
  onSendTemplate,
  disabled = false,
}: PromptTemplatesSheetProps) {
  const [customTemplates, setCustomTemplates] = useState<PromptTemplate[]>([]);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newPrompt, setNewPrompt] = useState('');
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(async () => {
    const items = await loadCustomTemplates();
    setCustomTemplates(items);
  }, []);

  useEffect(() => {
    if (visible) {
      refresh();
    } else {
      setShowAddForm(false);
    }
  }, [visible, refresh]);

  const handleUseTemplate = (prompt: string, submit: boolean) => {
    if (disabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    onSendTemplate(prompt, submit);
    onClose();
  };

  const handleAddTemplate = async () => {
    if (!newPrompt.trim() || saving) return;
    setSaving(true);
    try {
      const updated = await addCustomTemplate(newLabel, newPrompt);
      setCustomTemplates(updated);
      setNewLabel('');
      setNewPrompt('');
      setShowAddForm(false);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteTemplate = async (id: string) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    const updated = await deleteCustomTemplate(id);
    setCustomTemplates(updated);
  };

  const renderTemplateRow = (item: PromptTemplate) => (
    <View key={item.id} style={styles.row}>
      <TouchableOpacity
        activeOpacity={0.7}
        disabled={disabled}
        onPress={() => handleUseTemplate(item.prompt, true)}
        style={[styles.rowMain, disabled && styles.rowDisabled]}
      >
        <View style={styles.rowHeader}>
          <Text style={styles.rowLabel} numberOfLines={1}>
            {item.label}
          </Text>
          {item.builtIn && (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>Built-in</Text>
            </View>
          )}
        </View>
        <Text style={styles.rowPrompt} numberOfLines={2}>
          {item.prompt}
        </Text>
      </TouchableOpacity>

      <View style={styles.rowActions}>
        <TouchableOpacity
          activeOpacity={0.7}
          disabled={disabled}
          onPress={() => handleUseTemplate(item.prompt, false)}
          style={[styles.iconBtn, disabled && styles.rowDisabled]}
          accessibilityLabel="Insert without Enter"
        >
          <Text style={styles.insertText}>Aa</Text>
        </TouchableOpacity>

        {!item.builtIn && (
          <TouchableOpacity
            activeOpacity={0.7}
            onPress={() => handleDeleteTemplate(item.id)}
            style={[styles.iconBtn, styles.deleteBtn]}
            accessibilityLabel="Delete template"
          >
            <Ionicons name="trash-outline" size={15} color="#ff7b72" />
          </TouchableOpacity>
        )}
      </View>
    </View>
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable style={styles.backdrop} onPress={onClose} />

        <View style={styles.sheet}>
          <View style={styles.handle} />

          <View style={styles.sheetHeader}>
            <View style={styles.sheetTitleRow}>
              <Ionicons name="flash-outline" size={18} color="#79c0ff" />
              <Text style={styles.sheetTitle}>Prompt Templates</Text>
            </View>
            <View style={styles.headerActions}>
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => setShowAddForm((v) => !v)}
                style={[styles.addToggleBtn, showAddForm && styles.addToggleBtnActive]}
              >
                <Ionicons
                  name={showAddForm ? 'close' : 'add'}
                  size={15}
                  color={showAddForm ? '#e6edf3' : '#79c0ff'}
                />
                <Text
                  style={[
                    styles.addToggleText,
                    showAddForm && styles.addToggleTextActive,
                  ]}
                >
                  {showAddForm ? 'Cancel' : 'New'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
                <Ionicons name="close" size={20} color="#8b949e" />
              </TouchableOpacity>
            </View>
          </View>

          {showAddForm && (
            <View style={styles.formCard}>
              <TextInput
                value={newLabel}
                onChangeText={setNewLabel}
                placeholder="Label (optional, e.g. Review PR)"
                placeholderTextColor="#6e7681"
                style={styles.input}
                maxLength={60}
              />
              <TextInput
                value={newPrompt}
                onChangeText={setNewPrompt}
                placeholder="Prompt text to send..."
                placeholderTextColor="#6e7681"
                style={[styles.input, styles.promptInput]}
                multiline
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={1000}
              />
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={handleAddTemplate}
                disabled={!newPrompt.trim() || saving}
                style={[
                  styles.saveBtn,
                  (!newPrompt.trim() || saving) && styles.saveBtnDisabled,
                ]}
              >
                <Ionicons name="checkmark" size={16} color="#ffffff" />
                <Text style={styles.saveBtnText}>Save Template</Text>
              </TouchableOpacity>
            </View>
          )}

          <Text style={styles.hint}>
            Tap a template to send immediately, or tap Aa to insert without Enter.
          </Text>

          <ScrollView
            style={styles.list}
            contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled"
          >
            {customTemplates.length > 0 && (
              <>
                <Text style={styles.sectionTitle}>CUSTOM</Text>
                {customTemplates.map(renderTemplateRow)}
              </>
            )}

            <Text style={styles.sectionTitle}>AI CODING DEFAULTS</Text>
            {DEFAULT_PROMPT_TEMPLATES.map(renderTemplateRow)}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(1, 4, 9, 0.72)',
  },
  sheet: {
    backgroundColor: '#161b22',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderColor: '#30363d',
    maxHeight: '80%',
    paddingBottom: Platform.OS === 'ios' ? 28 : 16,
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#30363d',
    alignSelf: 'center',
    marginTop: 8,
    marginBottom: 4,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#30363d',
  },
  sheetTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sheetTitle: {
    color: '#e6edf3',
    fontSize: 16,
    fontWeight: '700',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  addToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#1f6feb22',
    borderWidth: 1,
    borderColor: '#388bfd55',
  },
  addToggleBtnActive: {
    backgroundColor: '#21262d',
    borderColor: '#30363d',
  },
  addToggleText: {
    color: '#79c0ff',
    fontSize: 12,
    fontWeight: '600',
  },
  addToggleTextActive: {
    color: '#e6edf3',
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  formCard: {
    marginHorizontal: 14,
    marginTop: 12,
    padding: 12,
    borderRadius: 12,
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
    gap: 8,
  },
  input: {
    backgroundColor: '#161b22',
    borderWidth: 1,
    borderColor: '#30363d',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    color: '#e6edf3',
    fontSize: 14,
  },
  promptInput: {
    minHeight: 64,
    textAlignVertical: 'top',
  },
  saveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#059669',
    borderRadius: 8,
    paddingVertical: 9,
  },
  saveBtnDisabled: {
    opacity: 0.45,
  },
  saveBtnText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '700',
  },
  hint: {
    color: '#8b949e',
    fontSize: 11,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 4,
  },
  list: {
    flexGrow: 0,
  },
  listContent: {
    paddingHorizontal: 14,
    paddingBottom: 14,
    gap: 8,
  },
  sectionTitle: {
    color: '#8b949e',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
    marginTop: 8,
    marginBottom: 2,
    paddingHorizontal: 2,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0d1117',
    borderWidth: 1,
    borderColor: '#30363d',
    borderRadius: 10,
    padding: 10,
    gap: 8,
  },
  rowMain: {
    flex: 1,
    gap: 3,
  },
  rowDisabled: {
    opacity: 0.45,
  },
  rowHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rowLabel: {
    color: '#e6edf3',
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
  },
  badge: {
    backgroundColor: '#21262d',
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  badgeText: {
    color: '#8b949e',
    fontSize: 10,
    fontWeight: '600',
  },
  rowPrompt: {
    color: '#8b949e',
    fontSize: 12,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  rowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  iconBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: '#21262d',
    borderWidth: 1,
    borderColor: '#30363d',
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteBtn: {
    backgroundColor: '#f8514918',
    borderColor: '#f8514944',
  },
  insertText: {
    color: '#c9d1d9',
    fontSize: 12,
    fontWeight: '700',
  },
});
