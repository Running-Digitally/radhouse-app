import React from 'react';
import { Alert, AppState, Linking, NativeModules } from 'react-native';
import * as Keychain from 'react-native-keychain';
import {
  act,
  fireEvent,
  renderAsync,
  waitFor,
} from '@testing-library/react-native';
import App from '../App';
import { HTTPResult } from '../src/auth/types';
import { server, workspaceTab } from '../fixtures/servers';

const one = 'https://one.example.test:8443';
const two = 'https://one.example.test:8444';
const profile = 'com.runningdigitally.radhouse.server';
const account = {
  username: 'alice',
  features: { terminal: true },
  csrf_token: 'c'.repeat(64),
};
const cookie = 'k'.repeat(43);
const response = (value: unknown, status = 200): HTTPResult => ({
  status,
  body: JSON.stringify(value),
  contentType: 'application/json',
  sessionToken: '',
  serviceKey: '',
});

async function fixture(initial?: string) {
  AppState.currentState = 'active';
  const vault = new Map<string, string>();
  if (initial) vault.set(profile, initial);
  jest.mocked(Keychain.getGenericPassword).mockImplementation(async options => {
    const value = vault.get(options!.service!);
    return value ? ({ password: value } as never) : false;
  });
  jest
    .mocked(Keychain.setGenericPassword)
    .mockImplementation(async (_, value, options) => {
      vault.set(options!.service!, value);
      return true as never;
    });
  jest
    .mocked(Keychain.resetGenericPassword)
    .mockImplementation(async options => vault.delete(options!.service!));
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  const native = {
    clearCookies: jest.fn(async () => undefined),
    syncCookies: jest.fn(async () => undefined),
    activate: jest.fn(async () => workspaceTab),
    request: jest.fn(
      async (
        _tab: string,
        url: string,
        _method: string,
        _access: string,
        local: string,
      ): Promise<HTTPResult> => {
        if (url.endsWith('/chat/terminal/status'))
          return response({
            state: 'closed',
            terminal_id: null,
            generation: null,
            attach_epoch: 0,
            last_sequence: 0,
            next_cursor: 0,
            last_outcome: 'none',
          });
        if (url.endsWith('/healthz'))
          return response({ status: 'ready', scope: 'web' });
        if (url.endsWith('/auth/session'))
          return local
            ? response(account)
            : response({ error: 'authentication_required' }, 401);
        if (url.endsWith('/auth/login'))
          return { ...response(account), sessionToken: cookie };
        if (url.endsWith('/auth/logout')) return response({}, 204);
        if (url.endsWith('/chat/agent-profile'))
          return response({
            schema: 'radhouse.agent-profile.v1',
            name: 'Moss',
          });
        if (url.endsWith('/chat/push/status')) return response({}, 404);
        return response({
          turns: [
            {
              request_id: workspaceTab,
              status: 'completed',
              text: 'question',
              output: 'first server reply',
            },
          ],
        });
      },
    ),
  };
  NativeModules.RadhouseHTTP = native;
  const ui = await renderAsync(<App />);
  const press = (title: string) => fireEvent.press(ui.getByText(title));
  const type = (name: string, value: string) =>
    fireEvent.changeText(ui.getByLabelText(name), value);
  const confirm = async () =>
    act(async () => {
      alert.mock.calls.at(-1)![2]![1].onPress!();
    });
  return { ui, vault, native, press, type, confirm, open };
}
afterEach(() => {
  jest.restoreAllMocks();
});

