import React, { useEffect, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Action } from '../components/Action';
import { colors, styles } from '../theme';
import { LiveTurn, isWorking, turnStatus } from './transcript';
import { Selection, selectionLabel } from './inference';
import type { Preview } from './stream';
import { Reply } from './Reply';
import { skillDraft, type Skill } from './skillProtocol';

function ReviewSkill({
  text,
  open,
  disabled,
}: Readonly<{
  text: string;
  open: (draft: Skill) => void;
  disabled: boolean;
}>) {
  const draft = React.useMemo(() => skillDraft(text), [text]);
  if (!draft) return null;
  return (
    <Action
      title="Review skill"
      disabled={disabled}
      onPress={() => open(draft)}
    />
  );
}

export function Conversation({
  agent,
  preview,
  host,
  turns,
  text,
  setText,
  pending,
  busy,
  send,
  refresh,
  earlier,
  hasEarlier,
  replyReady,
  notificationRequest,
  returnToCurrent,
  selection,
  openModels,
  openSkills,
  modelsAvailable,
  selectionValid,
  browserHandoff,
  terminalExcerpt,
  removeExcerpt,
}: Readonly<{
  agent: string;
  preview?: Preview;
  host: string;
  turns: readonly LiveTurn[];
  text: string;
  setText: (value: string) => void;
  pending: { id: string; text: string } | null;
  busy: boolean;
  send: () => void;
  refresh: () => void;
  earlier: () => void;
  hasEarlier: boolean;
  replyReady: boolean;
  notificationRequest: string | null;
  returnToCurrent: () => void;
  selection: Selection | null;
  openModels: () => void;
  openSkills?: (draft?: Skill) => void;
  modelsAvailable: boolean;
  selectionValid: boolean;
  browserHandoff?: React.ReactNode;
  terminalExcerpt?: { text: string };
  removeExcerpt?: () => void;
}>) {
  const history = useRef<ScrollView>(null),
    following = useRef(true);
  const [away, setAway] = useState(false),
    [searching, setSearching] = useState(false),
    [query, setQuery] = useState('');
  const [actionNotice, setActionNotice] = useState('');
  const working = turns.find(isWorking);
  // Keep the server's command intact while the owner edits the task.
  const skill =
    openSkills && !pending
      ? /^\/skill ([a-z0-9][a-z0-9-]{0,63}) /.exec(text)
      : null;
  const prefix = skill?.[0] ?? '';
  const message = text.slice(prefix.length);
  let composerHint = 'Draft kept while you move around the app.';
  if (working) {
    composerHint = 'Your next message will wait for this reply.';
  }
  if (pending) {
    composerHint = 'Message kept. Retry safely without sending it twice.';
  }
  const visible = turns.filter(turn =>
    `${turn.text}\n${turn.output ?? ''}`
      .toLocaleLowerCase()
      .includes(query.toLocaleLowerCase()),
  );
  function latest() {
    following.current = true;
    setAway(false);
    setQuery('');
    history.current?.scrollToEnd({ animated: false });
  }
  useEffect(() => {
    if (pending) {
      latest();
    }
  }, [pending]);
  function quote(turn: LiveTurn) {
    if (pending) {
      return;
    }
    const excerpt = (turn.output || turn.text)
      .slice(0, 1200)
      .split('\n')
      .map(line => `> ${line}`)
      .join('\n');
    const next = `${text}${text ? '\n\n' : ''}${excerpt}\n\n`;
    if (next.length > 16000) {
      setActionNotice(
        'Your draft is full. Shorten it before adding this quote.',
      );
      return;
    }
    setText(next);
    setActionNotice('Excerpt added to your draft.');
  }
  return (
    <View style={styles.grow}>
      <View style={local.toolbar}>
        <View style={styles.grow}>
          <Text accessibilityRole="header" style={local.title}>
            {agent || 'Your conversation'}
          </Text>
          <Text style={styles.small} numberOfLines={1} ellipsizeMode="middle">
            {host}
          </Text>
          {working && (
            <Text accessibilityLiveRegion="polite" style={styles.small}>
              {turnStatus(working.status)}
            </Text>
          )}
        </View>
        <Action
          title={searching ? 'Close search' : 'Search'}
          secondary
          onPress={() => {
            setSearching(!searching);
            setQuery('');
          }}
        />
      </View>
      {searching && (
        <View style={local.search}>
          <TextInput
            accessibilityLabel="Search loaded messages"
            placeholder="Search loaded messages"
            value={query}
            onChangeText={setQuery}
            style={styles.input}
          />
          <Text accessibilityLiveRegion="polite" style={styles.small}>
            {visible.length} matching exchanges
            {hasEarlier ? ' · load earlier messages to search more' : ''}
          </Text>
        </View>
      )}
      <ScrollView
        ref={history}
        testID="conversation-history"
        style={styles.grow}
        contentContainerStyle={local.history}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
        scrollEventThrottle={16}
        onScroll={({
          nativeEvent: { contentOffset, contentSize, layoutMeasurement },
        }) => {
          following.current =
            contentSize.height - contentOffset.y - layoutMeasurement.height <
            80;
          setAway(!following.current);
        }}
        onLayout={() => {
          if (following.current && !query) {
            history.current?.scrollToEnd({ animated: false });
          }
        }}
        onContentSizeChange={() => {
          if (following.current && !query) {
            history.current?.scrollToEnd({ animated: false });
          }
        }}
      >
        {notificationRequest && (
          <Action
            title="Back to current conversation"
            secondary
            onPress={returnToCurrent}
          />
        )}
        {replyReady && (
          <Text accessibilityLiveRegion="polite" style={styles.small}>
            A Radhouse reply is ready.
          </Text>
        )}
        {hasEarlier && (
          <Action
            title="Load earlier messages"
            secondary
            disabled={busy}
            onPress={() => {
              following.current = false;
              earlier();
            }}
          />
        )}
        {!turns.length && (
          <View style={styles.card}>
            <Text style={local.title}>A place to pick up your thoughts.</Text>
            <Text style={styles.body}>
              Ask a question, work through an idea, or continue something from
              the web.
            </Text>
            <Action
              title="Help me think through an idea"
              secondary
              onPress={() => setText('Help me think through an idea: ')}
            />
          </View>
        )}
        {visible.map(turn => (
          <View key={turn.request_id} style={local.exchange}>
            <View style={local.user}>
              <Text style={styles.eyebrow}>YOU</Text>
              <Text selectable style={styles.body}>
                {turn.text}
              </Text>
            </View>
            <View style={local.answer}>
              <View style={local.byline}>
                <Text style={styles.eyebrow}>{agent || 'RADHOUSE'}</Text>
                {preview?.id !== turn.request_id && (
                  <Text style={styles.small}>{turnStatus(turn.status)}</Text>
                )}
              </View>
              {turn.inference && (
                <Text style={styles.small}>
                  {selectionLabel(turn.inference)}
                </Text>
              )}
              {preview?.id === turn.request_id && isWorking(turn) && !query ? (
                <View style={local.streaming}>
                  <Text accessibilityLiveRegion="polite" style={local.activity}>
                    {preview.activity}
                  </Text>
                  {!!preview.note && (
                    <Text style={styles.subtitle}>{preview.note}</Text>
                  )}
                  {!!preview.text && (
                    <Text testID="live-reply" style={styles.body}>
                      {preview.text}
                    </Text>
                  )}
                </View>
              ) : turn.output ? (
                <Reply text={turn.output} />
              ) : (
                <Text style={styles.subtitle}>
                  {isWorking(turn)
                    ? 'You can leave and return while your reply is prepared.'
                    : 'No answer was returned. Your message is saved.'}
                </Text>
              )}
              {openSkills && turn.status === 'completed' && !!turn.output && (
                <ReviewSkill
                  text={turn.output}
                  open={openSkills}
                  disabled={busy || Boolean(pending)}
                />
              )}
              {turn.output && (
                <View style={local.actions}>
                  <Action
                    title="Quote reply"
                    secondary
                    disabled={Boolean(pending) || text.length > 14000}
                    onPress={() => quote(turn)}
                  />
                  <Action
                    title="Share reply"
                    secondary
                    onPress={() => {
                      Share.share({ message: turn.output ?? '' }).catch(() =>
                        setActionNotice(
                          'Sharing could not be opened. Select the text to copy it.',
                        ),
                      );
                    }}
                  />
                </View>
              )}
            </View>
          </View>
        ))}
        <Action
          title="Refresh conversation"
          secondary
          disabled={busy}
          onPress={refresh}
        />
      </ScrollView>
      {away && (
        <View style={local.latest}>
          <Action
            title={replyReady ? 'New reply · Latest message' : 'Latest message'}
            onPress={latest}
          />
        </View>
      )}
      <View testID="conversation-composer" style={local.composer}>
        {browserHandoff}
        {terminalExcerpt && (
          <View style={styles.row}>
            <View style={styles.grow}>
              <Text style={styles.body}>Terminal excerpt</Text>
              <Text numberOfLines={2} style={styles.small}>
                {terminalExcerpt.text}
              </Text>
            </View>
            {!pending && removeExcerpt && (
              <Action
                title="Remove excerpt"
                secondary
                disabled={busy}
                onPress={removeExcerpt}
              />
            )}
          </View>
        )}
        {actionNotice ? (
          <Text accessibilityLiveRegion="polite" style={styles.small}>
            {actionNotice}
          </Text>
        ) : null}
        {(modelsAvailable || openSkills) && (
          <View style={styles.spread}>
            {modelsAvailable && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Choose model and thinking"
                accessibilityValue={{ text: selectionLabel(selection) }}
                disabled={Boolean(pending) || busy}
                onPress={openModels}
                style={[local.model, styles.grow]}
              >
                <Text style={styles.small}>{selectionLabel(selection)} ▾</Text>
              </Pressable>
            )}
            {openSkills && (
              <Pressable
                accessibilityRole="button"
                disabled={Boolean(pending) || busy}
                accessibilityState={{ disabled: Boolean(pending) || busy }}
                style={local.skills}
                onPress={() => openSkills()}
              >
                <Text style={local.skillsText}>Skills</Text>
              </Pressable>
            )}
          </View>
        )}
        {skill && (
          <View style={local.attached}>
            <Text style={[local.skillsText, styles.grow]} numberOfLines={2}>
              Skill · {skill[1]}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Remove skill"
              disabled={busy}
              style={local.remove}
              onPress={() => setText(message)}
            >
              <Text style={local.skillsText}>Remove</Text>
            </Pressable>
          </View>
        )}
        {!selectionValid && (
          <Text accessibilityRole="alert" style={styles.small}>
            Your selected model is unavailable. Choose another model or Default.
          </Text>
        )}
        <TextInput
          accessibilityLabel="Message Radhouse"
          value={pending?.text ?? message}
          editable={!pending}
          onChangeText={value => setText(prefix + value)}
          multiline
          maxLength={16000 - prefix.length}
          style={[styles.input, local.input]}
          placeholder={
            skill ? 'What should this skill help with?' : 'What’s on your mind?'
          }
        />
        <View style={local.footer}>
          <Text style={[styles.small, styles.grow]}>{composerHint}</Text>
          <Action
            title={pending ? 'Retry same message' : 'Send message'}
            disabled={
              busy ||
              !(pending || message.trim()) ||
              (!pending && !selectionValid)
            }
            onPress={send}
          />
        </View>
      </View>
    </View>
  );
}
const local = StyleSheet.create({
  attached: {
    ...styles.row,
    backgroundColor: colors.soft,
    paddingLeft: 14,
    borderRadius: 14,
  },
  remove: { minHeight: 44, paddingHorizontal: 14, justifyContent: 'center' },
  streaming: { gap: 6 },
  activity: { fontSize: 13, fontWeight: '600', color: colors.ink },
  toolbar: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  title: { fontSize: 21, fontWeight: '600', color: colors.ink },
  search: { paddingHorizontal: 16, gap: 4 },
  history: { padding: 16, gap: 24 },
  exchange: { gap: 18 },
  user: {
    alignSelf: 'flex-end',
    maxWidth: '94%',
    padding: 16,
    borderRadius: 18,
    borderBottomRightRadius: 4,
    backgroundColor: colors.soft,
    gap: 6,
  },
  answer: { gap: 12, paddingHorizontal: 4 },
  byline: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  latest: { alignItems: 'center', padding: 6 },
  composer: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 6,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    backgroundColor: colors.paper,
  },
  input: { maxHeight: 140, textAlignVertical: 'top', minHeight: 52 },
  skills: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 14,
    backgroundColor: colors.soft,
    borderRadius: 14,
  },
  skillsText: { fontSize: 15, color: colors.ink, fontWeight: '600' },
  model: { minHeight: 44, justifyContent: 'center' },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
