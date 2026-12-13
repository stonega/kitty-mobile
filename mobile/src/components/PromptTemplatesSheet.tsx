import React, { useCallback, useState } from 'react';
import {
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { AppSheet, SheetFooter } from './AppSheet';
import { useAppTheme, type AppPalette } from '../lib/appTheme';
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
  const palette = useAppTheme();
  const styles = React.useMemo(() => createStyles(palette), [palette]);
  const [customTemplates, setCustomTemplates] = useState<PromptTemplate[]>([]);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newPrompt, setNewPrompt] = useState('');
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(async () => {
    setShowAddForm(false);
    const items = await loadCustomTemplates();
    setCustomTemplates(items);
  }, []);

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
            <Ionicons name="trash-outline" size={15} color={palette.danger} />
          </TouchableOpacity>
        )}
      </View>
    </View>
  );

  return (
    <AppSheet
      visible={visible}
      onShow={refresh}
      onClose={onClose}
      icon="flash-outline"
      title="Prompt Templates"
      action={(
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={() => setShowAddForm((v) => !v)}
          style={[styles.addToggleBtn, showAddForm && styles.addToggleBtnActive]}
        >
          <Ionicons
            name={showAddForm ? 'close' : 'add'}
            size={15}
            color={showAddForm ? palette.text : palette.accent}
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
      )}
    >
      <ScrollView
        key={showAddForm ? 'editor' : 'templates'}
        style={styles.list}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        keyboardDismissMode="on-drag"
      >
        {showAddForm ? (
          <View style={styles.formCard}>
            <TextInput
              autoFocus
              value={newLabel}
              onChangeText={setNewLabel}
              placeholder="Label (optional, e.g. Review PR)"
              placeholderTextColor={palette.textMuted}
              style={styles.input}
              maxLength={60}
            />
            <TextInput
              value={newPrompt}
              onChangeText={setNewPrompt}
              placeholder="Prompt text to send..."
              placeholderTextColor={palette.textMuted}
              style={[styles.input, styles.promptInput]}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={1000}
            />
          </View>
        ) : (
          <>
            <Text style={styles.hint}>
              Tap a template to send immediately, or tap Aa to insert without Enter.
            </Text>

            {customTemplates.length > 0 && (
              <>
                <Text style={styles.sectionTitle}>CUSTOM</Text>
                {customTemplates.map(renderTemplateRow)}
              </>
            )}

            <Text style={styles.sectionTitle}>AI CODING DEFAULTS</Text>
            {DEFAULT_PROMPT_TEMPLATES.map(renderTemplateRow)}
          </>
        )}
      </ScrollView>
      {showAddForm && (
        <SheetFooter>
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={handleAddTemplate}
            disabled={!newPrompt.trim() || saving}
            style={[
              styles.saveBtn,
              (!newPrompt.trim() || saving) && styles.saveBtnDisabled,
            ]}
          >
            <Ionicons name="checkmark" size={16} color={palette.accentText} />
            <Text style={styles.saveBtnText}>Save Template</Text>
          </TouchableOpacity>
        </SheetFooter>
      )}
    </AppSheet>
  );
}

const createStyles = (palette: AppPalette) => StyleSheet.create({
  addToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: `${palette.accent}22`,
    borderWidth: 1,
    borderColor: `${palette.accent}55`,
  },
  addToggleBtnActive: {
    backgroundColor: palette.surfaceElevated,
    borderColor: palette.border,
  },
  addToggleText: {
    color: palette.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  addToggleTextActive: {
    color: palette.text,
  },
  formCard: {
    marginTop: 12,
    padding: 12,
    borderRadius: 12,
    backgroundColor: palette.bg,
    borderWidth: 1,
    borderColor: palette.border,
    gap: 8,
  },
  input: {
    backgroundColor: palette.surface,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    color: palette.text,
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
    backgroundColor: palette.accent,
    borderRadius: 8,
    paddingVertical: 13,
  },
  saveBtnDisabled: {
    opacity: 0.45,
  },
  saveBtnText: {
    color: palette.accentText,
    fontSize: 13,
    fontWeight: '700',
  },
  hint: {
    color: palette.textMuted,
    fontSize: 11,
    paddingHorizontal: 2,
    paddingTop: 10,
    paddingBottom: 4,
  },
  list: {
    flexGrow: 0,
    flexShrink: 1,
  },
  listContent: {
    paddingHorizontal: 14,
    paddingBottom: 14,
    gap: 8,
  },
  sectionTitle: {
    color: palette.textMuted,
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
    backgroundColor: palette.bg,
    borderWidth: 1,
    borderColor: palette.border,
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
    color: palette.text,
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
  },
  badge: {
    backgroundColor: palette.surfaceElevated,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  badgeText: {
    color: palette.textMuted,
    fontSize: 10,
    fontWeight: '600',
  },
  rowPrompt: {
    color: palette.textMuted,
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
    backgroundColor: palette.surfaceElevated,
    borderWidth: 1,
    borderColor: palette.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteBtn: {
    backgroundColor: `${palette.danger}18`,
    borderColor: `${palette.danger}44`,
  },
  insertText: {
    color: palette.text,
    fontSize: 12,
    fontWeight: '700',
  },
});
