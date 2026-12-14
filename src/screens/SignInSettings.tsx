import React, { useEffect, useState, useRef } from 'react';
import { Text, View, TextInput } from 'react-native';
import { Action } from '../components/Action';
import { SessionClient } from '../auth/client';
import { SessionError } from '../auth/types';
import { SkillError } from '../chat/skillProtocol';
import { colors, styles } from '../theme';

type Update = 'protect' | 'disable' | 'verify' | 'review';
export function SignInSettings({
  client,
  username,
  expired,
}: Readonly<{
  client: SessionClient;
  username: string;
  expired: () => void;
}>) {
  const [label, setLabel] = useState<string | null>(null);
  const [verify, setVerify] = useState<boolean>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Update>();
  const [password, setPassword] = useState(''),
    [code, setCode] = useState('');
  const working = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    let current = true;
    mounted.current = true;
    client.biometricLabel().then(value => {
      if (current) setLabel(value);
    });
    client
      .skillPreference()
      .then(value => {
        if (current) setVerify(value);
      })
      .catch(() => {
        if (current)
          setNotice(
            'Couldn’t check your skill preference. Reopen Settings to retry.',
          );
      });
    return () => {
      current = false;
      mounted.current = false;
    };
  }, [client]);
  function dismiss() {
    setPending(undefined);
    setPassword('');
    setCode('');
    setNotice('');
  }
  async function change(action: Update, confirm = false) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setNotice('');
    try {
      if (confirm) {
        setPassword('');
        setCode('');
        await client.confirmSkillOwner(username, password, code);
        if (!mounted.current) return;
      }
      setPending(undefined);
      if (action === 'verify' || action === 'review') {
        setVerify(await client.skillPreference(action === 'verify'));
        setNotice('Saved for web and mobile.');
      } else {
        await client.setBiometrics(action === 'protect');
        setNotice(
          action === 'protect'
            ? 'Biometric unlock is on.'
            : 'Biometric unlock is off.',
        );
      }
    } catch (error) {
      if (!mounted.current) return;
      if (
        error instanceof SkillError &&
        error.reason === 'reauthentication_required'
      ) {
        setPending(action);
        setNotice('Confirm your sign-in to change this setting.');
      } else if (error instanceof SessionError && error.kind === 'expired')
        expired();
      else if (error instanceof SessionError && error.kind === 'credentials')
        setNotice('Check your password and code, then try again.');
      else
        setNotice('Couldn’t confirm the change. Try again or reopen Settings.');
    } finally {
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.body}>
        Sign-in and skills
      </Text>
      {label && (
        <>
          <Text style={styles.small}>
            Unlock your saved sign-in with {label} when you reopen Radhouse or
            return after 10 minutes. Signing out clears it.
          </Text>
          <Action
            title={(client.biometricsEnabled ? 'Turn off ' : 'Use ') + label}
            disabled={busy || !!pending}
            secondary
            onPress={() =>
              change(client.biometricsEnabled ? 'disable' : 'protect')
            }
          />
        </>
      )}
      {verify !== undefined && (
        <>
          <Text style={styles.body}>Saving skills</Text>
          <Text style={styles.small}>
            {verify
              ? 'Verify again if it’s been 10 minutes since you confirmed your identity.'
              : 'Save after review. No extra check while you’re signed in.'}{' '}
            This applies on web and mobile.
          </Text>
          <Action
            secondary
            disabled={busy || !!pending}
            title={
              verify
                ? 'Save after review'
                : 'Require verification after 10 minutes'
            }
            onPress={() => change(verify ? 'review' : 'verify')}
          />
        </>
      )}
      {!!notice && (
        <Text accessibilityRole="alert" style={styles.small}>
          {notice}
        </Text>
      )}
      {pending && (
        <>
          <TextInput
            accessibilityLabel="Owner password"
            autoComplete="current-password"
            secureTextEntry
            placeholder="Password"
            autoCapitalize="none"
            placeholderTextColor={colors.muted}
            style={styles.input}
            value={password}
            editable={!busy}
            onChangeText={setPassword}
          />
          <TextInput
            accessibilityLabel="Authenticator code"
            autoComplete="one-time-code"
            keyboardType="number-pad"
            placeholder="Six-digit code if required"
            maxLength={6}
            placeholderTextColor={colors.muted}
            style={styles.input}
            value={code}
            editable={!busy}
            onChangeText={setCode}
          />
          <Action
            title="Confirm change"
            disabled={busy || !password}
            onPress={() => change(pending, true)}
          />
          <Action title="Cancel" secondary disabled={busy} onPress={dismiss} />
        </>
      )}
    </View>
  );
}
