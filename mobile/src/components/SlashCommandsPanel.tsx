import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import Ionicons from '@expo/vector-icons/Ionicons';
import { MONO_FONT, useAppTheme } from '../lib/appTheme';
import {
  SLASH_AGENT_LABELS,
  SLASH_AGENT_ORDER,
  type SlashAgentId,
} from '../lib/agentDetect';
import { useI18n } from '../lib/i18n';
import {
  filterSlashCommands,
  mergeSlashCommands,
  normalizeSlashCommandInput,
  type SlashCommandCategory,
  type SlashCommandItem,
} from '../lib/slashCommands';
import { loadCustomSlashCommands, saveCustomSlashCommands } from '../lib/promptStore';
import { AppSheet, SheetFooter } from './AppSheet';

type CategoryFilter = 'all' | SlashCommandCategory;

interface SlashCommandsPanelProps {
  visible: boolean;
  currentText: string;
  disabled?: boolean;
  detectedAgent?: SlashAgentId;
  agentOverride?: SlashAgentId | null;
  onSelectAgent?: (agent: SlashAgentId | null) => void;
  onSelect: (item: SlashCommandItem) => void;
  onSend: (item: SlashCommandItem) => void;
  onClose: () => void;
}

export function SlashCommandsPanel({
  visible,
  currentText,
  disabled = false,
  detectedAgent = 'generic',
  agentOverride = null,
  onSelectAgent,
  onSelect,
  onSend,
  onClose,
}: SlashCommandsPanelProps) {
  const palette = useAppTheme();
  const { t } = useI18n();
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [customCommands, setCustomCommands] = useState<SlashCommandItem[]>([]);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [addingCustom, setAddingCustom] = useState(false);
  const [newCmd, setNewCmd] = useState('');
  const [newDesc, setNewDesc] = useState('');

  const refreshCustom = useCallback(async () => {
    const saved = await loadCustomSlashCommands();
    setCustomCommands(saved);
  }, []);

  useEffect(() => {
    if (visible || sheetOpen) {
      void refreshCustom();
    }
  }, [visible, sheetOpen, refreshCustom]);

  const describe = useCallback(
    (item: SlashCommandItem) => {
      if (item.descriptionKey) {
        return t(item.descriptionKey);
      }
      return item.description ?? '';
    },
    [t]
  );

  const isAutoAgent = agentOverride === null;
  const effectiveAgent: SlashAgentId = agentOverride ?? detectedAgent;

  const allCommands = useMemo(
    () => mergeSlashCommands(customCommands, effectiveAgent),
    [customCommands, effectiveAgent]
  );

  const handleChooseAgent = useCallback(
    (next: SlashAgentId | null) => {
      Haptics.selectionAsync().catch(() => {});
      onSelectAgent?.(next);
    },
    [onSelectAgent]
  );

  const inlineQuery = useMemo(() => {
    const trimmed = currentText.trim();
    if (!trimmed.startsWith('/')) return '';
    // Stop filtering once the user starts typing arguments after a space.
    if (trimmed.includes(' ')) return '';
    // Keep the full list visible if the input already matches an exact command.
    if (allCommands.some((item) => item.command.toLowerCase() === trimmed.toLowerCase())) {
      return '';
    }
    return trimmed;
  }, [currentText, allCommands]);

  const activeCategory: CategoryFilter =
    category === 'custom' && customCommands.length === 0 ? 'all' : category;

  useEffect(() => {
    if (category === 'custom' && customCommands.length === 0) {
      setCategory('all');
    }
  }, [category, customCommands.length]);

  const inlineItems = useMemo(
    () => filterSlashCommands(allCommands, { category: activeCategory, query: inlineQuery, describe }),
    [allCommands, activeCategory, inlineQuery, describe]
  );

  const sheetItems = useMemo(
    () => filterSlashCommands(allCommands, { category: activeCategory, query: searchQuery, describe }),
    [allCommands, activeCategory, searchQuery, describe]
  );

  const categories = useMemo<{ id: CategoryFilter; label: string }[]>(() => {
    const base: { id: CategoryFilter; label: string }[] = [
      { id: 'all', label: t('slash.catAll') },
      { id: 'session', label: t('slash.catSession') },
      { id: 'mode', label: t('slash.catMode') },
      { id: 'code', label: t('slash.catCode') },
      { id: 'tools', label: t('slash.catTools') },
    ];
    if (customCommands.length > 0) {
      base.splice(1, 0, { id: 'custom', label: t('slash.catCustom') });
    }
    return base;
  }, [customCommands.length, t]);

  const handleAddCustom = async () => {
    const normalized = normalizeSlashCommandInput(newCmd);
    if (!normalized || normalized === '/') return;
    const deduped = customCommands.filter(
      (item) => item.command.toLowerCase() !== normalized.toLowerCase()
    );
    const next: SlashCommandItem[] = [
      {
        command: normalized,
        category: 'custom',
        description: newDesc.trim(),
        custom: true,
      },
      ...deduped,
    ];
    setCustomCommands(next);
    await saveCustomSlashCommands(next);
    setNewCmd('');
    setNewDesc('');
    setAddingCustom(false);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  };

  const handleDeleteCustom = async (command: string) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    const next = customCommands.filter((item) => item.command !== command);
    setCustomCommands(next);
    if (next.length === 0 && category === 'custom') {
      setCategory('all');
    }
    await saveCustomSlashCommands(next);
  };

  const handleOpenSheet = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setSearchQuery(inlineQuery);
    setAddingCustom(false);
    setSheetOpen(true);
  };

  if (!visible && !sheetOpen) return null;

  return (
    <>
      {visible && !disabled && (
        <View
          style={[
            styles.panel,
            { backgroundColor: palette.bg, borderBottomColor: palette.border },
          ]}
        >
          <View style={[styles.agentRow, { borderBottomColor: palette.hairline }]}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="always"
              contentContainerStyle={styles.agentScrollContent}
            >
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => handleChooseAgent(null)}
                style={[
                  styles.agentPill,
                  { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                  isAutoAgent && {
                    backgroundColor: `${palette.accent}22`,
                    borderColor: palette.accent,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.agentPillText,
                    { color: isAutoAgent ? palette.accent : palette.textMuted },
                  ]}
                >
                  {t('slash.agentAuto', { agent: SLASH_AGENT_LABELS[detectedAgent] })}
                </Text>
              </TouchableOpacity>
              {SLASH_AGENT_ORDER.map((agent) => {
                const active = !isAutoAgent && agentOverride === agent;
                return (
                  <TouchableOpacity
                    key={agent}
                    activeOpacity={0.75}
                    onPress={() => handleChooseAgent(agent)}
                    style={[
                      styles.agentPill,
                      { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                      active && {
                        backgroundColor: `${palette.accent}22`,
                        borderColor: palette.accent,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.agentPillText,
                        { color: active ? palette.accent : palette.textMuted },
                      ]}
                    >
                      {SLASH_AGENT_LABELS[agent]}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>

          <View style={[styles.catRow, { borderBottomColor: palette.hairline }]}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="always"
              contentContainerStyle={styles.catScrollContent}
            >
              {categories.map((cat) => {
                const active = activeCategory === cat.id;
                return (
                  <TouchableOpacity
                    key={cat.id}
                    activeOpacity={0.75}
                    onPress={() => {
                      Haptics.selectionAsync().catch(() => {});
                      setCategory(cat.id);
                    }}
                    style={[
                      styles.catTab,
                      { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                      active && {
                        backgroundColor: `${palette.accent}22`,
                        borderColor: palette.accent,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.catTabText,
                        { color: active ? palette.accent : palette.textMuted },
                      ]}
                    >
                      {cat.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={handleOpenSheet}
              style={[
                styles.expandBtn,
                { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
              ]}
              accessibilityLabel={t('slash.openAll')}
            >
              <Ionicons name="expand-outline" size={13} color={palette.accent} />
              <Text style={[styles.expandBtnText, { color: palette.accent }]}>
                {allCommands.length}
              </Text>
            </TouchableOpacity>
          </View>

          <ScrollView
            style={styles.gridScroll}
            contentContainerStyle={styles.gridContent}
            keyboardShouldPersistTaps="always"
            nestedScrollEnabled
          >
            {inlineItems.length === 0 ? (
              <Text style={[styles.emptyInline, { color: palette.textMuted }]}>
                {t('slash.empty')}
              </Text>
            ) : (
              <View style={styles.grid}>
                {inlineItems.map((item) => {
                  const isSelected = currentText.trim() === item.command;
                  const desc = describe(item);
                  return (
                    <View
                      key={item.command}
                      style={[
                        styles.gridCard,
                        {
                          backgroundColor: palette.surfaceElevated,
                          borderColor: palette.border,
                        },
                        isSelected && {
                          backgroundColor: `${palette.accent}22`,
                          borderColor: palette.accent,
                        },
                      ]}
                    >
                      <TouchableOpacity
                        activeOpacity={0.75}
                        onPress={() => onSend(item)}
                        onLongPress={() => onSelect(item)}
                        style={styles.gridCardMain}
                        accessibilityLabel={`${item.takesArgs ? 'Insert' : 'Send'} ${item.command}`}
                      >
                        <Text
                          style={[
                            styles.cmdName,
                            { color: isSelected ? palette.accent : palette.text },
                          ]}
                          numberOfLines={1}
                        >
                          {item.command}
                        </Text>
                        {desc ? (
                          <Text
                            style={[styles.cmdDesc, { color: palette.textMuted }]}
                            numberOfLines={1}
                          >
                            {desc}
                          </Text>
                        ) : null}
                      </TouchableOpacity>
                      <TouchableOpacity
                        activeOpacity={0.75}
                        hitSlop={4}
                        onPress={() => onSelect(item)}
                        style={[
                          styles.gridInsertBtn,
                          {
                            backgroundColor: palette.bg,
                            borderColor: palette.border,
                          },
                        ]}
                        accessibilityLabel={`Insert ${item.command}`}
                      >
                        <Text style={[styles.gridInsertText, { color: palette.textMuted }]}>
                          Aa
                        </Text>
                      </TouchableOpacity>
                    </View>
                  );
                })}
              </View>
            )}
          </ScrollView>
        </View>
      )}

      <AppSheet
        visible={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title={t('slash.sheetTitle')}
        count={allCommands.length}
        action={
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => setAddingCustom((v) => !v)}
            style={[
              styles.sheetAddBtn,
              {
                backgroundColor: addingCustom ? palette.surfaceElevated : `${palette.accent}20`,
                borderColor: addingCustom ? palette.border : palette.accent,
              },
            ]}
          >
            <Ionicons
              name={addingCustom ? 'close' : 'add'}
              size={14}
              color={addingCustom ? palette.text : palette.accent}
            />
            <Text
              style={[
                styles.sheetAddText,
                { color: addingCustom ? palette.text : palette.accent },
              ]}
            >
              {addingCustom ? t('common.cancel') : t('shortcuts.addShort')}
            </Text>
          </TouchableOpacity>
        }
      >
        {addingCustom ? (
          <>
            <View style={styles.customForm}>
              <TextInput
                autoFocus
                value={newCmd}
                onChangeText={setNewCmd}
                placeholder={t('slash.customCmdPlaceholder')}
                placeholderTextColor={palette.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={40}
                style={[
                  styles.formInput,
                  {
                    backgroundColor: palette.bg,
                    borderColor: palette.border,
                    color: palette.text,
                    fontFamily: MONO_FONT,
                  },
                ]}
              />
              <TextInput
                value={newDesc}
                onChangeText={setNewDesc}
                placeholder={t('slash.customDescPlaceholder')}
                placeholderTextColor={palette.textMuted}
                maxLength={80}
                style={[
                  styles.formInput,
                  {
                    backgroundColor: palette.bg,
                    borderColor: palette.border,
                    color: palette.text,
                  },
                ]}
              />
            </View>
            <SheetFooter>
              <TouchableOpacity
                activeOpacity={0.8}
                disabled={!normalizeSlashCommandInput(newCmd) || normalizeSlashCommandInput(newCmd) === '/'}
                onPress={() => void handleAddCustom()}
                style={[
                  styles.saveBtn,
                  { backgroundColor: palette.accent },
                  (!normalizeSlashCommandInput(newCmd) || normalizeSlashCommandInput(newCmd) === '/') &&
                    styles.saveBtnDisabled,
                ]}
              >
                <Text style={[styles.saveBtnText, { color: palette.accentText }]}>
                  {t('common.save')}
                </Text>
              </TouchableOpacity>
            </SheetFooter>
          </>
        ) : (
          <View style={styles.sheetBody}>
            <View style={styles.sheetControls}>
              <View
                style={[
                  styles.searchBox,
                  { backgroundColor: palette.bg, borderColor: palette.border },
                ]}
              >
                <Ionicons name="search-outline" size={15} color={palette.textMuted} />
                <TextInput
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  placeholder={t('slash.searchPlaceholder')}
                  placeholderTextColor={palette.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[styles.searchInput, { color: palette.text }]}
                />
                {searchQuery.length > 0 && (
                  <TouchableOpacity onPress={() => setSearchQuery('')} hitSlop={6}>
                    <Ionicons name="close-circle" size={16} color={palette.textMuted} />
                  </TouchableOpacity>
                )}
              </View>

              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={styles.sheetCatRow}
              >
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={() => handleChooseAgent(null)}
                  style={[
                    styles.agentPill,
                    { backgroundColor: palette.bg, borderColor: palette.border },
                    isAutoAgent && {
                      backgroundColor: `${palette.accent}22`,
                      borderColor: palette.accent,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.agentPillText,
                      { color: isAutoAgent ? palette.accent : palette.textMuted },
                    ]}
                  >
                    {t('slash.agentAuto', { agent: SLASH_AGENT_LABELS[detectedAgent] })}
                  </Text>
                </TouchableOpacity>
                {SLASH_AGENT_ORDER.map((agent) => {
                  const active = !isAutoAgent && agentOverride === agent;
                  return (
                    <TouchableOpacity
                      key={agent}
                      activeOpacity={0.75}
                      onPress={() => handleChooseAgent(agent)}
                      style={[
                        styles.agentPill,
                        { backgroundColor: palette.bg, borderColor: palette.border },
                        active && {
                          backgroundColor: `${palette.accent}22`,
                          borderColor: palette.accent,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.agentPillText,
                          { color: active ? palette.accent : palette.textMuted },
                        ]}
                      >
                        {SLASH_AGENT_LABELS[agent]}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={styles.sheetCatRow}
              >
                {categories.map((cat) => {
                  const active = activeCategory === cat.id;
                  return (
                    <TouchableOpacity
                      key={cat.id}
                      activeOpacity={0.75}
                      onPress={() => setCategory(cat.id)}
                      style={[
                        styles.catTab,
                        { backgroundColor: palette.bg, borderColor: palette.border },
                        active && {
                          backgroundColor: `${palette.accent}22`,
                          borderColor: palette.accent,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.catTabText,
                          { color: active ? palette.accent : palette.textMuted },
                        ]}
                      >
                        {cat.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>

            <ScrollView
              style={styles.sheetList}
              contentContainerStyle={styles.sheetListContent}
              keyboardShouldPersistTaps="handled"
              nestedScrollEnabled
            >
              {sheetItems.length === 0 ? (
                <Text style={[styles.emptyInline, { color: palette.textMuted }]}>
                  {t('slash.empty')}
                </Text>
              ) : (
                sheetItems.map((item) => {
                  const desc = describe(item);
                  return (
                    <View
                      key={item.command}
                      style={[
                        styles.sheetRow,
                        { backgroundColor: palette.bg, borderColor: palette.border },
                      ]}
                    >
                      <TouchableOpacity
                        activeOpacity={0.75}
                        disabled={disabled}
                        onPress={() => {
                          setSheetOpen(false);
                          onClose();
                          onSend(item);
                        }}
                        style={styles.sheetRowMain}
                      >
                        <Text style={[styles.sheetCmd, { color: palette.accent }]}>
                          {item.command}
                        </Text>
                        {desc ? (
                          <Text style={[styles.sheetDesc, { color: palette.textMuted }]} numberOfLines={1}>
                            {desc}
                          </Text>
                        ) : null}
                      </TouchableOpacity>

                      <View style={styles.sheetRowActions}>
                        <TouchableOpacity
                          activeOpacity={0.75}
                          onPress={() => {
                            setSheetOpen(false);
                            onSelect(item);
                          }}
                          style={[
                            styles.sheetIconBtn,
                            { backgroundColor: palette.surfaceElevated, borderColor: palette.border },
                          ]}
                          accessibilityLabel={`Insert ${item.command}`}
                        >
                          <Text style={[styles.insertText, { color: palette.text }]}>Aa</Text>
                        </TouchableOpacity>
                        {item.custom && (
                          <TouchableOpacity
                            activeOpacity={0.75}
                            onPress={() => void handleDeleteCustom(item.command)}
                            style={[
                              styles.sheetIconBtn,
                              {
                                backgroundColor: palette.surfaceElevated,
                                borderColor: `${palette.danger}55`,
                              },
                            ]}
                            accessibilityLabel={t('common.delete')}
                          >
                            <Ionicons name="trash-outline" size={14} color={palette.danger} />
                          </TouchableOpacity>
                        )}
                      </View>
                    </View>
                  );
                })
              )}
            </ScrollView>
          </View>
        )}
      </AppSheet>
    </>
  );
}

const styles = StyleSheet.create({
  panel: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  agentRow: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  agentScrollContent: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    gap: 5,
  },
  agentPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  agentPillText: {
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
  },
  catRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  catScrollContent: {
    paddingLeft: 10,
    paddingVertical: 6,
    gap: 6,
  },
  catTab: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 4,
    borderWidth: 1,
  },
  catTabText: {
    fontSize: 11,
    fontWeight: '600',
  },
  expandBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 4,
    borderWidth: 1,
  },
  expandBtnText: {
    fontFamily: MONO_FONT,
    fontSize: 11,
    fontWeight: '700',
  },
  gridScroll: {
    maxHeight: 224,
  },
  gridContent: {
    padding: 8,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  gridCard: {
    width: '48.8%',
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: 6,
    borderRadius: 5,
    borderWidth: 1,
    gap: 4,
  },
  gridCardMain: {
    flex: 1,
    minWidth: 0,
    paddingLeft: 9,
    paddingRight: 2,
    paddingVertical: 7,
    gap: 2,
  },
  gridInsertBtn: {
    paddingHorizontal: 5,
    paddingVertical: 3,
    borderRadius: 4,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gridInsertText: {
    fontFamily: MONO_FONT,
    fontSize: 9,
    fontWeight: '700',
  },
  cmdName: {
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: '700',
  },
  cmdDesc: {
    fontSize: 11,
    lineHeight: 14,
  },
  emptyInline: {
    textAlign: 'center',
    paddingVertical: 16,
    fontSize: 12,
  },
  sheetAddBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
  },
  sheetAddText: {
    fontSize: 12,
    fontWeight: '700',
  },
  customForm: {
    paddingHorizontal: 18,
    paddingVertical: 14,
    gap: 10,
  },
  formInput: {
    borderRadius: 6,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  saveBtn: {
    height: 42,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtnDisabled: {
    opacity: 0.45,
  },
  saveBtnText: {
    fontSize: 15,
    fontWeight: '700',
  },
  sheetBody: {
    maxHeight: 500,
  },
  sheetControls: {
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 8,
    gap: 8,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    height: 38,
    borderRadius: 6,
    borderWidth: 1,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    paddingVertical: 0,
  },
  sheetCatRow: {
    gap: 6,
  },
  sheetList: {
    maxHeight: 380,
  },
  sheetListContent: {
    paddingHorizontal: 18,
    paddingBottom: 24,
    gap: 6,
  },
  sheetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 7,
    borderWidth: 1,
    gap: 8,
  },
  sheetRowMain: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  sheetCmd: {
    fontFamily: MONO_FONT,
    fontSize: 13,
    fontWeight: '700',
  },
  sheetDesc: {
    fontSize: 12,
  },
  sheetRowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sheetIconBtn: {
    width: 30,
    height: 30,
    borderRadius: 5,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  insertText: {
    fontFamily: MONO_FONT,
    fontSize: 11,
    fontWeight: '700',
  },
});
