import { server, workspaceTab } from '../fixtures/servers';
import { SessionClient } from '../src/auth/client';
import { httpsOrigin, parseServer, serverConfig } from '../src/auth/server';
import { HTTPResult, SessionIO } from '../src/auth/types';

const direct = serverConfig(' HOUSE.example.test:9443/ ', null);
const local = 's'.repeat(43);
const csrf = 'c'.repeat(64);
const account = {
  username: 'alice',
  csrf_token: csrf,
  features: { terminal: true },
};
const ready = { status: 'ready', scope: 'web' };
const unauthorized = { error: 'authentication_required' };
function response(value: unknown, status = 200): HTTPResult {
  return {
    body: JSON.stringify(value),
    status,
    contentType: 'application/json; charset=utf-8',
    sessionToken: '',
    serviceKey: '',
  };
}
function fixture() {
  const request = jest.fn<
    ReturnType<SessionIO['request']>,
    Parameters<SessionIO['request']>
  >(async (url, _, access, session) => {
    expect(url.startsWith(direct.origin + '/')).toBe(true);
    expect(access).toBe('');
    if (url.endsWith('/healthz')) return response(ready);
    if (url.endsWith('/auth/session'))
      return session ? response(account) : response(unauthorized, 401);
    if (url.endsWith('/auth/login'))
      return { ...response(account), sessionToken: local };
    return response({}, 204);
  });
  const io = {
    request,
    workspaceTab,
    remember: jest.fn(async () => undefined),
    load: jest.fn(async (): Promise<string | null> => null),
    save: jest.fn(async (_raw: string) => undefined),
    clear: jest.fn(async () => undefined),
    syncCookies: jest.fn(async () => undefined),
    clearCookies: jest.fn(async () => undefined),
    now: Date.now,
    pause: jest.fn(),
    randomBytes: jest.fn(),
    openBrowser: jest.fn(),
  };
  return { io, client: new SessionClient(io, direct) };
}

test('canonical HTTPS server and explicit Access profiles round trip without deployment constants', () => {
  expect(direct.origin).toBe('https://house.example.test:9443');
  expect(httpsOrigin('HTTPS://FOO.lan:443/')).toBe('https://foo.lan');
  expect(httpsOrigin('127.0.0.1:8443')).toBe('https://127.0.0.1:8443');
  expect(
    serverConfig(server.origin, {
      issuer: 'synthetic.cloudflareaccess.com/',
      audience: 'A'.repeat(64),
    }),
  ).toEqual(server);
  for (const config of [server, direct])
    expect(parseServer(JSON.stringify(config))).toEqual(config);
  expect(() =>
    parseServer(JSON.stringify({ origin: direct.origin })),
  ).toThrow();
  expect(() =>
    parseServer(JSON.stringify({ origin: direct.origin, access: false })),
  ).toThrow();
  expect(() =>
    serverConfig(server.origin, { ...server.access, audience: 'bad&token=x' }),
  ).toThrow('accessConfig');
  expect(() =>
    serverConfig(server.origin, {
      ...server.access,
      issuer: 'http://issuer.test',
    }),
  ).toThrow('accessConfig');
  expect(() =>
    serverConfig(server.origin, {
      ...server.access,
      issuer: 'issuer.cloudflareaccess.com.invalid',
    }),
  ).toThrow('accessConfig');
});

test.each([
  '',
  'http://house.test',
  'ftp://house.test',
  '//house.test',
  'https://a.test@b.test',
  'https://@b.test',
  'https://a.test:password@b.test',
  'foo.test//',
  'foo.test/.',
  'foo.test/?',
  'foo.test#',
  'foo.test%40bad',
  'foo.test\\@bad.test',
  'foo.test:0',
  'foo.test:65536',
  'foo.test:0443',
  'foo.test:',
  'foo.test.',
  'foo..test',
  'foo-.test',
  '-foo.test',
  'foo. test',
  'foo\ntest',
  '127.1',
  '127.00.0.1',
  '0x7f000001',
  '1.1.1.999',
  '2130706433',
  'login.cloudflareaccess.org',
  'https://home.example.test/auth/login',
])('rejects ambiguous or unsafe address %s', value => {
  expect(() => httpsOrigin(value)).toThrow('address');
});

