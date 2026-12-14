import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAppTheme } from '../../lib/appTheme';
import { useI18n } from '../../lib/i18n';
import {
  type Access,
  type Approval,
  type Choice,
  type Connection,
  readAccess,
  requestAccess,
  requestStatus,
  revoke,
} from '../../lib/preview/access';
import { accessLabels } from '../../lib/preview/accessLabels';
import { errorLabel, previewLabels } from '../../lib/preview/labels';

function useLabels() {
  const { resolvedLanguage, t } = useI18n();
  const labels = accessLabels(resolvedLanguage);
  const preview = previewLabels(resolvedLanguage);
  function describe(error: unknown) {
    const key = error instanceof Error ? error.message : '';
    return Object.hasOwn(labels, key) ? labels[key as keyof typeof labels] : errorLabel(preview, error);
  }
  return { labels, preview, describe, cancel: t('common.cancel') };
}

function Action({
  text,
  onPress,
  disabled,
  danger,
}: {
  text: string;
  onPress: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  const p = useAppTheme();
  const color = danger ? p.danger : p.accent;
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.action, { borderColor: color, opacity: pressed || disabled ? 0.5 : 1 }]}
    >
      <Text style={{ fontWeight: '600', color, textAlign: 'center' }}>{text}</Text>
    </Pressable>
  );
}

type FormProps = {
  ctx: Connection;
  choices?: Choice[];
  existing?: Approval | null;
  onApproved: () => void;
  onCancel?: () => void;
};

function RequestForm({ ctx, choices, existing, onApproved, onCancel }: FormProps) {
  const p = useAppTheme();
  const { labels, cancel, describe } = useLabels();
  const [index, setIndex] = useState(0);
  const [folder, setFolder] = useState('');
  const [remember, setRemember] = useState(false);
  const [pending, setPending] = useState(existing);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { base, token } = ctx;
  const finish = useCallback(
    (status: Approval['status']) => {
      setPending(null);
      if (status === 'approved') {
        onApproved();
        return;
      }
      setError(status);
    },
    [onApproved],
  );
  useEffect(() => {
    if (!pending || busy) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const id = pending.id;
    async function check() {
      try {
        const response = await requestStatus({ base, token }, id);
        if (!active) return;
        setError('');
        if (response.status !== 'pending') {
          finish(response.status);
          return;
        }
      } catch (err) {
        if (!active) return;
        if (err instanceof Error && err.message === 'expired') {
          finish('expired');
          return;
        }
        setError('network');
      }
      timer = setTimeout(check, 1500);
    }
    timer = setTimeout(check, 700);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [pending, busy, base, token, finish]);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const response = pending
        ? await requestStatus(ctx, pending.id, true)
        : await requestAccess(ctx, choices?.[index] ?? { kind: 'directory', path: folder.trim() }, remember);
      if (response.status === 'pending') setPending(response);
      else finish(response.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'network');
    } finally {
      setBusy(false);
    }
  }

  const notice = error ? (
    <Text accessibilityRole="alert" style={{ color: error === 'cancelled' ? p.textMuted : p.danger }}>
      {describe(new Error(error))}
    </Text>
  ) : null;
  if (pending)
    return (
      <View style={styles.stack}>
        <View style={styles.row}>
          <ActivityIndicator color={p.accent} />
          <Text style={[styles.heading, { color: p.text }]}>{labels.pending}</Text>
        </View>
        <Text selectable style={{ color: p.text }}>
          {pending.path}
        </Text>
        <Text style={{ color: p.textMuted }}>
          {labels[pending.kind]} · {pending.persistent ? labels.remember : labels.temporary}
        </Text>
        {notice}
        <Action text={cancel} disabled={busy} onPress={submit} />
      </View>
    );
  return (
    <View style={styles.stack}>
      <Text style={[styles.heading, { color: p.text }]}>{choices ? labels.choose : labels.add}</Text>
      <Text style={{ color: p.textMuted, lineHeight: 20 }}>{labels.shared}</Text>
      {choices ? (
        choices.map((choice, i) => (
          <Pressable
            key={choice.label}
            accessibilityRole="radio"
            accessibilityState={{ checked: index === i }}
            onPress={() => setIndex(i)}
            disabled={busy}
            style={[
              styles.box,
              styles.row,
              { borderColor: index === i ? p.accent : p.border, backgroundColor: p.surface },
            ]}
          >
            <Ionicons
              name={index === i ? 'radio-button-on' : 'radio-button-off'}
              color={index === i ? p.accent : p.textMuted}
              size={21}
            />
            <View style={{ flex: 1, gap: 5 }}>
              <Text style={{ fontWeight: '600', color: p.text }}>{labels[choice.label]}</Text>
              <Text style={{ color: p.textMuted }}>{choice.path}</Text>
            </View>
          </Pressable>
        ))
      ) : (
        <TextInput
          style={[styles.box, { color: p.text, borderColor: p.border }]}
          editable={!busy}
          accessibilityLabel={labels.add}
          value={folder}
          onChangeText={setFolder}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="~/projects/my-app"
          placeholderTextColor={p.textMuted}
        />
      )}
      <View style={styles.row}>
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={{ color: p.text }}>{labels.remember}</Text>
          {!remember && <Text style={{ fontSize: 13, color: p.textMuted }}>{labels.temporary}</Text>}
        </View>
        <Switch
          accessibilityLabel={labels.remember}
          disabled={busy}
          value={remember}
          onValueChange={setRemember}
        />
      </View>
      {notice}
      <View style={styles.row}>
        {onCancel && <Action text={cancel} onPress={onCancel} disabled={busy} />}
        <View style={{ flex: 1 }}>
          <Action text={labels.send} onPress={submit} disabled={busy || (!choices && !folder.trim())} />
        </View>
      </View>
    </View>
  );
}

