import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { FontAwesome6, Ionicons } from '@expo/vector-icons';
import { MONO_FONT, useAppTheme } from '../lib/appTheme';
import { useI18n } from '../lib/i18n';
import { serverConnections, type ServerConnection } from '../lib/serverProfiles';
import type { ServerConfig, ServerProfile } from '../types/kitty';

function ProviderIcon({ provider }: Pick<ServerConnection, 'provider'>) {
  const palette = useAppTheme();
  const cloudflare = provider === 'named' || provider === 'quick';
  const color = cloudflare ? (palette.isDark ? '#ff9d49' : '#c74c00')
    : provider === 'tailscale' ? palette.text
    : provider === 'lan' ? (palette.isDark ? '#51d3bd' : '#007866')
    : palette.accent;
  return (
    <View accessible={false} style={[styles.icon, { backgroundColor: color + '13' }]}>
      {provider === 'tailscale' ? (
        <View style={styles.tailscale}>
          {[0, 1, 2, 3, 4, 5, 6, 7, 8].map(i => (
            <View key={i} style={[styles.dot, { backgroundColor: color, opacity: (i >= 3 && i <= 5) || i === 7 ? 1 : 0.28 }]} />
          ))}
        </View>
      ) : cloudflare ? (
        <FontAwesome6 brand name="cloudflare" size={17} color={color} />
      ) : (
        <Ionicons name={provider === 'lan' ? 'wifi' : 'globe-outline'} size={18} color={color} />
      )}
    </View>
  );
}

type RoutesProps = {
  config: Partial<ServerConfig>;
  currentUrl?: string;
  selectable?: boolean;
  onSelectRoute?: (preferredUrl: string | undefined) => void;
};

