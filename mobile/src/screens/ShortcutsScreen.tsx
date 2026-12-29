import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  BackHandler,
  PanResponder,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import Ionicons from '@expo/vector-icons/Ionicons';
import { MONO_FONT, useAppTheme } from '../lib/appTheme';
import { useI18n } from '../lib/i18n';
import {
  COMMON_KEYS,
  composeKeySpec,
  createCustomShortcut,
  formatKeySpecLabel,
  KEY_MODIFIERS,
  moveShortcutToGroup,
  reorderWithinGroup,
  splitKeySpec,
  type KeyModifier,
  type ShortcutAccent,
  type ShortcutActionType,
  type ShortcutGroup,
  type ShortcutItem,
} from '../lib/shortcuts';
import { AppSheet, SheetFooter } from '../components/AppSheet';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { dismissActiveFeedback } from '../lib/feedback';

const ITEM_HEIGHT = 60;
const ITEM_GAP = 8;
const ITEM_PITCH = ITEM_HEIGHT + ITEM_GAP;

interface ShortcutsScreenProps {
  shortcuts: ShortcutItem[];
  onChangeShortcuts: (next: ShortcutItem[]) => void;
  onResetShortcuts: () => void;
  onBack: () => void;
}

interface DraggableRowProps {
  item: ShortcutItem;
  index: number;
  total: number;
  draggingIndex: number | null;
  hoverIndex: number | null;
  dragY: Animated.Value;
  onDragStart: (index: number) => void;
  onDragMove: (index: number, dy: number) => void;
  onDragEnd: () => void;
  onToggleEnabled: (id: string) => void;
  onSwapGroup: (id: string) => void;
  onEdit: (item: ShortcutItem) => void;
  onDelete: (id: string) => void;
}

