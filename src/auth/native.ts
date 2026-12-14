import { Linking, NativeModules, NativeEventEmitter } from 'react-native';
import * as Keychain from 'react-native-keychain';
import { biometricVault, clearProtected } from './biometrics';
import { SessionClient } from './client';
import { SessionError, SessionIO } from './types';
import { parseServer, Server } from './server';

const prefix = 'com.runningdigitally.radhouse.';
const profile = prefix + 'server';
const service = prefix + 'session';
const preference = prefix + 'push-preference';
let subscriptionId = 0;
interface Transport {
  addListener(eventName: string): void;
  removeListeners(count: number): void;
  startReplyStream(
    tab: string,
    request: string,
    listener: string,
    access: string,
    local: string,
  ): Promise<number>;
  stopReplyStream(listener: string): void;
  activate(origin: string): Promise<string>;
  request(
    tab: string,
    ...args: Parameters<SessionIO['request']>
  ): ReturnType<SessionIO['request']>;
  randomBytes(): Promise<string>;
  syncCookies(tab: string, access: string, local: string): Promise<void>;
  clearCookies(release: boolean): Promise<void>;
}
const native = (): Transport => NativeModules.RadhouseHTTP;

async function load(key: string) {
  const saved = await Keychain.getGenericPassword({ service: key });
  return saved ? saved.password : null;
}
async function save(key: string, name: string, value: string) {
  const written = await Keychain.setGenericPassword(name, value, {
    service: key,
    accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  if (!written) throw new SessionError('storage');
}
async function clear(key: string) {
  await Keychain.resetGenericPassword({ service: key });
  if ((await load(key)) !== null) throw new SessionError('storage');
}

export async function savedServer() {
  const raw = await load(profile);
  return raw === null ? null : parseServer(raw);
}

export async function forgetServer() {
  await native().clearCookies(true);
  await clear(service);
  await clearProtected();
  await clear(preference);
  await clear(profile);
}

// A single saved server, with an independent binding inside each sensitive
// record. Even a partial write or an upgrade from the unbound prototype
// cannot silently reuse credentials or push consent on another server.
export function notificationPreferences(server: Server) {
  const binding = JSON.stringify(server);
  return {
    load: async () => {
      const raw = await load(preference);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      return saved.binding === binding && typeof saved.value === 'string'
        ? saved.value
        : null;
    },
    save: (value: string) =>
      save(
        preference,
        'radhouse-push-preference',
        JSON.stringify({ binding, value }),
      ),
  };
}

export async function nativeSessionIO(server: Server): Promise<SessionIO> {
  const binding = JSON.stringify(server);
  parseServer(binding);
  await native().clearCookies(true);
  const workspaceTab: string = await native().activate(server.origin);
  return {
    workspaceTab,
    vault: biometricVault(binding),
    request: (...args) => native().request(workspaceTab, ...args),
    streamReply: (id, credentials, events) => {
      const transport = native();
      const listener = workspaceTab + ':' + ++subscriptionId;
      let current = true;
      const subscription = new NativeEventEmitter(transport).addListener(
        'RadhouseReply',
        event => {
          if (
            current &&
            event?.listener === listener &&
            typeof event.bytes === 'string'
          )
            events.bytes(event.bytes);
        },
      );
      function detach() {
        if (!current) return;
        current = false;
        subscription.remove();
        transport.stopReplyStream(listener);
      }
      function finish(status: number) {
        if (!current) return;
        detach();
        events.end(status);
      }
      try {
        transport
          .startReplyStream(
            workspaceTab,
            id,
            listener,
            credentials.access,
            credentials.local,
          )
          .then(finish, () => finish(0));
      } catch {
        detach();
        throw new SessionError('unavailable');
      }
      return detach;
    },
    randomBytes: () => native().randomBytes(),
    syncCookies: (...args) => native().syncCookies(workspaceTab, ...args),
    clearCookies: () => native().clearCookies(false),
    openBrowser: url => Linking.openURL(url),
    remember: async () => {
      try {
        if ((await load(profile)) !== binding) {
          await clear(preference);
          await save(profile, 'radhouse-server', binding);
        }
      } catch {
        throw new SessionError('storage');
      }
    },
    load: () => load(service),
    save: value => save(service, 'radhouse-session', value),
    clear: async () => {
      try {
        await clear(service);
      } finally {
        await clearProtected();
      }
    },
    now: Date.now,
    pause: () => new Promise(resolve => setTimeout(resolve, 1500)),
  };
}

export async function openSession(server: Server) {
  return new SessionClient(await nativeSessionIO(server), server);
}