export function ConnectionRows({ config, currentUrl, selectable, onSelectRoute }: RoutesProps) {
  const palette = useAppTheme();
  const { t } = useI18n();
  const labels = {
    tailscale: 'Tailscale',
    named: t('settings.routeNamed'),
    quick: t('settings.routeQuick'),
    lan: t('settings.routeLan'),
    remote: t('settings.routeRemote'),
  };
  const liveColor = palette.isDark ? palette.success : '#087042';
  const connections = serverConnections(config, currentUrl);
  const canChoose = Boolean(onSelectRoute && connections.length > 1);
  const isManual = connections.some(route => route.selected);
  const defaultManualUrl = connections.find(route => route.current)?.url ?? connections[0]?.url;

  return (
    <View>
      {canChoose && (
        <View style={[styles.modeBar, { borderBottomColor: palette.hairline }]}>
          <View style={[styles.modeSwitch, { backgroundColor: palette.bg, borderColor: palette.border }]}>
            <TouchableOpacity
              accessibilityRole="radio"
              accessibilityState={{ checked: !isManual }}
              activeOpacity={0.75}
              onPress={() => onSelectRoute?.(undefined)}
              style={[
                styles.modeBtn,
                !isManual && { backgroundColor: palette.accent + '22', borderColor: palette.accent + '66' },
              ]}
            >
              <Text style={[styles.modeText, { color: !isManual ? palette.accent : palette.textMuted }]}>
                {t('settings.routeModeAuto')}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="radio"
              accessibilityState={{ checked: isManual }}
              activeOpacity={0.75}
              onPress={() => { if (!isManual && defaultManualUrl) onSelectRoute?.(defaultManualUrl); }}
              style={[
                styles.modeBtn,
                isManual && { backgroundColor: palette.accent + '22', borderColor: palette.accent + '66' },
              ]}
            >
              <Text style={[styles.modeText, { color: isManual ? palette.accent : palette.textMuted }]}>
                {t('settings.routeModeSelect')}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
      {connections.map(({ url, current, selected, provider }, index) => {
        const content = (
          <>
            <ProviderIcon provider={provider} />
            <View style={styles.flex}>
              <View style={styles.row}>
                <Text style={[styles.provider, { color: palette.text }]}>{labels[provider]}</Text>
                {current ? (
                  <View style={[styles.live, { backgroundColor: liveColor + '18' }]}>
                    <View style={[styles.signal, { backgroundColor: liveColor }]} />
                    <Text style={[styles.tag, { color: liveColor }]}>{t('settings.routeInUse')}</Text>
                  </View>
                ) : isManual && selected ? (
                  <View style={[styles.live, { backgroundColor: palette.accent + '18' }]}>
                    <Text style={[styles.tag, { color: palette.accent }]}>{t('settings.routeSelected')}</Text>
                  </View>
                ) : !isManual && currentUrl ? (
                  <Text style={[styles.tag, { color: palette.textMuted }]}>{t('settings.routeBackup')}</Text>
                ) : null}
              </View>
              <Text
                selectable={selectable && !canChoose}
                ellipsizeMode="middle"
                numberOfLines={selectable ? undefined : 1}
                style={[styles.address, { color: palette.textMuted }]}
              >
                {selectable ? url : url.replace(/^https?:\/\//i, '')}
              </Text>
            </View>
            {canChoose && isManual && (
              <Ionicons
                name={selected ? 'radio-button-on' : 'radio-button-off'}
                size={18}
                color={selected ? palette.accent : palette.textMuted}
              />
            )}
          </>
        );
        const rowStyle = [
          styles.route,
          index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.hairline },
        ];
        return canChoose ? (
          <TouchableOpacity
            key={url}
            accessibilityRole="radio"
            accessibilityState={{ checked: isManual ? selected : current }}
            activeOpacity={0.72}
            onPress={() => onSelectRoute?.(url)}
            style={rowStyle}
          >
            {content}
          </TouchableOpacity>
        ) : (
          <View key={url} style={rowStyle}>{content}</View>
        );
      })}
    </View>
  );
}

type ServerCardProps = {
  profile: ServerProfile;
  selected: boolean;
  currentUrl?: string;
  onSelect: () => void;
  onSelectRoute?: (preferredUrl: string | undefined) => void;
  onEdit?: () => void;
  onDelete?: () => void;
};

export function ServerCard({ profile, selected, currentUrl, onSelect, onSelectRoute, onEdit, onDelete }: ServerCardProps) {
  const palette = useAppTheme();
  const { t } = useI18n();
  const compact = !onEdit;
  const activeUrl = selected ? currentUrl : undefined;
  const routes = serverConnections(profile, activeUrl);
  const primary = routes.find(route => route.current) ?? routes.find(route => route.selected) ?? routes[0];
  const interactiveRoutes = !compact && Boolean(onSelectRoute && routes.length > 1);
  const activeColor = palette.isDark ? palette.accent : palette.text;
  return (
    <View style={[
      styles.card,
      { backgroundColor: compact ? palette.bg : palette.surface, borderColor: selected ? palette.accent : palette.border },
    ]}>
      <View style={[styles.header, !compact && { backgroundColor: selected ? palette.accent + '0d' : palette.surfaceElevated }]}>
        <TouchableOpacity
          accessibilityRole="radio"
          accessibilityState={{ checked: selected }}
          style={styles.select}
          onPress={onSelect}
          activeOpacity={0.7}
        >
          {compact && primary ? <ProviderIcon provider={primary.provider} /> : (
            <Ionicons name="desktop-outline" size={20} color={selected ? activeColor : palette.textMuted} />
          )}
          <View style={styles.flex}>
            <View style={styles.nameLine}>
              <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.name, { color: palette.text }]}>{profile.name}</Text>
              {selected && <Ionicons name="checkmark-circle" size={17} color={activeColor} />}
            </View>
            {selected && !activeUrl ? (
              <Text style={[styles.tag, { color: palette.textMuted }]}>{t('settings.routeOffline')}</Text>
            ) : compact && primary ? (
              <Text style={[styles.address, { color: palette.textMuted }]} numberOfLines={1} ellipsizeMode="middle">
                {primary.url.replace(/^https?:\/\//i, '')}
              </Text>
            ) : null}
          </View>
        </TouchableOpacity>
        {onEdit && (
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('settings.editServer') + ' ' + profile.name}
            style={styles.action} onPress={onEdit}>
            <Ionicons name="create-outline" size={19} color={palette.text} />
          </TouchableOpacity>
        )}
        {onDelete && (
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('settings.deleteServerTitle') + ' ' + profile.name}
            style={styles.action} onPress={onDelete}>
            <Ionicons name="trash-outline" size={17} color={palette.textMuted} />
          </TouchableOpacity>
        )}
      </View>
      {!compact && (interactiveRoutes ? (
        <View style={styles.routes}>
          <ConnectionRows config={profile} currentUrl={activeUrl} onSelectRoute={onSelectRoute} />
        </View>
      ) : (
        <TouchableOpacity style={styles.routes} activeOpacity={0.8} onPress={onSelect}
          accessibilityRole="button" accessibilityHint={t('sessions.switchServer') + ' · ' + profile.name}>
          <ConnectionRows config={profile} currentUrl={activeUrl} />
        </TouchableOpacity>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 13, overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', paddingLeft: 14, paddingRight: 4 },
  action: { width: 44, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1, minWidth: 0, gap: 2 },
  nameLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { fontWeight: '700', fontSize: 16, lineHeight: 21, flexShrink: 1 },
  select: { flex: 1, flexDirection: 'row', gap: 10, alignItems: 'center', minHeight: 48, paddingVertical: 10, paddingRight: 8 },
  routes: { paddingHorizontal: 14, paddingVertical: 2 },
  modeBar: { paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  modeSwitch: { flexDirection: 'row', gap: 4, padding: 3, borderRadius: 9, borderWidth: 1 },
  modeBtn: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 5, borderRadius: 6, borderWidth: 1, borderColor: 'transparent' },
  modeText: { fontSize: 12, fontWeight: '600', lineHeight: 16 },
  route: { flexDirection: 'row', gap: 11, alignItems: 'center', paddingVertical: 10 },
  row: { flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' },
  provider: { fontSize: 14, fontWeight: '600', lineHeight: 20, flexShrink: 1 },
  address: { fontFamily: MONO_FONT, fontSize: 12, lineHeight: 17 },
  live: { flexDirection: 'row', gap: 5, alignItems: 'center', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  tag: { fontSize: 11, lineHeight: 16, fontWeight: '600', flexShrink: 1 },
  signal: { height: 6, width: 6, borderRadius: 3 },
  icon: { width: 32, height: 32, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  tailscale: { gap: 2, flexDirection: 'row', flexWrap: 'wrap', width: 16 },
  dot: { width: 4, height: 4, borderRadius: 2 },
});
