import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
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
import Ionicons from '@expo/vector-icons/Ionicons';
import { MONO_FONT, useAppTheme } from '../lib/appTheme';
import {
  buildDirectoryCrumbs,
  filterDirectories,
  initialBrowsePath,
  shouldFallbackBrowsePath,
  stripTrailingSlash,
} from '../lib/directoryPicker';
import { useI18n } from '../lib/i18n';
import {
  listDirectory,
  type Context as PreviewContext,
  type DirListing,
} from '../lib/preview/client';
import { errorLabel, previewLabels } from '../lib/preview/labels';

interface DirectoryPickerProps {
  ctx: PreviewContext | null;
  value: string;
  onChange: (nextPath: string) => void;
  paneCwd?: string;
}

export function DirectoryPicker({
  ctx,
  value,
  onChange,
  paneCwd,
}: DirectoryPickerProps) {
  const palette = useAppTheme();
  const { t, resolvedLanguage } = useI18n();
  const labels = useMemo(() => previewLabels(resolvedLanguage), [resolvedLanguage]);

  const [browsePath, setBrowsePath] = useState(() => initialBrowsePath(value, paneCwd));
  const [homePath, setHomePath] = useState('');
  const [listing, setListing] = useState<DirListing | null>(null);
  const [loading, setLoading] = useState(Boolean(ctx));
  const [error, setError] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [manualMode, setManualMode] = useState(false);
  const [reload, setReload] = useState(0);

  const manualDirtyRef = useRef(false);
  const fellBackRef = useRef(false);
  const crumbsRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

  useEffect(() => {
    if (!ctx) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const requestedPath = browsePath;
    setLoading(true);
    setError('');
    void listDirectory(ctx, requestedPath, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setListing(data);
        setLoading(false);
        if (requestedPath === '~' && data.path) {
          setHomePath(data.path);
        }
        // Absolute paths are already selected. Listing them must not replace
        // an inherited cwd (including symlinks) with the server's resolved path.
        if (!requestedPath.startsWith('/') && !manualDirtyRef.current && data.path) {
          onChange(data.path);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        const fallback = !fellBackRef.current
          ? shouldFallbackBrowsePath(requestedPath, err, paneCwd)
          : null;
        if (fallback) {
          fellBackRef.current = true;
          setBrowsePath(fallback);
          return;
        }
        setError(errorLabel(labels, err));
        setLoading(false);
      });
    return () => controller.abort();
  }, [ctx, browsePath, reload, paneCwd, labels, onChange]);

  const navigateTo = useCallback((nextPath: string) => {
    if (Platform.OS !== 'web') {
      Haptics.selectionAsync().catch(() => {});
    }
    manualDirtyRef.current = false;
    setManualMode(false);
    setQuery('');
    setBrowsePath(nextPath);
    if (nextPath && nextPath !== '~') {
      onChange(nextPath);
    }
  }, [onChange]);

  const handleManualTextChange = useCallback((text: string) => {
    manualDirtyRef.current = true;
    onChange(text);
  }, [onChange]);

  const commitManualBrowse = useCallback(() => {
    const trimmed = value.trim();
    manualDirtyRef.current = false;
    setManualMode(false);
    if (trimmed) {
      setQuery('');
      setBrowsePath(trimmed);
      setReload((n) => n + 1);
    }
  }, [value]);

  const currentPath = listing?.path || (value && value !== '~' ? value : '');
  const crumbs = useMemo(
    () => buildDirectoryCrumbs(currentPath, homePath),
    [currentPath, homePath],
  );
  const dirs = useMemo(
    () => filterDirectories(listing?.entries ?? [], { query, showHidden }),
    [listing?.entries, query, showHidden],
  );

  const normalizedHome = stripTrailingSlash(homePath);
  const normalizedCurrent = stripTrailingSlash(currentPath);
  const normalizedPaneCwd = stripTrailingSlash(paneCwd?.trim() ?? '');
  const showHomeChip = browsePath !== '~' && (!homePath || normalizedCurrent !== normalizedHome);
  const showCurrentChip = Boolean(
    normalizedPaneCwd &&
      normalizedPaneCwd.startsWith('/') &&
      normalizedPaneCwd !== normalizedCurrent,
  );

  if (!ctx) {
    return (
      <View style={styles.container}>
        <Text style={[styles.label, { color: palette.text }]}>{t('sessions.launchCwdLabel')}</Text>
        <TextInput
          value={value}
          onChangeText={onChange}
          placeholder={t('sessions.launchCwdPlaceholder')}
          placeholderTextColor={palette.textMuted}
          autoCapitalize="none"
          autoCorrect={false}
          style={[
            styles.manualInput,
            { backgroundColor: palette.bg, borderColor: palette.border, color: palette.text },
          ]}
        />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {/* Label + Quick Controls */}
      <View style={styles.labelRow}>
        <Text style={[styles.label, { color: palette.text }]}>{t('sessions.launchCwdLabel')}</Text>
        <View style={styles.toolbarActions}>
          {showHomeChip && (
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => navigateTo(homePath || '~')}
              style={[
                styles.quickChip,
                { backgroundColor: palette.bg, borderColor: palette.border },
              ]}
              accessibilityLabel={t('sessions.launchCwdHome')}
            >
              <Ionicons name="home-outline" size={11} color={palette.accent} />
              <Text style={[styles.quickChipText, { color: palette.accent }]}>~</Text>
            </TouchableOpacity>
          )}
          {showCurrentChip && (
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => navigateTo(normalizedPaneCwd)}
              style={[
                styles.quickChip,
                { backgroundColor: palette.bg, borderColor: palette.border },
              ]}
              accessibilityLabel={t('sessions.launchCwdCurrent')}
            >
              <Ionicons name="terminal-outline" size={11} color={palette.textMuted} />
              <Text style={[styles.quickChipText, { color: palette.textMuted }]}>
                {t('sessions.launchCwdCurrent')}
              </Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => {
              if (Platform.OS !== 'web') {
                Haptics.selectionAsync().catch(() => {});
              }
              setShowHidden((v) => !v);
            }}
            style={[
              styles.iconPill,
              {
                backgroundColor: showHidden ? `${palette.accent}20` : palette.bg,
                borderColor: showHidden ? `${palette.accent}88` : palette.border,
              },
            ]}
            accessibilityLabel={labels.hiddenFiles}
          >
            <Text style={[styles.hiddenText, { color: showHidden ? palette.accent : palette.textMuted }]}>
              .*
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => {
              setFilterOpen((v) => {
                if (v) setQuery('');
                return !v;
              });
            }}
            style={[
              styles.iconPill,
              {
                backgroundColor: filterOpen || query ? `${palette.accent}20` : palette.bg,
                borderColor: filterOpen || query ? `${palette.accent}88` : palette.border,
              },
            ]}
            accessibilityLabel={t('sessions.launchCwdFilterPlaceholder')}
          >
            <Ionicons
              name="search-outline"
              size={13}
              color={filterOpen || query ? palette.accent : palette.textMuted}
            />
          </TouchableOpacity>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => {
              if (manualMode) {
                commitManualBrowse();
              } else {
                setManualMode(true);
              }
            }}
            style={[
              styles.iconPill,
              {
                backgroundColor: manualMode ? `${palette.accent}20` : palette.bg,
                borderColor: manualMode ? `${palette.accent}88` : palette.border,
              },
            ]}
            accessibilityLabel={manualMode ? t('sessions.launchCwdBrowse') : t('sessions.launchCwdManual')}
          >
            <Ionicons
              name={manualMode ? 'folder-open-outline' : 'create-outline'}
              size={13}
              color={manualMode ? palette.accent : palette.textMuted}
            />
          </TouchableOpacity>
        </View>
      </View>

      {/* Inline Picker Box */}
      <View style={[styles.pickerBox, { backgroundColor: palette.bg, borderColor: palette.border }]}>
        {manualMode || Boolean(error) ? (
          <View style={[styles.manualBar, { borderBottomColor: palette.border }]}>
            <TextInput
              value={value}
              onChangeText={handleManualTextChange}
              placeholder={t('sessions.launchCwdPlaceholder')}
              placeholderTextColor={palette.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus={manualMode}
              returnKeyType="go"
              onSubmitEditing={commitManualBrowse}
              style={[styles.inlineManualInput, { color: palette.text }]}
            />
            {(manualMode || Boolean(error)) && (
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={commitManualBrowse}
                style={[styles.goBtn, { backgroundColor: `${palette.accent}22`, borderColor: `${palette.accent}66` }]}
                accessibilityLabel={t('sessions.launchCwdBrowse')}
              >
                <Ionicons name="checkmark" size={14} color={palette.accent} />
              </TouchableOpacity>
            )}
          </View>
        ) : (
          <View style={[styles.crumbRow, { borderBottomColor: palette.border, backgroundColor: palette.surfaceElevated }]}>
            {!!listing?.parent && (
              <TouchableOpacity
                activeOpacity={0.7}
                onPress={() => navigateTo(listing.parent!)}
                style={[styles.upBtn, { borderRightColor: palette.border }]}
                accessibilityLabel={labels.parentDir}
              >
                <Ionicons name="arrow-up-outline" size={14} color={palette.accent} />
              </TouchableOpacity>
            )}
            <ScrollView
              ref={crumbsRef}
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              onContentSizeChange={() => crumbsRef.current?.scrollToEnd({ animated: false })}
              contentContainerStyle={styles.crumbContent}
            >
              {crumbs.length > 0 ? (
                crumbs.map((crumb, idx) => {
                  const isLast = idx === crumbs.length - 1;
                  return (
                    <React.Fragment key={crumb.path}>
                      {idx > 0 && (
                        <Ionicons
                          name="chevron-forward"
                          size={11}
                          color={palette.textMuted}
                          style={{ opacity: 0.55 }}
                        />
                      )}
                      <Pressable
                        accessibilityRole="button"
                        disabled={isLast}
                        onPress={() => navigateTo(crumb.path)}
                        style={({ pressed }) => [styles.crumbChip, { opacity: pressed ? 0.6 : 1 }]}
                      >
                        <Text
                          style={[
                            styles.crumbText,
                            {
                              color: isLast ? palette.accent : palette.textMuted,
                              fontWeight: isLast ? '700' : '500',
                            },
                          ]}
                        >
                          {crumb.label}
                        </Text>
                      </Pressable>
                    </React.Fragment>
                  );
                })
              ) : (
                <Text style={[styles.crumbText, { color: palette.textMuted }]}>~</Text>
              )}
            </ScrollView>
            {loading && (
              <ActivityIndicator size="small" color={palette.accent} style={styles.headerSpinner} />
            )}
          </View>
        )}

        {filterOpen && !error && (
          <View style={[styles.filterBar, { borderBottomColor: palette.border }]}>
            <Ionicons name="search-outline" size={13} color={palette.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={t('sessions.launchCwdFilterPlaceholder')}
              placeholderTextColor={palette.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              style={[styles.filterInput, { color: palette.text }]}
            />
            {!!query && (
              <Pressable hitSlop={8} onPress={() => setQuery('')}>
                <Ionicons name="close-circle" size={14} color={palette.textMuted} />
              </Pressable>
            )}
          </View>
        )}

        {error ? (
          <View style={styles.stateBox}>
            <Text style={[styles.stateText, { color: palette.textMuted }]}>{error}</Text>
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                fellBackRef.current = false;
                setReload((n) => n + 1);
              }}
              style={[styles.retryBtn, { borderColor: palette.accent }]}
            >
              <Text style={[styles.retryText, { color: palette.accent }]}>{labels.refresh}</Text>
            </TouchableOpacity>
          </View>
        ) : loading && !listing ? (
          <View style={styles.stateBox}>
            <ActivityIndicator size="small" color={palette.accent} />
          </View>
        ) : dirs.length === 0 ? (
          <View style={styles.stateBox}>
            <Ionicons name="folder-open-outline" size={18} color={palette.textMuted} />
            <Text style={[styles.stateText, { color: palette.textMuted }]}>
              {query.trim() ? labels.noMatches : t('sessions.launchCwdNoSubdirs')}
            </Text>
          </View>
        ) : (
          <ScrollView
            style={styles.list}
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator
          >
            {dirs.map((item, idx) => (
              <Pressable
                key={item.path}
                accessibilityRole="button"
                accessibilityLabel={item.name}
                onPress={() => navigateTo(item.path)}
                style={({ pressed }) => [
                  styles.dirRow,
                  idx < dirs.length - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.border },
                  pressed && { backgroundColor: `${palette.accent}18` },
                ]}
              >
                <Ionicons name="folder" size={15} color={palette.accent} />
                <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.dirName, { color: palette.text }]}>
                  {item.name}
                </Text>
                <Ionicons name="chevron-forward" size={14} color={palette.textMuted} style={{ opacity: 0.7 }} />
              </Pressable>
            ))}
          </ScrollView>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 6,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
  },
  toolbarActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  quickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    height: 24,
    borderRadius: 6,
    borderWidth: 1,
  },
  quickChipText: {
    fontSize: 11,
    fontWeight: '600',
  },
  iconPill: {
    minWidth: 24,
    height: 24,
    paddingHorizontal: 5,
    borderRadius: 6,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hiddenText: {
    fontFamily: MONO_FONT,
    fontSize: 11,
    fontWeight: '700',
  },
  manualInput: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    fontSize: 14,
  },
  pickerBox: {
    borderRadius: 10,
    borderWidth: 1,
    overflow: 'hidden',
  },
  crumbRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 34,
    borderBottomWidth: 1,
  },
  upBtn: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    borderRightWidth: 1,
  },
  crumbContent: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 3,
  },
  crumbChip: {
    paddingHorizontal: 2,
    paddingVertical: 1,
  },
  crumbText: {
    fontFamily: MONO_FONT,
    fontSize: 12,
  },
  headerSpinner: {
    marginRight: 8,
    transform: [{ scale: 0.75 }],
  },
  manualBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    minHeight: 38,
    borderBottomWidth: 1,
    gap: 6,
  },
  inlineManualInput: {
    flex: 1,
    fontFamily: MONO_FONT,
    fontSize: 13,
    paddingVertical: 7,
  },
  goBtn: {
    width: 26,
    height: 26,
    borderRadius: 6,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    minHeight: 32,
    borderBottomWidth: 1,
    gap: 6,
  },
  filterInput: {
    flex: 1,
    fontSize: 12,
    paddingVertical: 5,
  },
  list: {
    maxHeight: 168,
  },
  dirRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 11,
    paddingVertical: 9,
    gap: 9,
  },
  dirName: {
    flex: 1,
    fontSize: 13,
    fontWeight: '500',
  },
  stateBox: {
    minHeight: 72,
    paddingHorizontal: 12,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  stateText: {
    fontSize: 12,
    textAlign: 'center',
  },
  retryBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
  },
  retryText: {
    fontSize: 12,
    fontWeight: '600',
  },
});