function DraggableShortcutRow({
  item,
  index,
  draggingIndex,
  hoverIndex,
  dragY,
  onDragStart,
  onDragMove,
  onDragEnd,
  onToggleEnabled,
  onSwapGroup,
  onEdit,
  onDelete,
}: DraggableRowProps) {
  const palette = useAppTheme();
  const { t } = useI18n();
  const isDragging = draggingIndex === index;

  const latestRef = useRef({ index, onDragStart, onDragMove, onDragEnd });
  latestRef.current = { index, onDragStart, onDragMove, onDragEnd };

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          latestRef.current.onDragStart(latestRef.current.index);
        },
        onPanResponderMove: (_, gesture) => {
          latestRef.current.onDragMove(latestRef.current.index, gesture.dy);
        },
        onPanResponderRelease: () => {
          latestRef.current.onDragEnd();
        },
        onPanResponderTerminate: () => {
          latestRef.current.onDragEnd();
        },
      }),
    []
  );

  let shiftY = 0;
  if (!isDragging && draggingIndex !== null && hoverIndex !== null) {
    if (draggingIndex < hoverIndex && index > draggingIndex && index <= hoverIndex) {
      shiftY = -ITEM_PITCH;
    } else if (draggingIndex > hoverIndex && index >= hoverIndex && index < draggingIndex) {
      shiftY = ITEM_PITCH;
    }
  }

  const badgeBg =
    item.accent === 'primary'
      ? `${palette.accent}24`
      : item.accent === 'danger'
        ? `${palette.danger}22`
        : palette.bg;
  const badgeBorder =
    item.accent === 'primary'
      ? palette.accent
      : item.accent === 'danger'
        ? palette.danger
        : palette.border;
  const badgeText =
    item.accent === 'primary'
      ? palette.accent
      : item.accent === 'danger'
        ? palette.danger
        : palette.text;

  const subtitle =
    item.type === 'numpad'
      ? t('shortcuts.typeNumpadDesc')
      : item.type === 'key'
        ? `${t('shortcuts.typeKey')} · ${item.keySpec}`
        : `${t('shortcuts.typeText')} · "${item.text}"${item.submit ? ' ↵' : ''}`;

  return (
    <Animated.View
      style={[
        styles.rowCard,
        {
          backgroundColor: isDragging ? palette.surfaceElevated : palette.surface,
          borderColor: isDragging ? palette.accent : palette.border,
          opacity: item.enabled === false && !isDragging ? 0.52 : 1,
          zIndex: isDragging ? 50 : 1,
          elevation: isDragging ? 8 : 0,
          transform: isDragging
            ? [{ translateY: dragY }, { scale: 1.02 }]
            : [{ translateY: shiftY }],
        },
      ]}
    >
      <View
        {...panResponder.panHandlers}
        style={styles.dragHandle}
        accessibilityLabel={t('shortcuts.dragToReorder')}
      >
        <Ionicons
          name="reorder-three-outline"
          size={21}
          color={isDragging ? palette.accent : palette.textMuted}
        />
      </View>

      <TouchableOpacity
        activeOpacity={0.75}
        onPress={() => onEdit(item)}
        style={styles.rowCenter}
      >
        <View style={[styles.keyBadge, { backgroundColor: badgeBg, borderColor: badgeBorder }]}>
          {item.type === 'numpad' && (
            <Ionicons name="keypad-outline" size={12} color={badgeText} />
          )}
          <Text style={[styles.keyBadgeText, { color: badgeText }]} numberOfLines={1}>
            {item.label}
          </Text>
        </View>
        <View style={styles.rowMeta}>
          <Text style={[styles.rowSub, { color: palette.textMuted }]} numberOfLines={1}>
            {subtitle}
          </Text>
        </View>
      </TouchableOpacity>

      <View style={styles.rowActions}>
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={() => onSwapGroup(item.id)}
          style={[styles.rowIconBtn, { backgroundColor: palette.bg, borderColor: palette.border }]}
          accessibilityLabel={
            item.group === 'primary'
              ? t('shortcuts.moveToExtra')
              : t('shortcuts.moveToPrimary')
          }
        >
          <Text style={[styles.movePillText, { color: palette.textMuted }]}>
            {item.group === 'primary' ? 'FN' : 'BAR'}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.75}
          onPress={() => onToggleEnabled(item.id)}
          style={[
            styles.rowIconBtn,
            {
              backgroundColor: item.enabled !== false ? `${palette.accent}18` : palette.bg,
              borderColor: item.enabled !== false ? `${palette.accent}66` : palette.border,
            },
          ]}
          accessibilityLabel={
            item.enabled !== false ? t('shortcuts.hideShortcut') : t('shortcuts.showShortcut')
          }
        >
          <Ionicons
            name={item.enabled !== false ? 'eye-outline' : 'eye-off-outline'}
            size={15}
            color={item.enabled !== false ? palette.accent : palette.textMuted}
          />
        </TouchableOpacity>

        {!item.builtIn && (
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => onDelete(item.id)}
            style={[styles.rowIconBtn, { backgroundColor: palette.bg, borderColor: `${palette.danger}55` }]}
            accessibilityLabel={t('common.delete')}
          >
            <Ionicons name="trash-outline" size={15} color={palette.danger} />
          </TouchableOpacity>
        )}
      </View>
    </Animated.View>
  );
}

