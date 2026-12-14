import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  Keyboard,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SignInSettings } from './SignInSettings';
import { SessionClient } from '../auth/client';
import { SessionError, SessionInfo } from '../auth/types';
import {
  NotificationConnection,
  NotificationState,
} from '../notifications/connection';
import { object } from '../auth/transfer';
import { TabBar } from '../components/TabBar';
import { TerminalScreen } from '../terminal/TerminalScreen';
import type { Excerpt } from '../terminal/protocol';
import type { Fence } from '../terminal/session';
import {
  BrowserHandoff,
  BrowserHandoffHint,
  NativeBrowser,
} from '../browser/NativeBrowser';
import { Action } from '../components/Action';
import { Commitments } from '../components/Commitments';
import { colors, styles } from '../theme';
import { useLiveReply } from '../chat/useLiveReply';
import { Conversation } from '../chat/Conversation';
import { Skills } from '../chat/Skills';
import type { SkillPanel } from '../chat/skillProtocol';
import { ModelPicker } from '../chat/ModelPicker';
import {
  Catalog,
  Selection,
  readCatalog,
  selectionAvailable,
} from '../chat/inference';
import { LiveTurn, readTurns, mergeTurns, isWorking } from '../chat/transcript';
export { readTurns } from '../chat/transcript';
import { Destination } from '../workspace';

export function confirmRemoval(remove: () => void) {
  Alert.alert(
    'Remove saved server?',
    'This signs you out and clears this phone’s connection. Your workspace stays on the server.',
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: remove },
    ],
  );
}

type ExitAction = 'change' | 'remove';
type LiveFile = { id: string; name: string; kind: string };
const browserStyles = StyleSheet.create({ hidden: { display: 'none' } });
function browserDestination(
  destination: Destination,
  commitmentsOpen: boolean,
) {
  return (
    destination === 'Browser' || (destination === 'Chat' && !commitmentsOpen)
  );
}
function readFiles(value: unknown): LiveFile[] {
  if (!Array.isArray(value) || value.length > 100) {
    throw new SessionError('invalid');
  }
  return value.map(item => {
    const file = object(item);
    if (
      typeof file.id !== 'string' ||
      typeof file.name !== 'string' ||
      typeof file.kind !== 'string'
    ) {
      throw new SessionError('invalid');
    }
    return { id: file.id, name: file.name, kind: file.kind };
  });
}
function failure(error: unknown): string {
  if (error instanceof SessionError) {
    switch (error.kind) {
      case 'gateway':
        return 'The server redirected or blocked the check. Use its final HTTPS address or enable Cloudflare Access.';
      case 'incompatible':
        return 'This address did not return a ready Radhouse workspace. Check the server address and access settings.';
      case 'setup':
        return 'Finish Radhouse setup in your web browser, then try again.';
      case 'origin':
        return 'This address is not allowed for sign-in. Check the origin configured on your Radhouse server.';
      case 'skill':
        return 'This skill is unavailable. Choose a saved skill or remove this one from your draft.';
      case 'excerpt':
        return 'The terminal excerpt was rejected. Your draft is restored. Remove the excerpt or reconnect to Terminal.';
      case 'expired':
        return 'Your sign-in expired. Reconnect to continue your conversation.';
      case 'connection':
        return 'Couldn’t reach this server securely. Check the address, your Wi-Fi or VPN, and the server’s HTTPS certificate.';
      case 'locked':
        return 'Your saved sign-in is locked. Try biometrics again or sign in with your password.';
      case 'storage':
        return 'Couldn’t update secure storage. Unlock your phone and retry.';
    }
  }
  if (error instanceof SessionError && error.admissionRejected) {
    return 'The model settings were not accepted. Your draft is restored. Choose another model or Default and send again.';
  }
  if (error instanceof SessionError && error.kind === 'credentials') {
    return 'Check your username, password and current six-digit code if required.';
  }
  if (error instanceof SessionError && error.kind === 'pending') {
    return 'Browser sign-in timed out. Start again when you are ready.';
  }
  if (error instanceof SessionError && error.kind === 'conflict') {
    return 'Radhouse reported a workspace conflict. Your message is kept for retry.';
  }
  return 'Connection could not be confirmed. Retry when you are connected.';
}

