import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { WebView } from 'react-native-webview';
import { decodeUTF8 } from 'tweetnacl-util';
import { Action } from '../components/Action';
import { colors, styles } from '../theme';
import type { SessionClient } from '../auth/client';
import { object } from '../auth/transfer';
import { Excerpt, grid, check } from './protocol';
import { Phase, TerminalSession, Fence } from './session';
import { source } from './renderer';

const keys = [
  ['Esc', 'Escape', '\x1b'],
  ['Tab', 'Tab', '\t'],
  ['Ctrl', 'Control', 'ctrl'],
  ['←', 'Left arrow', '\x1b[D'],
  ['↓', 'Down arrow', '\x1b[B'],
  ['↑', 'Up arrow', '\x1b[A'],
  ['→', 'Right arrow', '\x1b[C'],
];
type Props = {
  client: SessionClient;
  fence: Fence;
  keyboard: boolean;
  expired: () => void;
  attach: (value: Excerpt) => void;
  canAttach: boolean;
};
function Button({
  title,
  press,
  label = title,
  selected = false,
  primary = false,
  disabled = false,
}: Readonly<{
  title: string;
  press: () => void;
  label?: string;
  selected?: boolean;
  primary?: boolean;
  disabled?: boolean;
}>) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={press}
      style={({ pressed }) => [
        local.button,
        (title === 'Close' || title === 'Reconnect') && local.compact,
        primary && local.primary,
        selected && local.chosen,
        (pressed || disabled) && styles.disabled,
      ]}
    >
      <Text style={[local.key, (primary || selected) && local.dark]}>
        {title}
      </Text>
    </Pressable>
  );
}

