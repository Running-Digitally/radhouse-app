import React, { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { SessionClient } from '../auth/client';
import { SessionError } from '../auth/types';
import { Action } from '../components/Action';
import { colors, styles } from '../theme';
import {
  emptySkill,
  prepareSkill,
  SkillError,
  skillErrors,
  withSkill,
  type SkillInfo,
  type SkillPanel,
} from './skillProtocol';

export function Skills({
  client,
  username,
  panel,
  change,
  expired,
  text,
  apply,
}: Readonly<{
  client: SessionClient;
  username: string;
  panel: SkillPanel;
  change: (value?: SkillPanel) => void;
  expired: () => void;
  text: string;
  apply: (value: string) => void;
}>) {
  const insets = useSafeAreaInsets();
  const [items, setItems] = useState<SkillInfo[]>(),
    [attempt, reload] = useState(0);
  const [notice, setNotice] = useState(''),
    [saving, setSaving] = useState(false);
  const [password, setPassword] = useState(''),
    [code, setCode] = useState('');
  const mounted = useRef(true),
    lock = useRef(false);
  const scroll = useRef<ScrollView>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (panel.page !== 'list') return;
    let current = true;
    setItems(undefined);
    setNotice('');
    client
      .skills()
      .then(rows => {
        if (current) setItems(rows);
      })
      .catch(error => {
        if (!current) return;
        if (error instanceof SessionError && error.kind === 'expired')
          expired();
        else
          setNotice(
            'Couldn’t load your skills. Check your connection and try again.',
          );
      });
    return () => {
      current = false;
    };
  }, [client, expired, panel.page, attempt]);
  const edit = panel.page === 'edit' ? panel : undefined;
  const confirm = edit?.confirm === true;
  function show(next?: SkillPanel) {
    setPassword('');
    setCode('');
    setNotice('');
    change(next);
    scroll.current?.scrollTo({ y: 0, animated: false });
  }
  function insertSkill(name: string) {
    const message = withSkill(name, text);
    if (message === null) {
      setNotice('Your draft is full. Shorten it before adding this skill.');
      scroll.current?.scrollTo({ y: 0, animated: false });
      return;
    }
    apply(message);
    show();
  }
  function update(key: keyof typeof emptySkill, value: string) {
    if (!edit || lock.current) return;
    setNotice('');
    change({ ...edit, draft: { ...edit.draft, [key]: value } });
  }
  async function save(biometric = false) {
    if (!edit || lock.current) return;
    lock.current = true;
    setSaving(true);
    setNotice('');
    try {
      const item = prepareSkill(edit.draft);
      if (confirm) {
        setPassword('');
        setCode('');
        if (biometric) await client.verifySkillBiometrics();
        else await client.confirmSkillOwner(username, password, code);
        if (!mounted.current) return;
      }
      const name = await client.saveSkill(item);
      if (mounted.current) show({ page: 'saved', name });
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof SessionError && error.kind === 'expired') {
        expired();
        return;
      }
      if (
        error instanceof SkillError &&
        error.reason === 'reauthentication_required'
      ) {
        show({ ...edit, confirm: true });
        return;
      }
      if (biometric && error instanceof SessionError) {
        setNotice(
          'Couldn’t verify this device. Try again or use your password.',
        );
        return;
      }
      if (error instanceof SessionError && error.kind === 'credentials') {
        setNotice(
          'Check your password and enter a fresh authenticator code if required.',
        );
        return;
      }
      if (confirm) change({ ...edit, confirm: false });
      setNotice(
        error instanceof SkillError
          ? error.message
          : skillErrors.skill_unverified,
      );
      scroll.current?.scrollTo({ y: 0, animated: false });
    } finally {
      lock.current = false;
      if (mounted.current) setSaving(false);
    }
  }
  const title =
    panel.page === 'list'
      ? 'Skills'
      : panel.page === 'saved'
      ? 'Skill saved'
      : confirm
      ? 'Confirm your identity'
      : panel.review
      ? 'Review skill'
      : 'New skill';
  return (
    <Modal
      visible
      animationType="slide"
      onRequestClose={() => {
        if (!lock.current) show();
      }}
    >
      <View
        style={[
          styles.screen,
          {
            paddingTop: insets.top,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left,
            paddingRight: insets.right,
          },
        ]}
      >
        <KeyboardAvoidingView
          style={styles.grow}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={local.header}>
            <View style={styles.grow}>
              <Text accessibilityRole="header" style={local.heading}>
                {title}
              </Text>
              <Text
                numberOfLines={1}
                ellipsizeMode="middle"
                style={styles.small}
              >
                {client.server.origin.slice(8)}
              </Text>
            </View>
            <Action
              secondary
              title={edit ? 'Cancel' : 'Done'}
              disabled={saving}
              onPress={() => show()}
            />
          </View>
          <ScrollView
            ref={scroll}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerStyle={local.page}
          >
            {!!notice && (
              <Text
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
                style={local.notice}
              >
                {notice}
              </Text>
            )}
            {panel.page === 'list' && (
              <>
                <Text style={styles.body}>
                  {items?.length
                    ? 'Choose a skill for your next message. You can change or remove it before sending.'
                    : 'Ask your agent to draft a skill in Chat, or write your own here.'}
                </Text>
                <Action
                  title="New skill"
                  onPress={() =>
                    show({ page: 'edit', draft: emptySkill, review: false })
                  }
                />
                {!items &&
                  (notice ? (
                    <Action
                      title="Try again"
                      secondary
                      onPress={() => reload(attempt + 1)}
                    />
                  ) : (
                    <Text style={styles.subtitle}>Checking saved skills…</Text>
                  ))}
                {items?.map(item => (
                  <Pressable
                    key={item.name}
                    accessibilityRole="button"
                    accessibilityLabel={'Use ' + item.name}
                    accessibilityHint={item.description}
                    style={local.item}
                    onPress={() => insertSkill(item.name)}
                  >
                    <View style={styles.grow}>
                      <Text style={local.name}>{item.name}</Text>
                      <Text style={styles.body}>{item.description}</Text>
                    </View>
                    <Text style={local.use}>Use</Text>
                  </Pressable>
                ))}
              </>
            )}
            {panel.page === 'saved' && (
              <>
                <View style={styles.card}>
                  <Text style={local.name}>{panel.name}</Text>
                  <Text style={styles.body}>
                    Available in Skills on this phone and in your web workspace.
                  </Text>
                </View>
                <Action
                  title="Use in chat"
                  onPress={() => insertSkill(panel.name)}
                />
              </>
            )}
            {edit && !confirm && (
              <>
                <Text style={styles.body}>
                  Check the instructions for secrets or unwanted actions. Saving
                  adds a reusable skill to this workspace without granting new
                  tools.
                </Text>
                <View style={local.field}>
                  <Text style={local.name}>Name</Text>
                  <TextInput
                    accessibilityLabel="Skill name"
                    placeholder="research-brief"
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!saving}
                    style={styles.input}
                    value={edit.draft.name}
                    onChangeText={s => update('name', s)}
                  />
                  <Text style={styles.small}>
                    Use up to 64 lowercase letters, digits and hyphens. Start
                    with a letter or digit.
                  </Text>
                </View>
                <View style={local.field}>
                  <Text style={local.name}>When to use it</Text>
                  <TextInput
                    accessibilityLabel="When to use it"
                    placeholder="Compare sources for a research question"
                    editable={!saving}
                    multiline
                    style={styles.input}
                    value={edit.draft.description}
                    onChangeText={s => update('description', s)}
                  />
                  <Text style={styles.small}>
                    {[...edit.draft.description].length} / 60 characters
                  </Text>
                </View>
                <View style={local.field}>
                  <Text style={local.name}>Instructions</Text>
                  <TextInput
                    accessibilityLabel="Skill instructions"
                    editable={!saving}
                    placeholder="Describe the steps your agent should follow."
                    multiline
                    style={[styles.input, local.steps]}
                    value={edit.draft.instructions}
                    onChangeText={s => update('instructions', s)}
                  />
                  <Text style={styles.small}>
                    One Markdown document, up to 24 KB including the name and
                    purpose.
                  </Text>
                </View>
              </>
            )}
            {edit && confirm && (
              <>
                <Text style={styles.body}>
                  Confirm your Radhouse sign-in to save {edit.draft.name.trim()}
                  .
                </Text>
                {client.biometricsEnabled && (
                  <Action
                    title="Verify with biometrics and save"
                    disabled={saving}
                    onPress={() => save(true)}
                  />
                )}
                <TextInput
                  accessibilityLabel="Owner password"
                  placeholder="Owner password"
                  autoComplete="current-password"
                  autoCapitalize="none"
                  secureTextEntry
                  editable={!saving}
                  value={password}
                  onChangeText={setPassword}
                  style={styles.input}
                />
                <TextInput
                  accessibilityLabel="Authenticator code"
                  placeholder="Six-digit code if required"
                  autoComplete="one-time-code"
                  keyboardType="number-pad"
                  maxLength={6}
                  editable={!saving}
                  value={code}
                  onChangeText={setCode}
                  style={styles.input}
                />
                <Action
                  title="Back to review"
                  secondary
                  disabled={saving}
                  onPress={() => show({ ...edit, confirm: false })}
                />
              </>
            )}
          </ScrollView>
          {edit && (
            <View style={local.footer}>
              <Action
                title={
                  saving
                    ? 'Checking…'
                    : confirm
                    ? 'Confirm and save'
                    : 'Save skill'
                }
                disabled={
                  saving ||
                  (confirm
                    ? !password || (!!code && !/^\d{6}$/.test(code))
                    : !edit.draft.name.trim() ||
                      !edit.draft.description.trim() ||
                      !edit.draft.instructions.trim())
                }
                onPress={() => save()}
              />
            </View>
          )}
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}
const local = StyleSheet.create({
  header: {
    ...styles.spread,
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  heading: { color: colors.ink, fontSize: 24, fontWeight: '600' },
  page: { padding: 20, gap: 18 },
  name: { fontSize: 17, fontWeight: '600', color: colors.ink },
  field: { gap: 6 },
  steps: { minHeight: 160, maxHeight: 320, textAlignVertical: 'top' },
  notice: {
    ...styles.body,
    backgroundColor: colors.soft,
    borderRadius: 12,
    padding: 14,
  },
  item: {
    ...styles.card,
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
  },
  use: {
    color: colors.ink,
    backgroundColor: colors.soft,
    padding: 12,
    borderRadius: 12,
    fontWeight: '600',
  },
  footer: { padding: 16, borderTopWidth: 1, borderTopColor: colors.line },
});