const notificationDescriptions: Record<NotificationState, string> = {
  on: 'Reply notifications are enabled on this device.',
  unavailable: 'Reply notifications are not available on this connection yet.',
  error: 'Notification setup could not be confirmed. Retry when connected.',
  loading: 'Get a private notification when your reply is ready.',
  off: 'Get a private notification when your reply is ready.',
};
function refreshPath(destination: Destination, request: string | null) {
  if (destination === 'Library') {
    return '/chat/library';
  }
  return request ? '/chat/messages/' + request : '/chat/reply';
}

export function Connected({
  client,
  leave,
  notifications,
  saved = false,
}: Readonly<{
  client: SessionClient;
  saved?: boolean;
  leave: (action?: ExitAction) => void;
  notifications?: NotificationConnection;
}>) {
  const { origin, access } = client.server;
  const [remembered, setRemembered] = useState(saved);
  const form = useRef<ScrollView>(null);
  const [step, setStep] = useState<
    'restore' | 'access' | 'local' | 'workspace'
  >('restore');
  const [info, setInfo] = useState<SessionInfo | null>(null);
  const [destination, setDestination] = useState<Destination>('Chat');
  const browserTab = client.workspaceTab;
  const [agent, setAgent] = useState('');
  useEffect(() => {
    setAgent('');
    if (step !== 'workspace') return;
    let current = true;
    // Use only the presentation name. Profile availability must never block chat.
    client
      .read('/chat/agent-profile')
      .then(profile => {
        const name = profile.name;
        if (
          current &&
          profile.schema === 'radhouse.agent-profile.v1' &&
          typeof name === 'string' &&
          name.length <= 32 &&
          !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)
        )
          setAgent(name.trim());
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [client, step]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [text, setText] = useState('');
  const [turns, setTurns] = useState<LiveTurn[]>([]);
  const [files, setFiles] = useState<LiveFile[]>([]);
  const fence = useRef<Fence>({});
  const [context, setContext] = useState<Excerpt>();
  const [pending, setPending] = useState<{
    id: string;
    text: string;
    inference: Selection | null;
    context?: Excerpt;
  } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (error) form.current?.scrollTo({ y: 0, animated: false });
  }, [error]);
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notificationState, setNotificationState] =
    useState<NotificationState>('unavailable');
  const [notificationRequest, setNotificationRequest] = useState<string | null>(
    null,
  );
  const [replyReady, setReplyReady] = useState(false);
  const [suggestionReady, setSuggestionReady] = useState(false);
  const [commitmentsOpen, setCommitmentsOpen] = useState(false);
  const [commitmentFocus, setCommitmentFocus] = useState<string | null>(null);
  const [active, setActive] = useState(AppState.currentState === 'active');
  const [locked, setLocked] = useState(false);
  const backgrounded = useRef<number | undefined>(undefined);
  const [unlockLabel, setUnlockLabel] = useState('biometrics');
  const busyRef = useRef(false);
  const pollingRef = useRef(false);
  const refreshVersion = useRef(0);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [skillPanel, setSkillPanel] = useState<SkillPanel>();
  const [modelsOpen, setModelsOpen] = useState(false);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelError, setModelError] = useState('');
  const [olderBefore, setOlderBefore] = useState<number | null>(null);
  const modelVersion = useRef(0);
  const historyInitialized = useRef(false);
  const latestWindow = useRef<LiveTurn[]>([]);
  const retainedTurns = useRef<LiveTurn[]>([]);
  const activeRefreshOffset = useRef(0);
  const generation = useRef(0);
  const activeRef = useRef(active);
  const signingOut = useRef(false);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [browserHandoff, setBrowserHandoff] = useState<BrowserHandoff | null>(
    null,
  );
  useEffect(() => {
    retainedTurns.current = turns;
  }, [turns]);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () =>
      setKeyboardVisible(true),
    );
    const hide = Keyboard.addListener('keyboardDidHide', () =>
      setKeyboardVisible(false),
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  const expireSession = useCallback(async () => {
    generation.current++;
    refreshVersion.current++;
    busyRef.current = false;
    pollingRef.current = false;
    setBusy(false);
    setVerified(false);
    setInfo(null);
    fence.current = {};
    setContext(undefined);
    setDestination('Chat');
    setTurns([]);
    retainedTurns.current = [];
    setFiles([]);
    setPending(null);
    setNotificationRequest(null);
    setReplyReady(false);
    setText('');
    setSelection(null);
    setCatalog(null);
    setModelsOpen(false);
    setSkillPanel(undefined);
    setModelsLoading(false);
    setOlderBefore(null);
    historyInitialized.current = false;
    latestWindow.current = [];
    modelVersion.current++;
    setPassword('');
    setCode('');
    setUsername('');
    setBrowserHandoff(null);
    setCommitmentsOpen(false);
    setCommitmentFocus(null);
    setSuggestionReady(false);
    setStep(client.server.access ? 'access' : 'restore');
    await Promise.all([
      client.logout().catch(() => undefined),
      notifications?.disable().catch(() => undefined),
    ]);
  }, [client, notifications]);
  const run = useCallback(
    async (action: () => Promise<void>, quiet = false) => {
      if (busyRef.current || (quiet && pollingRef.current)) {
        return;
      }
      const epoch = generation.current;
      if (quiet) {
        pollingRef.current = true;
      } else {
        // An explicit action takes priority over an older background read.
        refreshVersion.current++;
        busyRef.current = true;
        setBusy(true);
        setError('');
      }
      try {
        await action();
      } catch (error_) {
        if (epoch === generation.current) {
          setError(failure(error_));
          if (error_ instanceof SessionError && error_.kind === 'storage') {
            setStep(client.server.access ? 'access' : 'restore');
          }
          if (error_ instanceof SessionError && error_.kind === 'expired') {
            await expireSession();
          }
        }
      } finally {
        if (epoch === generation.current) {
          if (quiet) {
            pollingRef.current = false;
          } else {
            busyRef.current = false;
            setBusy(false);
          }
        }
      }
    },
    [client, expireSession],
  );
  const restore = useCallback(
    async (epoch: number, unlock = false) => {
      let session;
      try {
        session = await client.restore(unlock);
      } catch (reason) {
        if (reason instanceof SessionError && reason.kind === 'locked') {
          const label = await client.biometricLabel();
          if (epoch !== generation.current) return;
          setUnlockLabel(label ?? 'biometrics');
          setLocked(true);
          if (!unlock) return;
        }
        throw reason;
      }
      if (epoch !== generation.current) {
        return;
      }
      if (!session && !client.server.access) {
        await client.verifyDirect();
        if (epoch !== generation.current) return;
        setRemembered(true);
      }
      setLocked(false);
      setInfo(session);
      setStep(
        session ? 'workspace' : client.server.access ? 'access' : 'local',
      );
      setVerified(Boolean(session));
    },
    [client],
  );
  const invalidate = useCallback(() => {
    generation.current++;
  }, []);
  useEffect(() => {
    const epoch = generation.current;
    run(() => restore(epoch));
    const listener = AppState.addEventListener('change', state => {
      if (state === 'inactive' && client.biometricPrompt) return;
      const foreground = state === 'active';
      if (state === 'background') backgrounded.current = Date.now();
      if (foreground && backgrounded.current !== undefined) {
        const elapsed = Date.now() - backgrounded.current;
        if (client.biometricsEnabled && (elapsed >= 600000 || elapsed < 0))
          setLocked(true);
        backgrounded.current = undefined;
      }
      activeRef.current = foreground;
      setActive(foreground);
      if (!foreground) {
        setVerified(false);
      }
    });
    return () => {
      invalidate();
      listener.remove();
    };
  }, [client, run, restore, invalidate]);

  useEffect(() => {
    if (step !== 'workspace' || !info?.username || !notifications) {
      return;
    }
    let attached = true;
    notifications
      .connect(info.username, {
        state: value => {
          if (attached) {
            setNotificationState(value);
          }
        },
        foreground: () => {
          if (attached) {
            setReplyReady(true);
          }
        },
        foregroundCommitment: () => {
          if (attached) setSuggestionReady(true);
        },
        open: id => {
          if (!attached) {
            return;
          }
          setNotificationRequest(id);
          setCommitmentsOpen(false);
          setDestination('Chat');
        },
        openCommitment: id => {
          if (!attached) return;
          setSuggestionReady(false);
          setCommitmentFocus(id);
          setCommitmentsOpen(true);
          setNotificationRequest(null);
          setDestination('Chat');
        },
      })
      .catch(() => {
        if (attached) {
          setNotificationState('error');
        }
      });
    return () => {
      attached = false;
      notifications.disconnect();
    };
  }, [step, info?.username, notifications]);

  const receiveLatest = useCallback(
    (result: Record<string, unknown>, refreshed: LiveTurn[] = []) => {
      const incoming = readTurns(result.turns);
      const prior = latestWindow.current;
      const ids = new Set(prior.map(turn => turn.request_id));
      // A bounded latest page can skip past the entire previous page while this
      // device is away. Restart pagination rather than preserve an invisible gap
      // or a stale running turn that no later poll can update.
      const advancedPastWindow =
        historyInitialized.current &&
        prior.length > 0 &&
        incoming.length > 0 &&
        !incoming.some(turn => ids.has(turn.request_id)) &&
        Math.max(...incoming.map(turn => turn.seq ?? 0)) >
          Math.max(...prior.map(turn => turn.seq ?? 0));
      latestWindow.current = incoming;
      setTurns(previous =>
        advancedPastWindow
          ? incoming
          : mergeTurns(previous, [...incoming, ...refreshed]),
      );
      if (!historyInitialized.current || advancedPastWindow) {
        historyInitialized.current = true;
        setOlderBefore(
          typeof result.older_before === 'number' ? result.older_before : null,
        );
      }
      return incoming;
    },
    [],
  );
  const refresh = useCallback(async () => {
    const epoch = generation.current;
    const version = ++refreshVersion.current;
    const result = await client.read(
      refreshPath(destination, notificationRequest),
    );
    let refreshed: LiveTurn[] = [];
    if (destination === 'Chat' && !notificationRequest) {
      const currentIds = new Set(
        readTurns(result.turns).map(turn => turn.request_id),
      );
      const overlaps = latestWindow.current.some(turn =>
        currentIds.has(turn.request_id),
      );
      const outside = overlaps
        ? retainedTurns.current.filter(
            turn => isWorking(turn) && !currentIds.has(turn.request_id),
          )
        : [];
      // Older pages can contain active turns too. Bound each poll's extra reads,
      // rotating through a large queue so no retained active row is stranded.
      const start = outside.length
        ? activeRefreshOffset.current % outside.length
        : 0;
      const batch = [...outside.slice(start), ...outside.slice(0, start)].slice(
        0,
        10,
      );
      activeRefreshOffset.current = start + batch.length;
      const receipts = await Promise.all(
        batch.map(turn => client.read('/chat/messages/' + turn.request_id)),
      );
      refreshed = receipts.flatMap(receipt => readTurns([receipt.turn]));
    }
    if (epoch !== generation.current || version !== refreshVersion.current) {
      return;
    }
    if (destination === 'Library') {
      setFiles(readFiles(result.files));
    } else {
      const incoming = notificationRequest
        ? readTurns([result.turn])
        : receiveLatest(result, refreshed);
      if (notificationRequest) {
        setTurns(incoming);
      }
      setPending(previous =>
        previous && incoming.some(turn => turn.request_id === previous.id)
          ? null
          : previous,
      );
    }
  }, [client, destination, notificationRequest, receiveLatest]);
  const streamingId =
    step === 'workspace' &&
    active &&
    verified &&
    destination === 'Chat' &&
    !commitmentsOpen &&
    info?.features.reply_streaming
      ? turns.find(t => ['running', 'queued', 'stopping'].includes(t.status))
          ?.request_id
      : undefined;
  const preview = useLiveReply(client, streamingId, expired => {
    if (expired) {
      setError(
        'Your sign-in expired. Reconnect to continue your conversation.',
      );
      expireSession();
    } else if (activeRef.current) run(refresh, true);
  });
  const loadModels = useCallback(
    async (force = false) => {
      const epoch = generation.current,
        version = ++modelVersion.current;
      setModelsLoading(true);
      try {
        const value = await client.read(
          '/chat/inference' + (force ? '?refresh=true' : ''),
        );
        if (epoch === generation.current && version === modelVersion.current) {
          setCatalog(readCatalog(value));
          setModelError('');
        }
      } catch (catalogError) {
        if (epoch === generation.current && version === modelVersion.current) {
          if (
            catalogError instanceof SessionError &&
            catalogError.kind === 'expired'
          ) {
            setError(failure(catalogError));
            await expireSession();
          } else {
            setCatalog(null);
            setModelError('Models could not be checked. Retry or use Default.');
          }
        }
      } finally {
        if (epoch === generation.current && version === modelVersion.current) {
          setModelsLoading(false);
        }
      }
    },
    [client, expireSession],
  );
  useEffect(() => {
    if (
      step === 'workspace' &&
      active &&
      verified &&
      info?.features.inference
    ) {
      loadModels();
    }
  }, [step, active, verified, info?.features.inference, loadModels]);
  async function earlier() {
    if (!olderBefore) {
      return;
    }
    const epoch = generation.current;
    const result = await client.read('/chat/history?before=' + olderBefore);
    if (epoch !== generation.current) {
      return;
    }
    setTurns(previous => mergeTurns(previous, readTurns(result.turns)));
    setOlderBefore(
      typeof result.older_before === 'number' ? result.older_before : null,
    );
  }
  const revalidate = useCallback(async () => {
    const epoch = generation.current;
    const result = await client.read('/auth/session');
    if (epoch !== generation.current) {
      return;
    }
    if (!result.username || result.username !== info?.username) {
      throw new SessionError('expired');
    }
    if (activeRef.current) {
      const skills =
        (result.features as SessionInfo['features'] | undefined)?.skills ===
        true;
      if (!skills) setSkillPanel(undefined);
      setInfo(previous =>
        previous && Boolean(previous.features.skills) !== skills
          ? { ...previous, features: { ...previous.features, skills } }
          : previous,
      );
      setVerified(true);
    }
    if (destination === 'Chat' || destination === 'Library') {
      await refresh();
    }
  }, [client, destination, info?.username, refresh]);
  useEffect(() => {
    if (step !== 'workspace' || !active || locked) {
      return;
    }
    run(revalidate);
    const timer = setInterval(() => {
      if (activeRef.current && destination === 'Chat') {
        run(refresh, true);
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [step, active, locked, destination, run, refresh, revalidate]);

  async function signOut(action?: ExitAction) {
    if (signingOut.current) {
      return;
    }
    signingOut.current = true;
    setLocked(false);
    generation.current++;
    busyRef.current = true;
    pollingRef.current = false;
    setBusy(true);
    setInfo(null);
    fence.current = {};
    setContext(undefined);
    setDestination('Chat');
    setTurns([]);
    retainedTurns.current = [];
    setFiles([]);
    setText('');
    setPending(null);
    setSelection(null);
    setCatalog(null);
    setModelsOpen(false);
    setSkillPanel(undefined);
    setOlderBefore(null);
    historyInitialized.current = false;
    latestWindow.current = [];
    setNotificationRequest(null);
    setCommitmentsOpen(false);
    setCommitmentFocus(null);
    setSuggestionReady(false);
    setReplyReady(false);
    setPassword('');
    setCode('');
    setUsername('');
    setBrowserHandoff(null);
    setStep(access ? 'access' : 'restore');
    try {
      // Server session revocation remains authoritative if device cleanup fails.
      const [logout] = await Promise.allSettled([
        client.logout(),
        notifications?.disable(),
      ]);
      if (logout.status === 'rejected') {
        if (
          !action ||
          (logout.reason instanceof SessionError &&
            logout.reason.kind === 'storage')
        ) {
          throw logout.reason;
        }
        Alert.alert(
          'Signed out on this phone',
          'The previous server could not confirm sign-out. Its session may still be active.',
        );
      }
      leave(action);
    } catch (reason) {
      setError(
        reason instanceof SessionError && reason.kind === 'storage'
          ? failure(reason)
          : 'Signed out on this device. Server revocation could not be confirmed.',
      );
    } finally {
      signingOut.current = false;
      busyRef.current = false;
      setBusy(false);
    }
  }
  function changeServer() {
    if (step !== 'workspace') {
      signOut('change');
      return;
    }
    Alert.alert(
      'Change server?',
      'You’ll be signed out and lose unsent drafts. Your current address stays saved until another server is verified.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Continue', onPress: () => signOut('change') },
      ],
    );
  }
  function serverActions() {
    return (
      <>
        <Action
          title="Change server"
          secondary
          disabled={signingOut.current}
          onPress={changeServer}
        />
        {(remembered || step === 'workspace') && (
          <Action
            title="Remove saved server"
            secondary
            disabled={signingOut.current}
            onPress={() => confirmRemoval(() => signOut('remove'))}
          />
        )}
      </>
    );
  }
  async function signIn() {
    Keyboard.dismiss();
    const epoch = generation.current;
    const submittedPassword = password;
    const submittedCode = code;
    setPassword('');
    setCode('');
    const session = await client.localLogin(
      username,
      submittedPassword,
      submittedCode,
    );
    if (epoch === generation.current) {
      setVerified(true);
      setInfo(session);
      setStep('workspace');
    }
  }
  async function send() {
    const epoch = generation.current;
    const frozen = pending ?? {
      id: await client.newRequestId(),
      text: text.trim(),
      inference: selection ? { ...selection } : null,
      context,
    };
    if (epoch !== generation.current) {
      return;
    }
    setPending(frozen);
    setContext(undefined);
    setText('');
    // Every explicit retry uses the same request ID and frozen text. Never auto-resubmit.
    let receipt;
    try {
      receipt = frozen.context
        ? await client.send(
            frozen.id,
            frozen.text,
            frozen.inference,
            frozen.context,
          )
        : frozen.inference
        ? await client.send(frozen.id, frozen.text, frozen.inference)
        : await client.send(frozen.id, frozen.text);
    } catch (sendError) {
      if (
        epoch === generation.current &&
        sendError instanceof SessionError &&
        sendError.admissionRejected
      ) {
        setPending(null);
        setText(frozen.text);
        setContext(frozen.context);
      }
      throw sendError;
    }
    if (epoch !== generation.current) {
      return;
    }
    setPending(null);
    if (Array.isArray(receipt.turns)) {
      setTurns(previous => mergeTurns(previous, readTurns(receipt.turns)));
    }
    setText('');
    if (notificationRequest) {
      historyInitialized.current = false;
      latestWindow.current = [];
      setOlderBefore(null);
      setNotificationRequest(null);
      setReplyReady(false);
    }
    const version = ++refreshVersion.current;
    const result = await client.read('/chat/reply');
    if (epoch === generation.current && version === refreshVersion.current) {
      receiveLatest(result);
    }
  }
  if (locked && active) {
    return (
      <View style={styles.page}>
        <Text style={styles.title}>Unlock Radhouse</Text>
        <Text style={styles.body}>{origin}</Text>
        {!!error && (
          <Text accessibilityRole="alert" style={styles.body}>
            {error}
          </Text>
        )}
        <Action
          title={'Unlock with ' + unlockLabel}
          disabled={busy}
          onPress={() =>
            run(async () => {
              const epoch = generation.current;
              if (step !== 'workspace') return restore(epoch, true);
              await client.unlockSaved();
              if (epoch === generation.current) {
                setVerified(false);
                setLocked(false);
              }
            })
          }
        />
        <Action
          title="Sign in again"
          secondary
          disabled={busy}
          onPress={() =>
            Alert.alert(
              'Clear saved sign-in?',
              'This turns off biometric unlock and clears drafts on this phone.',
              [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Sign in again', onPress: () => signOut() },
              ],
            )
          }
        />
        {serverActions()}
      </View>
    );
  }
  if (step === 'workspace' && active && !verified) {
    return (
      <View style={styles.page}>
        <Text style={styles.subtitle}>Checking your connection…</Text>
        {error ? (
          <Text accessibilityRole="alert" style={styles.body}>
            {error}
          </Text>
        ) : null}
        <Action
          title="Reconnect workspace"
          disabled={busy}
          onPress={() => run(revalidate)}
        />
        {serverActions()}
        <Action title="Sign out" secondary onPress={() => signOut()} />
      </View>
    );
  }
  if (!active) {
    return (
      <View style={styles.page}>
        <Text style={styles.title}>Radhouse</Text>
        <Text style={styles.subtitle}>
          Your workspace is private while the app is in the background.
        </Text>
      </View>
    );
  }
  const notice = (
    <>
      {error ? (
        <Text accessibilityRole="alert" style={styles.body}>
          {error}
        </Text>
      ) : null}
      {busy ? <Text style={styles.small}>Connecting…</Text> : null}
    </>
  );
  if (step !== 'workspace') {
    return (
      <ScrollView
        ref={form}
        contentContainerStyle={styles.page}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.card}>
          <Text style={styles.eyebrow}>
            {step === 'local' ? 'SERVER READY' : 'RADHOUSE SERVER'}
          </Text>
          <Text style={styles.body} selectable>
            {origin}
          </Text>
        </View>
        {notice}
        {step === 'restore' && !busy && (
          <Action
            title="Retry connection"
            disabled={busy}
            onPress={() => run(() => restore(generation.current))}
          />
        )}
        {step === 'access' && (
          <>
            <Text style={styles.title}>Cloudflare Access</Text>
            <Text style={styles.subtitle}>
              Sign in through {access?.issuer} in your browser, then return here
              to verify your workspace.
            </Text>
            <Action
              title="Sign in with Access"
              disabled={busy}
              onPress={() =>
                run(async () => {
                  const epoch = generation.current;
                  await client.accessLogin();
                  if (epoch === generation.current) {
                    setRemembered(true);
                    setStep('local');
                  }
                })
              }
            />
          </>
        )}
        {step === 'local' && (
          <>
            <Text accessibilityRole="header" style={styles.title}>
              Sign in to Radhouse
            </Text>
            <Text style={styles.subtitle}>
              Check the address above. This phone will remember your sign-in
              until you sign out or your session expires.
            </Text>
            <TextInput
              accessibilityLabel="Radhouse username"
              placeholder="Username"
              placeholderTextColor={colors.muted}
              editable={!busy}
              value={username}
              onChangeText={setUsername}
              autoCapitalize="none"
              autoCorrect={false}
              textContentType="username"
              style={styles.input}
            />
            <TextInput
              accessibilityLabel="Radhouse password"
              placeholder="Password"
              placeholderTextColor={colors.muted}
              editable={!busy}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              textContentType="password"
              style={styles.input}
            />
            <TextInput
              accessibilityLabel="Authentication code"
              placeholder="6-digit code, if required"
              placeholderTextColor={colors.muted}
              editable={!busy}
              value={code}
              onChangeText={setCode}
              keyboardType="number-pad"
              textContentType="oneTimeCode"
              maxLength={6}
              style={styles.input}
            />
            <Action
              title="Open my workspace"
              disabled={
                busy ||
                !username.trim() ||
                !password ||
                !/^([0-9]{6})?$/.test(code)
              }
              onPress={() => run(signIn)}
            />
          </>
        )}
        {!busy && serverActions()}
        {busy && (
          <Action
            title="Cancel sign-in"
            secondary
            disabled={signingOut.current}
            onPress={() => signOut()}
          />
        )}
      </ScrollView>
    );
  }
  return (
    <View style={styles.grow}>
      <View style={error || busy ? styles.page : undefined}>{notice}</View>
      {destination === 'Terminal' &&
        (info?.features.terminal ? (
          <TerminalScreen
            client={client}
            fence={fence.current}
            keyboard={keyboardVisible}
            expired={expireSession}
            canAttach={!pending && !context}
            attach={value => {
              setContext(value);
              setCommitmentsOpen(false);
              setDestination('Chat');
            }}
          />
        ) : (
          <Text style={styles.subtitle}>
            Terminal is unavailable on your server.
          </Text>
        ))}
      {verified &&
        info?.features.browser_streaming &&
        browserTab &&
        browserDestination(destination, commitmentsOpen) && (
          <NativeBrowser
            origin={origin}
            tab={browserTab}
            full={destination === 'Browser'}
            compact={keyboardVisible}
            expand={() => {
              Keyboard.dismiss();
              setDestination('Browser');
            }}
            back={() => {
              Keyboard.dismiss();
              setDestination('Chat');
            }}
            onExpired={() => {
              expireSession();
            }}
            onReturned={() => {
              setDestination('Chat');
              run(refresh);
            }}
            onHandoff={setBrowserHandoff}
          />
        )}
      {suggestionReady && (
        <Action
          title="Review a new Radhouse suggestion"
          secondary
          onPress={() => {
            setSuggestionReady(false);
            setCommitmentFocus(null);
            setCommitmentsOpen(true);
            setDestination('Chat');
          }}
        />
      )}
      {destination === 'Browser' && !info?.features.browser_streaming && (
        <Text style={styles.subtitle}>
          The browser is unavailable on your server.
        </Text>
      )}
      {destination === 'Chat' && commitmentsOpen && (
        <ScrollView contentContainerStyle={styles.page}>
          <Commitments
            client={client}
            focusId={commitmentFocus}
            onClose={() => setCommitmentsOpen(false)}
            onSource={id => {
              setCommitmentsOpen(false);
              setNotificationRequest(id);
            }}
          />
        </ScrollView>
      )}
      {['Chat', 'Browser'].includes(destination) && !commitmentsOpen && (
        <View
          style={[
            styles.grow,
            destination === 'Browser' && browserStyles.hidden,
          ]}
        >
          <Conversation
            preview={preview}
            agent={agent}
            host={origin.slice('https://'.length)}
            turns={turns}
            text={text}
            setText={setText}
            pending={pending}
            busy={busy}
            send={() => run(send)}
            refresh={() => run(refresh)}
            earlier={() => run(earlier)}
            hasEarlier={Boolean(olderBefore) && !notificationRequest}
            replyReady={replyReady}
            notificationRequest={notificationRequest}
            returnToCurrent={() => {
              historyInitialized.current = false;
              latestWindow.current = [];
              setOlderBefore(null);
              setNotificationRequest(null);
              setReplyReady(false);
              setTurns([]);
            }}
            selection={selection}
            openSkills={
              info?.features.skills
                ? draft => {
                    Keyboard.dismiss();
                    setSkillPanel(
                      draft
                        ? { page: 'edit', review: true, draft }
                        : { page: 'list' },
                    );
                  }
                : undefined
            }
            openModels={() => {
              Keyboard.dismiss();
              setModelsOpen(true);
            }}
            modelsAvailable={Boolean(info?.features.inference)}
            selectionValid={selectionAvailable(catalog, selection)}
            terminalExcerpt={pending?.context ?? context}
            removeExcerpt={() => setContext(undefined)}
            browserHandoff={
              <BrowserHandoffHint
                mode={browserHandoff}
                open={() => {
                  Keyboard.dismiss();
                  setDestination('Browser');
                }}
              />
            }
          />
          {skillPanel &&
            info?.features.skills &&
            destination === 'Chat' &&
            !pending && (
              <Skills
                client={client}
                username={info.username}
                panel={skillPanel}
                change={setSkillPanel}
                expired={expireSession}
                text={text}
                apply={setText}
              />
            )}
          <ModelPicker
            visible={modelsOpen}
            close={() => setModelsOpen(false)}
            catalog={catalog}
            selection={selection}
            select={setSelection}
            refresh={() => loadModels(true)}
            loading={modelsLoading}
            error={modelError}
          />
        </View>
      )}
      {destination === 'Library' && (
        <ScrollView contentContainerStyle={styles.page}>
          <Text style={styles.title}>Your Library.</Text>
          {files.map(file => (
            <View key={file.id} style={styles.card}>
              <Text style={styles.body}>{file.name}</Text>
              <Text style={styles.small}>{file.kind}</Text>
            </View>
          ))}
          <Action
            title="Refresh files"
            disabled={busy}
            onPress={() => run(refresh)}
          />
          <Text style={styles.small}>
            File opening and uploads are still being connected.
          </Text>
        </ScrollView>
      )}
      {destination === 'Settings' && (
        <ScrollView contentContainerStyle={styles.page}>
          <Text style={styles.title}>Your connection.</Text>
          <View style={styles.card}>
            <Text style={styles.eyebrow}>
              {access ? 'CLOUDFLARE ACCESS' : 'DIRECT HTTPS'}
            </Text>
            <Text style={styles.body} selectable>
              {origin}
            </Text>
            <Text style={styles.body}>Signed in as {info?.username}</Text>
          </View>
          {info?.features.skill_security && (
            <SignInSettings
              client={client}
              username={info.username}
              expired={expireSession}
            />
          )}
          <Action
            title="Responsibilities"
            secondary
            onPress={() => {
              setCommitmentFocus(null);
              setCommitmentsOpen(true);
              setDestination('Chat');
            }}
          />
          <Text style={styles.subtitle}>
            {notificationState === 'error' && notifications
              ? notifications.failureDescription()
              : notificationDescriptions[notificationState]}
          </Text>
          {notifications && notificationState !== 'unavailable' && (
            <Action
              title={
                notificationState === 'on'
                  ? 'Turn off reply notifications'
                  : 'Enable reply notifications'
              }
              disabled={notificationState === 'loading'}
              onPress={() => {
                const action =
                  notificationState === 'on'
                    ? notifications.disable()
                    : notifications.enable();
                action.catch(() => setNotificationState('error'));
              }}
            />
          )}
          {notifications && notificationState === 'error' && (
            <Action
              title="Turn off reply notifications"
              secondary
              onPress={() => {
                notifications
                  .disable()
                  .catch(() => setNotificationState('error'));
              }}
            />
          )}
          {notifications && notificationState === 'on' && (
            <>
              <Text style={styles.small}>
                Agent suggestions have separate notification consent. Quiet
                hours and the responsibility's scope still apply.
              </Text>
              <Action
                title={
                  notifications.commitmentNotificationsEnabled()
                    ? 'Turn off agent suggestion notifications'
                    : 'Notify me about agent suggestions'
                }
                secondary
                onPress={() =>
                  notifications
                    .setCommitmentNotifications(
                      !notifications.commitmentNotificationsEnabled(),
                    )
                    .catch(() => setNotificationState('error'))
                }
              />
            </>
          )}
          {serverActions()}
          <Action title="Sign out" secondary onPress={() => signOut()} />
        </ScrollView>
      )}
      {!keyboardVisible && (
        <TabBar
          destination={destination}
          select={setDestination}
          disabled={busy}
        />
      )}
    </View>
  );
}
