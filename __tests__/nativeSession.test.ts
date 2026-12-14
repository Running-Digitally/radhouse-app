import { server, workspaceTab } from '../fixtures/servers';
import { Linking, NativeModules } from 'react-native';
import * as Keychain from 'react-native-keychain';
test('native adapter isolates session storage and delegates to bounded native transport', async () => {
  const native = {
    activate: jest.fn(async () => workspaceTab),
    request: jest.fn(async () => ({})),
    randomBytes: jest.fn(async () => 'synthetic-random'),
    syncCookies: jest.fn(async () => undefined),
    clearCookies: jest.fn(async () => undefined),
  };
  NativeModules.RadhouseHTTP = native;
  const { nativeSessionIO } = require('../src/auth/native');
  const io = await nativeSessionIO(server);
  expect(native.activate).toHaveBeenCalledWith(server.origin);
  const browser = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  expect(await io.load()).toBeNull();
  jest.mocked(Keychain.getGenericPassword).mockResolvedValueOnce({
    username: 'radhouse-session',
    password: 'synthetic-session',
    service: 'com.runningdigitally.radhouse.session',
    storage: 'mock',
  } as never);
  expect(await io.load()).toBe('synthetic-session');
  await io.save('synthetic-session');
  expect(Keychain.setGenericPassword).toHaveBeenCalledWith(
    'radhouse-session',
    'synthetic-session',
    expect.objectContaining({
      service: 'com.runningdigitally.radhouse.session',
      accessible: 'device-only',
    }),
  );
  await io.clear();
  await io.clearCookies();
  await io.syncCookies('access', 'local');
  expect(native.syncCookies).toHaveBeenCalledWith(
    workspaceTab,
    'access',
    'local',
  );
  await io.request(server.origin + '/healthz', 'GET', '', '', '', '');
  expect(native.request).toHaveBeenCalledWith(
    workspaceTab,
    server.origin + '/healthz',
    'GET',
    '',
    '',
    '',
    '',
  );
  await io.randomBytes();
  await io.openBrowser('https://example.test');
  expect(browser).toHaveBeenCalledWith('https://example.test');
  expect(io.now()).toBeGreaterThan(0);
  jest.useFakeTimers();
  const pending = io.pause();
  jest.advanceTimersByTime(1500);
  await pending;
  jest.useRealTimers();
  browser.mockRestore();
});
test('notification preference storage has a separate device-only Keychain service', async () => {
  const { notificationPreferences } = require('../src/auth/native');
  const preferences = notificationPreferences(server);
  jest.mocked(Keychain.getGenericPassword).mockResolvedValueOnce(false);
  expect(await preferences.load()).toBeNull();
  await preferences.save('synthetic-preference');
  const envelope = JSON.stringify({
    binding: JSON.stringify(server),
    value: 'synthetic-preference',
  });
  expect(Keychain.setGenericPassword).toHaveBeenLastCalledWith(
    'radhouse-push-preference',
    envelope,
    expect.objectContaining({
      service: 'com.runningdigitally.radhouse.push-preference',
      accessible: 'device-only',
    }),
  );
  jest
    .mocked(Keychain.getGenericPassword)
    .mockResolvedValue({ password: envelope } as never);
  expect(await preferences.load()).toBe('synthetic-preference');
  expect(
    await notificationPreferences({ ...server, access: null }).load(),
  ).toBeNull();
  expect(
    await notificationPreferences({
      ...server,
      origin: server.origin + '1',
    }).load(),
  ).toBeNull();
});