test('direct sign-in waits for both checks, supports accounts without TOTP and restores only at that server', async () => {
  const { io, client } = fixture();
  await expect(client.accessLogin()).rejects.toThrow('invalid');
  await expect(client.localLogin('alice', 'synthetic', '')).rejects.toThrow(
    'credentials',
  );
  expect(io.request).not.toHaveBeenCalled();
  await client.verifyDirect();
  expect(io.request.mock.calls).toEqual(
    ['/healthz', '/auth/session'].map(path => [
      direct.origin + path,
      'GET',
      '',
      '',
      '',
      '',
    ]),
  );
  expect(io.remember).toHaveBeenCalledTimes(1);
  await client.localLogin('alice', 'synthetic', '');
  expect(io.openBrowser).not.toHaveBeenCalled();
  expect(io.syncCookies).toHaveBeenCalledWith('', local);
  const record = io.save.mock.calls[0][0];
  expect(record).not.toContain('synthetic');
  expect(record).not.toContain(csrf);
  io.load.mockResolvedValue(record);
  expect(await new SessionClient(io, direct).restore()).toMatchObject({
    username: 'alice',
  });
  expect(io.request).toHaveBeenLastCalledWith(
    direct.origin + '/auth/session',
    'GET',
    '',
    local,
    '',
    '',
  );
  await client.logout();
  expect(io.request).toHaveBeenLastCalledWith(
    direct.origin + '/auth/logout',
    'POST',
    '',
    local,
    csrf,
    '',
  );
  io.request.mockClear();
  for (const other of [
    { ...direct, origin: 'https://house.example.test' },
    { ...direct, access: server.access },
    server,
  ]) {
    expect(await new SessionClient(io, other).restore()).toBeNull();
  }
  expect(io.request).not.toHaveBeenCalled();
  await expect(new SessionClient(io, server).verifyDirect()).rejects.toThrow(
    'invalid',
  );
});
test.each([
  [response({ status: 'setup' }), 'setup'],
  [response({}, 302), 'gateway'],
  [response({}, 403), 'gateway'],
  [response({}, 503), 'unavailable'],
  [response({ ...ready, scope: 'worker' }), 'incompatible'],
  [{ ...response(ready), contentType: 'text/html' }, 'incompatible'],
  [{ ...response(ready), body: '{' }, 'incompatible'],
  [{ ...response(ready), body: ' '.repeat(5000) }, 'incompatible'],
] as const)(
  'an incompatible or inaccessible server cannot receive a password %#',
  async (result, kind) => {
    const { client, io } = fixture();
    io.request.mockResolvedValueOnce(result);
    await expect(client.verifyDirect()).rejects.toThrow(kind);
    await expect(
      client.localLogin('alice', 'password', '123456'),
    ).rejects.toThrow('credentials');
    expect(io.request).toHaveBeenCalledTimes(1);
    expect(io.remember).not.toHaveBeenCalled();
  },
);
test('health alone cannot authorize credentials and cancellation cannot install a late probe', async () => {
  const { client, io } = fixture();
  io.request
    .mockResolvedValueOnce(response(ready))
    .mockResolvedValueOnce(response({}, 401));
  await expect(client.verifyDirect()).rejects.toThrow('incompatible');
  let finish!: (r: HTTPResult) => void;
  io.request.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  const pending = client.verifyDirect();
  await client.logout();
  finish(response(ready));
  await expect(pending).rejects.toThrow('cancelled');
  expect(io.remember).not.toHaveBeenCalled();
  expect(io.request).toHaveBeenCalledTimes(3);
});
test('cleanup failure is distinct from failed remote revocation', async () => {
  const { client, io } = fixture();
  io.clear.mockRejectedValueOnce(new Error('locked'));
  await expect(client.logout()).rejects.toThrow('storage');
  expect(io.clearCookies).toHaveBeenCalled();
});

test('a different account in login or restored session fails closed', async () => {
  const { client, io } = fixture();
  await client.verifyDirect();
  await expect(client.localLogin('another', 'synthetic', '')).rejects.toThrow(
    'invalid',
  );
  expect(io.save).not.toHaveBeenCalled();
  io.load.mockResolvedValue(
    JSON.stringify({
      binding: JSON.stringify(direct),
      username: 'another',
      access: '',
      local,
    }),
  );
  expect(await client.restore()).toBeNull();
  expect(io.syncCookies).not.toHaveBeenCalled();
  expect(io.clear).toHaveBeenCalled();
});
test('a viewer installation error removes the saved session and revokes the local login', async () => {
  const { client, io } = fixture();
  await client.verifyDirect();
  io.syncCookies.mockRejectedValueOnce(new Error('cookie failure'));
  await expect(client.localLogin('Alice', 'synthetic', '')).rejects.toThrow(
    'storage',
  );
  expect(io.request).toHaveBeenLastCalledWith(
    direct.origin + '/auth/logout',
    'POST',
    '',
    local,
    csrf,
    '',
  );
  expect(io.clearCookies).toHaveBeenCalled();
  expect(io.clear).toHaveBeenCalled();
  await expect(client.read('/chat/reply')).rejects.toThrow('expired');
});
test('an HTTPS failure leaves the profile unchanged and provides no raw error text', async () => {
  const { client, io } = fixture();
  io.request.mockRejectedValueOnce(new Error('sensitive'));
  await expect(client.verifyDirect()).rejects.toThrow('connection');
  expect(io.remember).not.toHaveBeenCalled();
});