export function RequestAccess(props: FormProps) {
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <RequestForm {...props} />
    </ScrollView>
  );
}

function AccessList({ ctx }: { ctx: Connection }) {
  const p = useAppTheme();
  const { labels, describe, cancel, preview } = useLabels();
  const [state, setState] = useState<Access>();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState<Error>();
  const { base, token } = ctx;
  const refresh = useCallback(() => {
    setState(undefined);
    setError(undefined);
    setRevision((n) => n + 1);
  }, []);
  useEffect(() => {
    let active = true;
    readAccess({ base, token }).then(
      (data) => {
        if (active) setState(data);
      },
      (err) => {
        if (active) setError(err);
      },
    );
    return () => {
      active = false;
    };
  }, [base, token, revision]);

  function confirm(id: string, path: string) {
    Alert.alert(labels.revoke, path, [
      { text: cancel, style: 'cancel' },
      {
        text: labels.revoke,
        style: 'destructive',
        onPress: () => void revoke(ctx, id).then(refresh, setError),
      },
    ]);
  }
  return (
    <View style={styles.stack}>
      <View style={styles.row}>
        {state ? (
          <Text style={{ flex: 1, color: p.textMuted }}>{labels[state.policy]}</Text>
        ) : !error ? (
          <ActivityIndicator color={p.accent} />
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={preview.refresh}
          hitSlop={10}
          onPress={refresh}
        >
          <Ionicons name="refresh" size={20} color={p.accent} />
        </Pressable>
      </View>
      {error && <Text style={{ color: p.danger }}>{describe(error)}</Text>}
      {state?.roots.map((root, i) => (
        <View key={i} style={[styles.box, { borderColor: p.border }]}>
          <Text selectable style={{ color: p.text }}>
            {root}
          </Text>
          <Text style={{ color: p.textMuted }}>{labels.managed}</Text>
        </View>
      ))}
      {state?.grants.map((grant) => (
        <View key={grant.id} style={[styles.box, { borderColor: p.border }]}>
          <Text selectable style={{ color: p.text }}>
            {grant.path}
          </Text>
          <Text style={{ color: p.textMuted }}>
            {labels[grant.kind]} ·{' '}
            {grant.persistent
              ? labels.remember
              : labels.temporary + ' · ' + new Date(grant.expiresAt!).toLocaleTimeString()}
          </Text>
          <Action text={labels.revoke} onPress={() => confirm(grant.id, grant.path)} danger />
        </View>
      ))}
      {state && state.policy !== 'manual' && (
        <RequestForm ctx={ctx} existing={state.pending} onApproved={refresh} />
      )}
    </View>
  );
}

export function PreviewAccessSettings({ base, token }: { base: string; token: string }) {
  const p = useAppTheme();
  const { labels } = useLabels();
  const [open, setOpen] = useState(false);
  return (
    <View style={[styles.box, { backgroundColor: p.surface, borderColor: p.border, marginBottom: 12 }]}>
      <Pressable
        style={styles.row}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
      >
        <Ionicons name="folder-open-outline" size={19} color={p.accent} />
        <Text style={[styles.heading, { color: p.text }]}>{labels.title}</Text>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={p.textMuted} />
      </Pressable>
      {open && <AccessList ctx={{ base: base.replace(/\/+$/, ''), token }} />}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { padding: 20, justifyContent: 'center', flexGrow: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 32 },
  heading: { fontSize: 15, fontWeight: '700', flexShrink: 1, flexGrow: 1 },
  stack: { gap: 14 },
  box: { gap: 10, borderWidth: 1, borderRadius: 12, padding: 14 },
  action: {
    paddingHorizontal: 16,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