test('direct workspace survives a fresh entry, uses its exact port for Terminal and leaves no credentials after a change or removal', async () => {
  const { ui, vault, native, press, type, confirm, open } = await fixture();
  await ui.findByText('Connect to Radhouse');
  type('Radhouse address', one);
  press('Verify server');
  await ui.findByText('Sign in to Radhouse');
  expect(ui.getByText(one)).toBeTruthy();
  type('Radhouse username', 'alice');
  type('Radhouse password', 'synthetic password');
  press('Open my workspace');
  await ui.findByText('first server reply');
  expect(open).not.toHaveBeenCalled();
  expect(native.syncCookies).toHaveBeenCalledWith(workspaceTab, '', cookie);
  expect(vault.get(profile)).toBe(
    JSON.stringify({ origin: one, access: null }),
  );
  expect(JSON.stringify([...vault.values()])).not.toContain(
    'synthetic password',
  );
  await ui.unmountAsync();
  const resumed = await renderAsync(<App />);
  const tap = (label: string) => fireEvent.press(resumed.getByText(label));
  await resumed.findByText('first server reply');
  expect(resumed.getByRole('header', { name: 'Moss' })).toBeTruthy();
  expect(resumed.getByText('one.example.test:8443')).toBeTruthy();
  tap('Terminal');
  await resumed.findByText('Open terminal');
  expect(native.request).toHaveBeenCalledWith(
    workspaceTab,
    one + '/chat/terminal/status',
    'POST',
    '',
    cookie,
    account.csrf_token,
    JSON.stringify({ tab_id: workspaceTab }),
  );
  await waitFor(() => expect(resumed.queryByText('Connecting…')).toBeNull());
  tap('Settings');
  await resumed.findByText('Signed in as alice');
  await waitFor(() => expect(resumed.queryByText('Connecting…')).toBeNull());
  tap('Change server');
  await confirm();
  expect(native.request).toHaveBeenCalledWith(
    workspaceTab,
    one + '/auth/logout',
    'POST',
    '',
    cookie,
    account.csrf_token,
    '',
  );
  const address = await resumed.findByLabelText('Radhouse address');
  expect(address.props.value).toBe(one);
  expect(vault.has('com.runningdigitally.radhouse.session')).toBe(false);
  native.request.mockClear();
  fireEvent.changeText(address, two);
  tap('Verify server');
  await resumed.findByText('Sign in to Radhouse');
  expect(resumed.getByText(two)).toBeTruthy();
  expect(resumed.getByLabelText('Radhouse username').props.value).toBe('');
  expect(resumed.queryByText('first server reply')).toBeNull();
  expect(native.request.mock.calls).toEqual(
    ['/healthz', '/auth/session'].map(path => [
      workspaceTab,
      two + path,
      'GET',
      '',
      '',
      '',
      '',
    ]),
  );
  tap('Remove saved server');
  await confirm();
  await resumed.findByText('Connect to Radhouse');
  expect(vault.size).toBe(0);
  expect(resumed.getByLabelText('Radhouse address').props.value).toBe('');
  expect(resumed.getByText('Explore the app preview')).toBeTruthy();
});

test('invalid addresses stay offline and a redirect cannot trigger a login or overwrite the saved address', async () => {
  const { ui, vault, native, press, type, open } = await fixture(
    JSON.stringify({ origin: one, access: null }),
  );
  await ui.findByText('Sign in to Radhouse');
  press('Change server');
  await ui.findByLabelText('Radhouse address');
  type('Radhouse address', 'http://private.example.test');
  press('Verify server');
  await ui.findByText(/Enter a server name/);
  expect(native.activate).toHaveBeenCalledTimes(1);
  type('Radhouse address', two);
  native.request.mockResolvedValueOnce(response({}, 302));
  press('Verify server');
  await ui.findByText(/redirected or blocked/);
  expect(vault.get(profile)).toContain(one);
  expect(ui.queryByLabelText('Radhouse password')).toBeNull();
  expect(open).not.toHaveBeenCalled();
  press('Retry connection');
  await ui.findByText('Sign in to Radhouse');
  expect(vault.get(profile)).toContain(two);
});

test('Cloudflare needs explicit trusted settings and a browser action before local sign-in', async () => {
  const { ui, press, type, open, native, vault } = await fixture();
  await ui.findByText('Connect to Radhouse');
  type('Radhouse address', server.origin);
  fireEvent(ui.getByLabelText('Use Cloudflare Access'), 'valueChange', true);
  press('Continue to Access');
  await ui.findByText(/Check your Cloudflare/);
  type('Access issuer', server.access.issuer);
  type('Access audience', server.access.audience);
  press('Continue to Access');
  await ui.findByText('Sign in with Access');
  expect(ui.queryByLabelText('Radhouse password')).toBeNull();
  expect(native.request).not.toHaveBeenCalled();
  expect(vault.size).toBe(0);
  expect(open).not.toHaveBeenCalled();
  press('Change server');
  await ui.findByLabelText('Radhouse address');
  type('Radhouse address', two);
  expect(ui.getByLabelText('Access audience').props.value).toBe('');
  expect(ui.getByLabelText('Access issuer').props.value).toBe('');
});

test('an unreadable saved connection is removable without opening a network request', async () => {
  const { ui, press, native, confirm, vault } = await fixture('bad');
  await ui.findByText(/read or clear/);
  press('Remove saved server');
  await confirm();
  await ui.findByText('Connect to Radhouse');
  expect(vault.size).toBe(0);
  expect(native.request).not.toHaveBeenCalled();
});