export function ShortcutsScreen({
  shortcuts,
  onChangeShortcuts,
  onResetShortcuts,
  onBack,
}: ShortcutsScreenProps) {
  const palette = useAppTheme();
  const { t } = useI18n();
  const [activeGroup, setActiveGroup] = useState<ShortcutGroup>('primary');
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const draggingRef = useRef<number | null>(null);
  const hoverRef = useRef<number | null>(null);
  const dragY = useRef(new Animated.Value(0)).current;

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftType, setDraftType] = useState<ShortcutActionType>('key');
  const [draftLabel, setDraftLabel] = useState('');
  const [labelTouched, setLabelTouched] = useState(false);
  const [draftModifiers, setDraftModifiers] = useState<KeyModifier[]>([]);
  const [draftBaseKey, setDraftBaseKey] = useState('');
  const [draftText, setDraftText] = useState('');
  const [draftSubmit, setDraftSubmit] = useState(false);
  const [draftGroup, setDraftGroup] = useState<ShortcutGroup>('primary');
  const [draftAccent, setDraftAccent] = useState<ShortcutAccent>('default');
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);

  const primaryCount = useMemo(
    () => shortcuts.filter((item) => item.group === 'primary' && item.enabled !== false).length,
    [shortcuts]
  );
  const extraCount = useMemo(
    () => shortcuts.filter((item) => item.group === 'extra' && item.enabled !== false).length,
    [shortcuts]
  );
  const groupItems = useMemo(
    () => shortcuts.filter((item) => item.group === activeGroup),
    [shortcuts, activeGroup]
  );

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (dismissActiveFeedback()) {
        return true;
      }
      if (resetConfirmOpen) {
        setResetConfirmOpen(false);
        return true;
      }
      if (editorOpen) {
        setEditorOpen(false);
        return true;
      }
      onBack();
      return true;
    });
    return () => sub.remove();
  }, [editorOpen, resetConfirmOpen, onBack]);

  const handleDragStart = (index: number) => {
    draggingRef.current = index;
    hoverRef.current = index;
    dragY.setValue(0);
    setDraggingIndex(index);
    setHoverIndex(index);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  };

  const handleDragMove = (index: number, dy: number) => {
    if (draggingRef.current !== index) return;
    dragY.setValue(dy);
    const maxIdx = Math.max(0, groupItems.length - 1);
    const nextHover = Math.max(0, Math.min(maxIdx, index + Math.round(dy / ITEM_PITCH)));
    if (nextHover !== hoverRef.current) {
      hoverRef.current = nextHover;
      setHoverIndex(nextHover);
      Haptics.selectionAsync().catch(() => {});
    }
  };

  const handleDragEnd = () => {
    const from = draggingRef.current;
    const to = hoverRef.current;
    draggingRef.current = null;
    hoverRef.current = null;
    setDraggingIndex(null);
    setHoverIndex(null);
    dragY.setValue(0);
    if (from !== null && to !== null && from !== to) {
      onChangeShortcuts(reorderWithinGroup(shortcuts, activeGroup, from, to));
    }
  };

  const openAddSheet = () => {
    setEditingId(null);
    setDraftType('key');
    setDraftLabel('');
    setLabelTouched(false);
    setDraftModifiers([]);
    setDraftBaseKey('');
    setDraftText('');
    setDraftSubmit(false);
    setDraftGroup(activeGroup);
    setDraftAccent('default');
    setEditorOpen(true);
  };

  const openEditSheet = (item: ShortcutItem) => {
    setEditingId(item.id);
    setDraftType(item.type);
    setDraftLabel(item.label);
    setLabelTouched(true);
    if (item.type === 'key' && item.keySpec) {
      const parsed = splitKeySpec(item.keySpec);
      setDraftModifiers(parsed.modifiers);
      setDraftBaseKey(parsed.baseKey);
    } else {
      setDraftModifiers([]);
      setDraftBaseKey('');
    }
    setDraftText(item.text ?? '');
    setDraftSubmit(Boolean(item.submit));
    setDraftGroup(item.group);
    setDraftAccent(item.accent ?? 'default');
    setEditorOpen(true);
  };

  const updateComposedKey = (nextMods: KeyModifier[], nextBase: string) => {
    setDraftModifiers(nextMods);
    setDraftBaseKey(nextBase);
    if (!labelTouched) {
      const spec = composeKeySpec(nextMods, nextBase);
      setDraftLabel(formatKeySpecLabel(spec));
    }
  };

  const toggleModifier = (mod: KeyModifier) => {
    Haptics.selectionAsync().catch(() => {});
    const nextMods = draftModifiers.includes(mod)
      ? draftModifiers.filter((m) => m !== mod)
      : [...draftModifiers, mod];
    updateComposedKey(nextMods, draftBaseKey);
  };

  const composedKeySpec = composeKeySpec(draftModifiers, draftBaseKey);
  const canSave =
    draftType === 'numpad'
      ? true
      : draftType === 'key'
        ? composedKeySpec.length > 0
        : draftText.length > 0;

  const handleSaveEditor = () => {
    if (!canSave) return;
    if (editingId) {
      const next = shortcuts.map((item) => {
        if (item.id !== editingId) return item;
        const fallback =
          draftType === 'numpad'
            ? '123'
            : draftType === 'key'
              ? formatKeySpecLabel(composedKeySpec)
              : draftText.trim().slice(0, 16) || draftText.slice(0, 16);
        return {
          ...item,
          label: draftLabel.trim() || fallback,
          type: draftType,
          keySpec: draftType === 'key' ? composedKeySpec : undefined,
          text: draftType === 'text' ? draftText : undefined,
          submit: draftType === 'text' ? draftSubmit : undefined,
          accent: draftAccent !== 'default' ? draftAccent : undefined,
          group: draftGroup,
        };
      });
      onChangeShortcuts(next);
    } else {
      const created = createCustomShortcut({
        label: draftLabel,
        type: draftType,
        keySpec: draftType === 'key' ? composedKeySpec : undefined,
        text: draftType === 'text' ? draftText : undefined,
        submit: draftType === 'text' ? draftSubmit : undefined,
        accent: draftAccent,
        group: draftGroup,
      });
      if (!created) return;
      onChangeShortcuts([...shortcuts, created]);
      setActiveGroup(draftGroup);
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    setEditorOpen(false);
  };

  const handleToggleEnabled = (id: string) => {
    Haptics.selectionAsync().catch(() => {});
    onChangeShortcuts(
      shortcuts.map((item) => (item.id === id ? { ...item, enabled: item.enabled === false } : item))
    );
  };

  const handleSwapGroup = (id: string) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    const target: ShortcutGroup = activeGroup === 'primary' ? 'extra' : 'primary';
    onChangeShortcuts(moveShortcutToGroup(shortcuts, id, target));
  };

  const handleDelete = (id: string) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    onChangeShortcuts(shortcuts.filter((item) => item.id !== id));
  };

  return (
    <View style={[styles.container, { backgroundColor: palette.bg }]}>
      <View style={[styles.header, { backgroundColor: palette.surface, borderBottomColor: palette.border }]}>
        <TouchableOpacity
          onPress={onBack}
          hitSlop={8}
          style={styles.backBtn}
          accessibilityLabel={t('common.back')}
        >
          <Ionicons name="chevron-back" size={22} color={palette.text} />
        </TouchableOpacity>
        <Text style={[styles.title, { color: palette.text }]} numberOfLines={1}>
          {t('shortcuts.manageTitle')}
        </Text>
        <View style={styles.headerActions}>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => setResetConfirmOpen(true)}
            style={[styles.headerIconBtn, { backgroundColor: palette.surfaceElevated, borderColor: palette.border }]}
            accessibilityLabel={t('shortcuts.resetDefaults')}
          >
            <Ionicons name="refresh-outline" size={16} color={palette.textMuted} />
          </TouchableOpacity>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={openAddSheet}
            style={[styles.addBtn, { backgroundColor: palette.accent }]}
            accessibilityLabel={t('shortcuts.addNew')}
          >
            <Ionicons name="add" size={16} color={palette.accentText} />
            <Text style={[styles.addBtnText, { color: palette.accentText }]}>
              {t('shortcuts.addShort')}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={[styles.tabBar, { backgroundColor: palette.surface, borderBottomColor: palette.border }]}>
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={() => setActiveGroup('primary')}
          style={[
            styles.tabBtn,
            { backgroundColor: palette.bg, borderColor: palette.border },
            activeGroup === 'primary' && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
          ]}
        >
          <Text
            style={[
              styles.tabText,
              { color: activeGroup === 'primary' ? palette.accent : palette.textMuted },
            ]}
          >
            {t('shortcuts.primaryBar')} ({primaryCount})
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={() => setActiveGroup('extra')}
          style={[
            styles.tabBtn,
            { backgroundColor: palette.bg, borderColor: palette.border },
            activeGroup === 'extra' && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
          ]}
        >
          <Text
            style={[
              styles.tabText,
              { color: activeGroup === 'extra' ? palette.accent : palette.textMuted },
            ]}
          >
            {t('shortcuts.extraBar')} ({extraCount})
          </Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        style={styles.list}
        contentContainerStyle={styles.listContent}
        scrollEnabled={draggingIndex === null}
        showsVerticalScrollIndicator={false}
      >
        <Text style={[styles.hint, { color: palette.textMuted }]}>
          {t('shortcuts.dragHint')}
        </Text>

        {groupItems.length === 0 ? (
          <View style={[styles.emptyBox, { backgroundColor: palette.surface, borderColor: palette.border }]}>
            <Ionicons name="keypad-outline" size={26} color={palette.textMuted} />
            <Text style={[styles.emptyText, { color: palette.textMuted }]}>
              {t('shortcuts.emptyGroup')}
            </Text>
          </View>
        ) : (
          <View style={styles.rowsContainer}>
            {groupItems.map((item, idx) => (
              <DraggableShortcutRow
                key={item.id}
                item={item}
                index={idx}
                total={groupItems.length}
                draggingIndex={draggingIndex}
                hoverIndex={hoverIndex}
                dragY={dragY}
                onDragStart={handleDragStart}
                onDragMove={handleDragMove}
                onDragEnd={handleDragEnd}
                onToggleEnabled={handleToggleEnabled}
                onSwapGroup={handleSwapGroup}
                onEdit={openEditSheet}
                onDelete={handleDelete}
              />
            ))}
          </View>
        )}
      </ScrollView>

      <AppSheet
        visible={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={editingId ? t('shortcuts.editTitle') : t('shortcuts.addNew')}
      >
        <ScrollView
          style={styles.sheetScroll}
          contentContainerStyle={styles.sheetContent}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={[styles.fieldLabel, { color: palette.textMuted }]}>
            {t('shortcuts.categoryLabel')}
          </Text>
          <View style={styles.segmentedRow}>
            {([
              { id: 'key' as const, label: t('shortcuts.typeKey'), icon: 'terminal-outline' as const },
              { id: 'text' as const, label: t('shortcuts.typeText'), icon: 'text-outline' as const },
              { id: 'numpad' as const, label: t('shortcuts.typeNumpad'), icon: 'keypad-outline' as const },
            ]).map((opt) => {
              const active = draftType === opt.id;
              return (
                <TouchableOpacity
                  key={opt.id}
                  activeOpacity={0.75}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    setDraftType(opt.id);
                    if (!labelTouched) {
                      if (opt.id === 'numpad') setDraftLabel('123');
                      else if (opt.id === 'key') setDraftLabel(formatKeySpecLabel(composedKeySpec));
                      else setDraftLabel(draftText.trim().slice(0, 16));
                    }
                  }}
                  style={[
                    styles.segChip,
                    { backgroundColor: palette.bg, borderColor: palette.border },
                    active && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
                  ]}
                >
                  <Ionicons
                    name={opt.icon}
                    size={14}
                    color={active ? palette.accent : palette.textMuted}
                  />
                  <Text
                    style={[
                      styles.segChipText,
                      { color: active ? palette.accent : palette.textMuted },
                    ]}
                    numberOfLines={1}
                  >
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={[styles.fieldLabel, { color: palette.textMuted }]}>
            {t('shortcuts.labelField')}
          </Text>
          <TextInput
            value={draftLabel}
            onChangeText={(val) => {
              setLabelTouched(val.trim().length > 0);
              setDraftLabel(val);
            }}
            placeholder={
              draftType === 'numpad'
                ? '123'
                : draftType === 'key'
                  ? 'Ctrl+W'
                  : 'git status'
            }
            placeholderTextColor={palette.textMuted}
            maxLength={24}
            style={[
              styles.input,
              { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text },
            ]}
          />

          {draftType === 'key' && (
            <>
              <Text style={[styles.fieldLabel, { color: palette.textMuted }]}>
                {t('shortcuts.modifiersLabel')}
              </Text>
              <View style={styles.chipWrap}>
                {KEY_MODIFIERS.map((mod) => {
                  const active = draftModifiers.includes(mod);
                  return (
                    <TouchableOpacity
                      key={mod}
                      activeOpacity={0.75}
                      onPress={() => toggleModifier(mod)}
                      style={[
                        styles.pickChip,
                        { backgroundColor: palette.bg, borderColor: palette.border },
                        active && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
                      ]}
                    >
                      <Text
                        style={[
                          styles.pickChipText,
                          { color: active ? palette.accent : palette.text },
                        ]}
                      >
                        {formatKeySpecLabel(mod)}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <Text style={[styles.fieldLabel, { color: palette.textMuted }]}>
                {t('shortcuts.keyField')}
              </Text>
              <TextInput
                value={draftBaseKey}
                onChangeText={(val) => updateComposedKey(draftModifiers, val)}
                placeholder={t('shortcuts.keyPlaceholder')}
                placeholderTextColor={palette.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={32}
                style={[
                  styles.input,
                  { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text, fontFamily: MONO_FONT },
                ]}
              />

              <View style={styles.chipWrap}>
                {COMMON_KEYS.map((k) => {
                  const active = draftBaseKey.trim().toLowerCase() === k.spec;
                  return (
                    <TouchableOpacity
                      key={k.spec}
                      activeOpacity={0.75}
                      onPress={() => {
                        Haptics.selectionAsync().catch(() => {});
                        updateComposedKey(draftModifiers, k.spec);
                      }}
                      style={[
                        styles.pickChip,
                        { backgroundColor: palette.bg, borderColor: palette.border },
                        active && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
                      ]}
                    >
                      <Text
                        style={[
                          styles.pickChipText,
                          { color: active ? palette.accent : palette.textMuted },
                        ]}
                      >
                        {k.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </>
          )}

          {draftType === 'text' && (
            <>
              <Text style={[styles.fieldLabel, { color: palette.textMuted }]}>
                {t('shortcuts.textField')}
              </Text>
              <TextInput
                value={draftText}
                onChangeText={(val) => {
                  setDraftText(val);
                  if (!labelTouched) setDraftLabel(val.trim().slice(0, 16));
                }}
                placeholder={t('shortcuts.textPlaceholder')}
                placeholderTextColor={palette.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={200}
                style={[
                  styles.input,
                  { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text, fontFamily: MONO_FONT },
                ]}
              />
              <View style={[styles.switchRow, { backgroundColor: palette.bg, borderColor: palette.border }]}>
                <Text style={[styles.switchLabel, { color: palette.text }]}>
                  {t('shortcuts.submitAfterText')}
                </Text>
                <Switch
                  value={draftSubmit}
                  onValueChange={setDraftSubmit}
                  trackColor={{ false: palette.border, true: palette.accent }}
                  ios_backgroundColor={palette.border}
                />
              </View>
            </>
          )}

          {draftType === 'numpad' && (
            <View style={[styles.infoBox, { backgroundColor: palette.bg, borderColor: palette.border }]}>
              <Ionicons name="keypad-outline" size={16} color={palette.accent} />
              <Text style={[styles.infoText, { color: palette.textMuted }]}>
                {t('shortcuts.numpadSpecialNote')}
              </Text>
            </View>
          )}

          <Text style={[styles.fieldLabel, { color: palette.textMuted }]}>
            {t('shortcuts.locationLabel')}
          </Text>
          <View style={styles.segmentedRow}>
            {([
              { id: 'primary' as const, label: t('shortcuts.primaryBar') },
              { id: 'extra' as const, label: t('shortcuts.extraBar') },
            ]).map((opt) => {
              const active = draftGroup === opt.id;
              return (
                <TouchableOpacity
                  key={opt.id}
                  activeOpacity={0.75}
                  onPress={() => setDraftGroup(opt.id)}
                  style={[
                    styles.segChip,
                    { backgroundColor: palette.bg, borderColor: palette.border },
                    active && { backgroundColor: `${palette.accent}22`, borderColor: palette.accent },
                  ]}
                >
                  <Text
                    style={[
                      styles.segChipText,
                      { color: active ? palette.accent : palette.textMuted },
                    ]}
                  >
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={[styles.fieldLabel, { color: palette.textMuted }]}>
            {t('shortcuts.styleLabel')}
          </Text>
          <View style={styles.segmentedRow}>
            {([
              { id: 'default' as const, label: t('shortcuts.styleDefault'), color: palette.text },
              { id: 'primary' as const, label: t('shortcuts.styleAccent'), color: palette.accent },
              { id: 'danger' as const, label: t('shortcuts.styleDanger'), color: palette.danger },
            ]).map((opt) => {
              const active = draftAccent === opt.id;
              return (
                <TouchableOpacity
                  key={opt.id}
                  activeOpacity={0.75}
                  onPress={() => setDraftAccent(opt.id)}
                  style={[
                    styles.segChip,
                    { backgroundColor: palette.bg, borderColor: palette.border },
                    active && { backgroundColor: `${opt.color}22`, borderColor: opt.color },
                  ]}
                >
                  <Text
                    style={[
                      styles.segChipText,
                      { color: active ? opt.color : palette.textMuted },
                    ]}
                  >
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </ScrollView>

        <SheetFooter>
          <TouchableOpacity
            activeOpacity={0.8}
            disabled={!canSave}
            onPress={handleSaveEditor}
            style={[
              styles.saveBtn,
              { backgroundColor: palette.accent },
              !canSave && styles.saveBtnDisabled,
            ]}
          >
            <Text style={[styles.saveBtnText, { color: palette.accentText }]}>
              {editingId ? t('common.save') : t('shortcuts.addNew')}
            </Text>
          </TouchableOpacity>
        </SheetFooter>
      </AppSheet>

      <ConfirmDialog
        visible={resetConfirmOpen}
        title={t('shortcuts.resetTitle')}
        message={t('shortcuts.resetMessage')}
        confirmText={t('shortcuts.resetDefaults')}
        destructive
        onCancel={() => setResetConfirmOpen(false)}
        onConfirm={() => {
          setResetConfirmOpen(false);
          onResetShortcuts();
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 11,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backBtn: {
    padding: 4,
  },
  title: {
    flex: 1,
    fontSize: 17,
    fontWeight: '700',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 6,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    height: 34,
    borderRadius: 6,
  },
  addBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
  tabBar: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 6,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabText: {
    fontSize: 13,
    fontWeight: '600',
  },
  list: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 32,
  },
  hint: {
    fontSize: 12,
    marginBottom: 12,
    lineHeight: 17,
  },
  rowsContainer: {
    gap: ITEM_GAP,
  },
  rowCard: {
    height: ITEM_HEIGHT,
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: 10,
    gap: 6,
  },
  dragHandle: {
    width: 38,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowCenter: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  keyBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 5,
    borderWidth: 1,
    minWidth: 44,
    maxWidth: 104,
    justifyContent: 'center',
  },
  keyBadgeText: {
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: '700',
  },
  rowMeta: {
    flex: 1,
    minWidth: 0,
  },
  rowSub: {
    fontFamily: MONO_FONT,
    fontSize: 11,
  },
  rowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rowIconBtn: {
    height: 30,
    minWidth: 30,
    paddingHorizontal: 6,
    borderRadius: 5,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  movePillText: {
    fontFamily: MONO_FONT,
    fontSize: 10,
    fontWeight: '700',
  },
  emptyBox: {
    borderRadius: 10,
    borderWidth: 1,
    paddingVertical: 34,
    alignItems: 'center',
    gap: 8,
  },
  emptyText: {
    fontSize: 13,
  },
  sheetScroll: {
    maxHeight: 460,
  },
  sheetContent: {
    paddingHorizontal: 18,
    paddingVertical: 14,
    gap: 10,
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    marginTop: 4,
  },
  segmentedRow: {
    flexDirection: 'row',
    gap: 8,
  },
  segChip: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 9,
    paddingHorizontal: 8,
    borderRadius: 6,
    borderWidth: 1,
  },
  segChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  input: {
    borderRadius: 6,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  pickChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 5,
    borderWidth: 1,
  },
  pickChipText: {
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: '600',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 6,
    borderWidth: 1,
  },
  switchLabel: {
    fontSize: 13,
    fontWeight: '500',
  },
  infoBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 6,
    borderWidth: 1,
  },
  infoText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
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
});