export function TerminalScreen({
  client,
  fence,
  keyboard,
  expired,
  attach,
  canAttach,
}: Readonly<Props>) {
  const web = useRef<WebView<object>>(null);
  const ready = useRef(false);
  const alive = useRef(false);
  const sharing = useRef(false);
  const [phase, setPhase] = useState<Phase>('checking');
  const [ctrl, setCtrl] = useState(false);
  const [review, setReview] = useState<Excerpt | null>(null);
  const [paste, setPaste] = useState('');
  const [error, setError] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [renderer, setRenderer] = useState(0);
  const queued = useRef<string[]>([]);
  function post(type: string, data: object = {}) {
    const value = JSON.stringify({ type, ...data });
    if (!ready.current) queued.current.push(value);
    else web.current?.postMessage(value);
  }
  const [session] = useState(
    () =>
      new TerminalSession(client, fence, {
        phase: p => {
          if (p === 'checking' || p === 'closed' || p === 'offline') {
            queued.current = [];
            ready.current = false;
            sharing.current = false;
            setWaiting(false);
            setReview(null);
            setPaste('');
            setCtrl(false);
            setError('');
            setRenderer(n => n + 1);
          }
          setPhase(p);
        },
        output: (bytes, truncated) => post('output', { bytes, truncated }),
        expired,
      }),
  );
  useEffect(() => {
    alive.current = true;
    session.connect();
    return () => {
      alive.current = false;
      session.dispose();
    };
  }, [session]);
  const live = phase === 'open';
  const visible = live || phase === 'exited' || phase === 'uncertain';
  useEffect(() => {
    if (visible && ready.current)
      web.current?.postMessage(
        JSON.stringify({ type: 'enabled', value: live }),
      );
  }, [visible, live]);
  useEffect(() => {
    if (ready.current)
      web.current?.postMessage(
        JSON.stringify({ type: 'keyboard', value: keyboard }),
      );
  }, [keyboard]);
  function failed() {
    session.dispose();
    setPhase('offline');
  }
  function confirmClose() {
    Alert.alert(
      'Close terminal?',
      'This ends the shell and stops its running work. Switch tabs to leave it open.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Close terminal',
          style: 'destructive',
          onPress: () => session.close(),
        },
      ],
    );
  }
  function share() {
    if (sharing.current) return;
    setError('');
    setWaiting(true);
    sharing.current = true;
    post('blur');
    post('capture');
  }
  async function message(raw: string) {
    if (!alive.current || !visible) return;
    try {
      check(raw.length <= 400000);
      const data = object(JSON.parse(raw));
      switch (data.type) {
        case 'ready':
          if (ready.current) return;
          ready.current = true;
          post('enabled', { value: live });
          post('keyboard', { value: keyboard });
          for (const value of queued.current) web.current?.postMessage(value);
          queued.current = [];
          return;
        case 'grid':
          return session.resize(grid(data));
        case 'ctrl':
          setCtrl(data.value === true);
          return;
        case 'input':
          if (
            live &&
            !paste &&
            !review &&
            !sharing.current &&
            typeof data.text === 'string'
          )
            session.input(data.text);
          return;
        case 'paste':
          if (!live || paste || review) return;
          check(
            typeof data.text === 'string' &&
              decodeUTF8(data.text).length <= 65536,
          );
          post('blur');
          setPaste(data.text);
          return;
        case 'tooLarge':
          setError('Paste up to 64 KiB at once.');
          return;
        case 'selection':
          if (!sharing.current) return;
          sharing.current = false;
          try {
            const context = await session.review(data);
            if (alive.current) setReview(context);
          } finally {
            if (alive.current) setWaiting(false);
          }
          return;
      }
    } catch {
      if (alive.current)
        setError(
          'Could not prepare that excerpt. Select a few lines and try again.',
        );
    }
  }
  const host = client.server.origin.slice(8);
  if (!visible)
    return (
      <View style={local.landing}>
        <Text style={styles.eyebrow}>TERMINAL</Text>
        <Text style={styles.title}>
          {phase === 'offline'
            ? 'Connection interrupted'
            : phase === 'checking'
            ? 'Checking terminal…'
            : 'Open a shell'}
        </Text>
        <Text style={styles.body}>{host}</Text>
        {phase === 'offline' && (
          <>
            <Text style={styles.subtitle}>
              Check the session before continuing. Unconfirmed input won’t be
              sent again.
            </Text>
            <Action title="Check session" onPress={() => session.connect()} />
          </>
        )}
        {phase === 'closed' && (
          <>
            <Text style={styles.subtitle}>
              Commands run on your agent’s virtual machine. Switching tabs
              leaves your shell open. Share only the output you choose with
              Chat.
            </Text>
            <Action
              title="Open terminal"
              onPress={() => session.connect(true)}
            />
          </>
        )}
      </View>
    );
  return (
    <View style={local.shell}>
      <View style={local.header}>
        <View style={styles.grow}>
          <Text style={local.title}>
            {live
              ? 'Terminal'
              : phase === 'exited'
              ? 'Shell exited'
              : 'Input paused'}
          </Text>
          <Text numberOfLines={1} style={local.status}>
            {host}
          </Text>
        </View>
        {phase === 'uncertain' && (
          <Button title="Reconnect" press={() => session.connect(true)} />
        )}
        <Button title="Close" label="Close terminal" press={confirmClose} />
      </View>
      {phase === 'uncertain' && (
        <Text style={local.warning}>
          Input was not confirmed. Check the output before reconnecting. Nothing
          will be replayed.
        </Text>
      )}
      {!!error && (
        <Text accessibilityRole="alert" style={local.warning}>
          {error}
        </Text>
      )}
      <View style={styles.grow}>
        <WebView<object>
          key={renderer}
          ref={web}
          source={source}
          style={local.web}
          testID="terminal-renderer"
          originWhitelist={['*']}
          onShouldStartLoadWithRequest={req => req.url === 'about:blank'}
          onMessage={event => message(event.nativeEvent.data)}
          onError={failed}
          onContentProcessDidTerminate={failed}
          onRenderProcessGone={failed}
          sharedCookiesEnabled={false}
          cacheEnabled={false}
          thirdPartyCookiesEnabled={false}
          allowFileAccess={false}
          allowFileAccessFromFileURLs={false}
          allowUniversalAccessFromFileURLs={false}
          domStorageEnabled={false}
          mixedContentMode="never"
          javaScriptCanOpenWindowsAutomatically={false}
          hideKeyboardAccessoryView
          automaticallyAdjustContentInsets={false}
          scrollEnabled={false}
          bounces={false}
          allowsLinkPreview={false}
          dataDetectorTypes="none"
          setSupportMultipleWindows
        />
        <View style={[local.share, live && local.split]}>
          <Button
            primary
            title={waiting ? 'Preparing…' : 'Share with chat'}
            disabled={waiting || !canAttach}
            press={share}
          />
        </View>
      </View>
      {live && (
        <View style={local.row}>
          {keys.map(([title, label, key]) => (
            <Button
              key={label}
              title={title}
              label={label}
              selected={key === 'ctrl' && ctrl}
              press={() => post('key', { text: key })}
            />
          ))}
        </View>
      )}
      {!canAttach && (
        <Text style={local.warning}>
          Finish the pending message or remove its excerpt in Chat first.
        </Text>
      )}
      <Modal
        visible={!!review || !!paste}
        animationType="slide"
        transparent
        onRequestClose={() => {
          setReview(null);
          setPaste('');
        }}
      >
        <View style={local.scrim}>
          <View style={local.sheet}>
            <Text style={local.heading}>
              {review ? 'Review terminal output' : 'Review paste'}
            </Text>
            <Text style={styles.body}>
              {review
                ? 'Check for private details. This excerpt will be attached to your next draft.'
                : 'Line breaks or control characters can execute commands immediately.'}
            </Text>
            {review?.truncated && (
              <Text style={styles.small}>Some earlier output was omitted.</Text>
            )}
            <ScrollView style={local.excerpt}>
              <Text selectable style={local.code}>
                {review?.text ?? paste}
              </Text>
            </ScrollView>
            <Action
              title={review ? 'Add to draft' : 'Paste into terminal'}
              onPress={() => {
                if (review) attach(review);
                else if (live) post('paste', { text: paste });
                setReview(null);
                setPaste('');
              }}
            />
            <Action
              title="Cancel"
              secondary
              onPress={() => {
                setReview(null);
                setPaste('');
              }}
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}
const local = StyleSheet.create({
  landing: { padding: 24, gap: 16, flex: 1, justifyContent: 'center' },
  shell: { flex: 1, backgroundColor: '#17231e', paddingBottom: 6 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#203b31',
    paddingHorizontal: 14,
    paddingVertical: 6,
    gap: 6,
  },
  title: { color: colors.paper, fontWeight: '700', fontSize: 17 },
  status: { color: '#c7d9cf', fontSize: 12, marginTop: 3 },
  warning: {
    color: '#f2cd8f',
    paddingVertical: 6,
    paddingHorizontal: 12,
    fontSize: 13,
  },
  web: { flex: 1, backgroundColor: '#17231e' },
  row: { flexDirection: 'row', gap: 4, paddingTop: 5, paddingHorizontal: 6 },
  button: {
    flexGrow: 1,
    minWidth: 36,
    minHeight: 44,
    backgroundColor: '#31483e',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    paddingHorizontal: 4,
  },
  compact: { flexGrow: 0, paddingHorizontal: 16 },
  share: { position: 'absolute', bottom: 0, right: 6, left: 6 },
  split: { left: '50%', paddingLeft: 2 },
  primary: { backgroundColor: colors.soft },
  chosen: { backgroundColor: colors.accent },
  key: { fontSize: 15, fontWeight: '600', color: colors.paper },
  dark: { color: colors.ink },
  scrim: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#0008' },
  sheet: {
    padding: 20,
    paddingBottom: 36,
    backgroundColor: colors.paper,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    gap: 12,
    maxHeight: '90%',
  },
  heading: { fontWeight: '700', fontSize: 20, color: colors.ink },
  excerpt: { backgroundColor: '#17231e', borderRadius: 12, flexShrink: 1 },
  code: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 14,
    color: colors.paper,
    padding: 12,
  },
});
