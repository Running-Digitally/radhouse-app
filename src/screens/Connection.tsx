import React, { useEffect, useState } from 'react';
import {
  Keyboard,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { forgetServer, openSession, savedServer } from '../auth/native';
import { Server, serverConfig } from '../auth/server';
import { SessionError } from '../auth/types';
import { Action } from '../components/Action';
import { createMobileNotifications } from '../notifications/nativeConnection';
import { colors, styles } from '../theme';
import { Connected, confirmRemoval } from './Connected';

async function connect(server: Server) {
  const client = await openSession(server);
  return { client, notifications: createMobileNotifications(client) };
}

export function Connection({ preview }: Readonly<{ preview: () => void }>) {
  const [session, setSession] = useState<Awaited<ReturnType<typeof connect>>>();
  const [saved, setSaved] = useState<Server | null>(null);
  const [editing, setEditing] = useState<Server | null>(null);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState(false);

  useEffect(() => {
    let current = true;
    async function start() {
      try {
        const profile = await savedServer();
        if (current) setSaved(profile);
        if (profile && current) {
          const restored = await connect(profile);
          if (current) setSession(restored);
        }
      } catch {
        if (current) setError(true);
      } finally {
        if (current) setLoading(false);
      }
    }
    start();
    return () => {
      current = false;
    };
  }, [retry]);

  async function remove() {
    setSession(undefined);
    setLoading(true);
    try {
      await forgetServer();
      setSaved(null);
      setEditing(null);
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }

  if (loading)
    return (
      <View style={styles.page}>
        <Text style={styles.body}>Checking saved connection…</Text>
      </View>
    );
  if (error)
    return (
      <View style={styles.page}>
        <Text accessibilityRole="alert" style={styles.body}>
          Couldn’t read or clear the saved connection. Unlock your phone and try
          again.
        </Text>
        <Action
          title="Retry"
          onPress={() => {
            setLoading(true);
            setError(false);
            setRetry(value => value + 1);
          }}
        />
        <Action
          title="Remove saved server"
          secondary
          onPress={() => confirmRemoval(remove)}
        />
      </View>
    );
  if (session)
    return (
      <Connected
        {...session}
        saved={JSON.stringify(saved) === JSON.stringify(session.client.server)}
        leave={async action => {
          if (action === 'remove') return remove();
          setSession(undefined);
          setLoading(true);
          try {
            const profile = await savedServer();
            setSaved(profile);
            setEditing(action === 'change' ? session.client.server : profile);
          } catch {
            setError(true);
          } finally {
            setLoading(false);
          }
        }}
      />
    );
  return (
    <ServerEditor
      initial={editing}
      preview={preview}
      saved={saved}
      remove={remove}
      submit={async server => setSession(await connect(server))}
    />
  );
}

function ServerEditor({
  initial,
  preview,
  saved,
  remove,
  submit,
}: Readonly<{
  initial: Server | null;
  preview: () => void;
  saved: Server | null;
  remove: () => void;
  submit: (server: Server) => Promise<void>;
}>) {
  const [address, setAddress] = useState(initial?.origin ?? '');
  const [access, setAccess] = useState(Boolean(initial?.access));
  const [issuer, setIssuer] = useState(initial?.access?.issuer ?? '');
  const [audience, setAudience] = useState(initial?.access?.audience ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function check() {
    if (busy) return;
    Keyboard.dismiss();
    setBusy(true);
    setError('');
    try {
      await submit(serverConfig(address, access ? { issuer, audience } : null));
    } catch (reason) {
      setError(
        reason instanceof SessionError
          ? reason.kind === 'address'
            ? 'Enter a server name or HTTPS address. Leave out paths, login details, queries and fragments.'
            : 'Check your Cloudflare team domain and 64-character application audience tag.'
          : 'Couldn’t prepare a private connection. Please try again.',
      );
      setBusy(false);
    }
  }
  return (
    <ScrollView
      contentContainerStyle={styles.page}
      keyboardShouldPersistTaps="handled"
    >
      <Text accessibilityRole="header" style={styles.title}>
        Connect to Radhouse
      </Text>
      <Text style={styles.subtitle}>
        Continue the conversation with your agent. Use the same address you open
        in your browser.
      </Text>
      <Text style={styles.body}>Radhouse address</Text>
      <TextInput
        accessibilityLabel="Radhouse address"
        placeholder="https://home.example.com"
        placeholderTextColor={colors.muted}
        keyboardType="url"
        autoCorrect={false}
        autoCapitalize="none"
        autoComplete="off"
        value={address}
        editable={!busy}
        onChangeText={value => {
          setAddress(value);
          setIssuer('');
          setAudience('');
          setError('');
        }}
        style={styles.input}
        returnKeyType="go"
        onSubmitEditing={access ? undefined : check}
      />
      <Text style={styles.small}>
        Use a trusted HTTPS address your phone can reach. Include the port if
        needed.
      </Text>
      <View style={styles.spread}>
        <Text style={[styles.body, styles.grow]}>Use Cloudflare Access</Text>
        <Switch
          accessibilityLabel="Use Cloudflare Access"
          value={access}
          disabled={busy}
          onValueChange={setAccess}
        />
      </View>
      {access && (
        <>
          <Text style={styles.small}>
            Ask your server administrator for the team domain and application
            audience (AUD) tag. You’ll sign in through your browser first.
          </Text>
          <TextInput
            accessibilityLabel="Access issuer"
            placeholder="team.cloudflareaccess.com"
            placeholderTextColor={colors.muted}
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
            style={styles.input}
            value={issuer}
            onChangeText={setIssuer}
          />
          <TextInput
            accessibilityLabel="Access audience"
            placeholder="Application audience tag"
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
            style={styles.input}
            value={audience}
            onChangeText={setAudience}
          />
        </>
      )}
      {error ? (
        <Text accessibilityRole="alert" style={styles.body}>
          {error}
        </Text>
      ) : null}
      <Action
        title={access ? 'Continue to Access' : 'Verify server'}
        disabled={busy || !address.trim()}
        onPress={check}
      />
      {saved && (
        <View style={styles.card}>
          <Text style={styles.small}>Saved on this phone</Text>
          <Text style={styles.body}>{saved.origin}</Text>
          <Action
            title="Remove saved server"
            secondary
            disabled={busy}
            onPress={() => confirmRemoval(remove)}
          />
        </View>
      )}
      <Action
        title="Explore the app preview"
        secondary
        disabled={busy}
        onPress={preview}
      />
      <Text style={styles.small}>
        The preview uses sample conversations and files.
      </Text>
    </ScrollView>
  );
}
