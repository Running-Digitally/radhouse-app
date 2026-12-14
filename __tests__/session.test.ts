import nacl from 'tweetnacl';
import { encodeBase64, decodeBase64, decodeUTF8 } from 'tweetnacl-util';
import { SessionClient } from '../src/auth/client';
import {
  AUDIENCE,
  ISSUER,
  ORIGIN,
  server,
  workspaceTab,
} from '../fixtures/servers';
import { decryptTransfer, object, tokenExpiry } from '../src/auth/transfer';
import { HTTPResult, SessionIO } from '../src/auth/types';
const seed = new Uint8Array(32).fill(17);
const local = 'L'.repeat(43);
const csrf = 'c'.repeat(64);
const now = 1800000000000;
const claims = { iss: ISSUER, aud: [AUDIENCE], exp: now / 1000 + 7200 };
const jwt = (value: object) =>
  `header.${encodeBase64(decodeUTF8(JSON.stringify(value)))}.signature`;
const access = jwt(claims);
const info = {
  username: 'synthetic-owner',
  csrf_token: csrf,
  features: { terminal: true, browser_streaming: true },
};
const response = (body: object, status = 200): HTTPResult => ({
  status,
  body: JSON.stringify(body),
  contentType: 'application/json',
  serviceKey: '',
  sessionToken: '',
});
function transfer() {
  const peer = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(23));
  const client = nacl.box.keyPair.fromSecretKey(seed);
  const nonce = new Uint8Array(24).fill(8);
  const ciphertext = nacl.box(
    decodeUTF8(JSON.stringify({ app_token: access, org_token: 'discard-me' })),
    nonce,
    client.publicKey,
    peer.secretKey,
  );
  return {
    body: encodeBase64(new Uint8Array([...nonce, ...ciphertext])),
    serviceKey: encodeBase64(peer.publicKey)
      .replaceAll('+', '-')
      .replaceAll('/', '_'),
  };
}
function fixture() {
  const io = {
    remember: jest.fn(),
    workspaceTab,
    request: jest.fn(
      async (
        url: string,
        _method: string,
        _access: string,
        session: string,
      ): Promise<HTTPResult> => {
        if (url.startsWith('https://login.cloudflareaccess.org/transfer/')) {
          return { ...response({}), ...transfer() };
        }
        if (url.endsWith('/healthz')) {
          return response({ status: 'ready', scope: 'web' });
        }
        if (url.endsWith('/auth/login')) {
          return { ...response(info), sessionToken: local };
        }
        if (url.endsWith('/auth/logout')) {
          return response({}, 204);
        }
        if (url.endsWith('/auth/session')) {
          return session
            ? response(info)
            : response({ error: 'authentication_required' }, 401);
        }
        return response({ turns: [] });
      },
    ),
    randomBytes: jest.fn(async () => encodeBase64(seed)),
    openBrowser: jest.fn(async () => undefined),
    load: jest.fn(async (): Promise<string | null> => null),
    save: jest.fn(async (_value: string) => undefined),
    clear: jest.fn(async () => undefined),
    syncCookies: jest.fn(async () => undefined),
    clearCookies: jest.fn(async () => undefined),
    now: () => now,
    pause: jest.fn(async () => undefined),
  };
  const client = new SessionClient(io as SessionIO, server);
  const login = async () => {
    await client.accessLogin();
    return client.localLogin('synthetic-owner', 'synthetic-password', '123456');
  };
  return { io, client, login };
}
test.each(['What helps a clear technical draft?', ''])(
  'research enable and revoke reach the authenticated request path: %s',
  async question => {
    const f = fixture();
    await f.login();
    const id = await f.client.newRequestId();
    const action = { action: 'research' as const, revision: 4, question };
    await f.client.commitmentFollowup(id, action);
    expect(f.io.request).toHaveBeenLastCalledWith(
      ORIGIN + '/chat/responsibilities/commitments/' + id,
      'POST',
      access,
      local,
      csrf,
      JSON.stringify(action),
    );
    const calls = f.io.request.mock.calls.length;
    await expect(
      f.client.commitmentFollowup(id, {
        ...action,
        question: 'q'.repeat(301),
      }),
    ).rejects.toThrow('invalid');
    expect(f.io.request).toHaveBeenCalledTimes(calls);
  },
);
test.each([
  ['inference_selection_invalid', 422],
  ['inference_catalog_unavailable', 503],
  ['inference_model_unavailable', 409],
  ['inference_thinking_unavailable', 409],
])(
  'only a matching typed %s rejection permits editing a send',
  async (error, status) => {
    const f = fixture();
    await f.login();
    f.io.request.mockResolvedValueOnce(response({ error }, Number(status)));
    await expect(
      f.client.send(await f.client.newRequestId(), 'draft'),
    ).rejects.toMatchObject({
      kind: 'conflict',
      admissionRejected: true,
    });
  },
);
test.each([
  response({ error: 'inference_model_unavailable' }, 503),
  response({ error: 'message_options_changed' }, 409),
  response({ error: 'conversation_unavailable' }, 503),
  { ...response({}, 409), body: '{' },
  {
    ...response({ error: 'inference_model_unavailable' }, 409),
    contentType: 'text/html',
  },
])('unproven rejection keeps the original request frozen: %#', async result => {
  const f = fixture();
  await f.login();
  f.io.request.mockResolvedValueOnce(result);
  await expect(
    f.client.send(await f.client.newRequestId(), 'draft'),
  ).rejects.toMatchObject({
    admissionRejected: false,
  });
});
test('push capability and mutations are session bound; stale register cannot use a new login', async () => {
  const f = fixture();
  await expect(f.client.pushAvailable()).rejects.toThrow('expired');
  await f.login();
  f.io.request.mockResolvedValueOnce(response({ available: true }));
  expect(await f.client.pushAvailable()).toBe(true);
  f.io.request.mockResolvedValueOnce(response({}, 404));
  expect(await f.client.pushAvailable()).toBe(false);
  f.io.request.mockRejectedValueOnce(new Error('offline'));
  await expect(f.client.pushAvailable()).rejects.toThrow('unavailable');
  const id = await f.client.newRequestId();
  const registration = f.client.pushRegistration(id);
  await registration.register('synthetic-fcm-token-0001', 'ios');
  expect(f.io.request).toHaveBeenLastCalledWith(
    ORIGIN + '/chat/push/devices/' + id,
    'PUT',
    access,
    local,
    csrf,
    JSON.stringify({ token: 'synthetic-fcm-token-0001', platform: 'ios' }),
  );
  await expect(registration.register('bad', 'ios')).rejects.toThrow('invalid');
  expect(() => f.client.pushRegistration('invalid')).toThrow('invalid');
  await f.client.logout();
  await expect(
    registration.register('synthetic-fcm-token-0001', 'ios'),
  ).rejects.toThrow('cancelled');
  f.io.request.mockResolvedValueOnce(response({}, 401));
  await registration.unregister();
  expect(f.io.request).toHaveBeenLastCalledWith(
    ORIGIN + '/chat/push/devices/' + id,
    'DELETE',
    access,
    local,
    csrf,
    '',
  );
  f.io.request.mockResolvedValueOnce(response({}, 503));
  await expect(registration.unregister()).rejects.toThrow('unavailable');
});
test('Access transfer authenticates the app token, discards organization token and binds the app', async () => {
  const f = fixture();
  const session = await f.login();
  expect(session.username).toBe('synthetic-owner');
  expect(f.io.openBrowser).toHaveBeenCalledWith(
    expect.stringContaining(`${ORIGIN}/cdn-cgi/access/cli?`),
  );
  expect(f.io.save).toHaveBeenCalledWith(
    JSON.stringify({
      binding: JSON.stringify(server),
      username: info.username,
      access,
      local,
    }),
  );
  expect(f.io.syncCookies).toHaveBeenCalledWith(access, local);
  expect(
    f.io.request.mock.calls.find(call => call[0].includes('/transfer/')),
  ).toEqual([expect.any(String), 'GET', '', '', '', '']);
});
test('session uses Origin-aware native transport and stable request IDs on explicit retry', async () => {
  const f = fixture();
  await f.login();
  const id = await f.client.newRequestId();
  expect(id).toMatch(/^[a-f0-9-]{14}4/);
  await f.client.send(id, 'Hello');
  await f.client.send(id, 'Hello');
  const calls = f.io.request.mock.calls.filter(c =>
    c[0].endsWith('/chat/messages'),
  );
  expect(calls[0]).toEqual(calls[1]);
  expect(calls[0]).toEqual([
    ORIGIN + '/chat/messages',
    'POST',
    access,
    local,
    csrf,
    JSON.stringify({ request_id: id, text: 'Hello', attachments: [] }),
  ]);
  await f.client.read('/chat/history');
  await expect(f.client.read('https://untrusted.invalid')).rejects.toThrow(
    'invalid',
  );
  await expect(f.client.send('invalid', 'hi')).rejects.toThrow('invalid');
});
test('saved sessions restore only after server authorization and viewer cookie installation', async () => {
  const f = fixture();
  f.io.load.mockResolvedValue(
    JSON.stringify({
      binding: JSON.stringify(server),
      username: info.username,
      access,
      local,
    }),
  );
  expect(await f.client.restore()).toEqual({
    username: info.username,
    features: info.features,
  });
  expect(f.io.syncCookies).toHaveBeenCalledWith(access, local);
});
test('missing and malformed saved credentials fail closed', async () => {
  const f = fixture();
  expect(await f.client.restore()).toBeNull();
  for (const raw of [
    'bad',
    JSON.stringify({ access: 'bad', local }),
    JSON.stringify({ access, local: 'bad' }),
  ]) {
    f.io.load.mockResolvedValue(raw);
    expect(await f.client.restore()).toBeNull();
  }
  expect(f.io.clear).toHaveBeenCalledTimes(3);
});
test('offline restore preserves secure storage while expired sessions clear it', async () => {
  const f = fixture();
  f.io.load.mockResolvedValue(
    JSON.stringify({
      binding: JSON.stringify(server),
      username: info.username,
      access,
      local,
    }),
  );
  f.io.request.mockRejectedValueOnce(new Error('network'));
  await expect(f.client.restore()).rejects.toThrow('unavailable');
  expect(f.io.clear).not.toHaveBeenCalled();
  f.io.request.mockResolvedValueOnce(response({}, 401));
  expect(await f.client.restore()).toBeNull();
  expect(f.io.clear).toHaveBeenCalled();
});
test('logout clears device credentials and viewer data even if remote revocation fails', async () => {
  const f = fixture();
  await f.login();
  f.io.request.mockRejectedValueOnce(new Error('offline'));
  await expect(f.client.logout()).rejects.toThrow('offline');
  expect(f.io.clearCookies).toHaveBeenCalledTimes(2);
  await expect(f.client.read('/chat/history')).rejects.toThrow('expired');
  await expect(f.client.send('x', 'y')).rejects.toThrow('expired');
});
test('a stale local login cannot reinstall credentials after logout', async () => {
  const f = fixture();
  await f.client.accessLogin();
  let finish!: (r: HTTPResult) => void;
  f.io.request.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  const pending = f.client.localLogin(info.username, 'password', '123456');
  await f.client.logout();
  finish({ ...response(info), sessionToken: local });
  await expect(pending).rejects.toThrow('cancelled');
  expect(f.io.save).not.toHaveBeenCalled();
});
test('logout ordered after a pending secure save wins and clears credentials', async () => {
  const f = fixture();
  await f.client.accessLogin();
  let finish!: () => void;
  f.io.save.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = () => resolve(undefined);
      }),
  );
  const pending = f.client.localLogin(info.username, 'password', '123456');
  for (let i = 0; i < 12; i++) {
    await Promise.resolve();
  }
  const logout = f.client.logout();
  finish();
  await expect(pending).rejects.toThrow('cancelled');
  await logout;
  expect(f.io.syncCookies).not.toHaveBeenCalled();
  expect(f.io.clearCookies).toHaveBeenCalledTimes(2);
});
test.each([301, 302, 307, 401, 403, 409, 500])(
  'request status %s never authorizes a response',
  async status => {
    const f = fixture();
    await f.login();
    f.io.request.mockResolvedValueOnce(response({}, status));
    await expect(f.client.read('/chat/history')).rejects.toThrow(
      status === 409 ? 'conflict' : status === 500 ? 'unavailable' : 'expired',
    );
  },
);
test.each([
  { body: 'not json', contentType: 'application/json' },
  { body: '{}', contentType: 'text/html' },
  { body: '[]', contentType: 'application/json' },
])('invalid response body is rejected: %s', async patch => {
  const f = fixture();
  await f.login();
  f.io.request.mockResolvedValueOnce({ ...response({}), ...patch });
  await expect(f.client.read('/chat/history')).rejects.toThrow('invalid');
});
test('local login requires Access, valid credentials, server csrf and a validated session cookie', async () => {
  const f = fixture();
  await expect(
    f.client.localLogin(info.username, 'pw', '123456'),
  ).rejects.toThrow('credentials');
  await f.client.accessLogin();
  await expect(f.client.localLogin(info.username, 'pw', 'bad')).rejects.toThrow(
    'credentials',
  );
  f.io.request.mockResolvedValueOnce(response({}, 403));
  await expect(
    f.client.localLogin(info.username, 'pw', '123456'),
  ).rejects.toThrow('credentials');
  for (const result of [
    response(info),
    { ...response({ ...info, csrf_token: 'bad' }), sessionToken: local },
    {
      ...response({ ...info, features: { bad: 'true' } }),
      sessionToken: local,
    },
  ]) {
    f.io.request.mockResolvedValueOnce(result);
    await expect(
      f.client.localLogin(info.username, 'pw', '123456'),
    ).rejects.toThrow('invalid');
  }
});
test('Access login retries transient polling, rejects redirects, and can be cancelled', async () => {
  const f = fixture();
  f.io.request
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(response({}, 404));
  await f.client.accessLogin();
  expect(f.io.pause).toHaveBeenCalledTimes(2);
  f.io.request.mockResolvedValueOnce(response({}, 302));
  await expect(f.client.accessLogin()).rejects.toThrow('unavailable');
  let finish!: (r: HTTPResult) => void;
  f.io.request.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  const pending = f.client.accessLogin();
  for (let i = 0; i < 12; i++) {
    await Promise.resolve();
  }
  await f.client.logout();
  finish({ ...response({}), ...transfer() });
  await expect(pending).rejects.toThrow('cancelled');
});
test('invalid transfer, unhealthy origin and bad randomness cannot establish Access', async () => {
  const f = fixture();
  f.io.randomBytes.mockResolvedValueOnce('');
  await expect(f.client.accessLogin()).rejects.toThrow('invalid');
  f.io.request.mockResolvedValueOnce(response({}));
  await expect(f.client.accessLogin()).rejects.toThrow('invalid');
  f.io.request
    .mockResolvedValueOnce({ ...response({}), ...transfer() })
    .mockResolvedValueOnce(response({ status: 'wrong' }));
  await expect(f.client.accessLogin()).rejects.toThrow('incompatible');
  f.io.randomBytes.mockResolvedValueOnce('');
  await expect(f.client.newRequestId()).rejects.toThrow('invalid');
});
test('transfer claims and encrypted data reject foreign or malformed input', () => {
  expect(tokenExpiry(access, now, server.access)).toBe(claims.exp * 1000);
  for (const value of [null, [], 1]) {
    expect(() => object(value)).toThrow('invalid');
  }
  for (const token of [
    'bad',
    jwt({ ...claims, iss: 'foreign' }),
    jwt({ ...claims, aud: 'foreign' }),
    jwt({ ...claims, exp: now / 1000 }),
    jwt({ ...claims, exp: 'forever' }),
  ]) {
    expect(() => tokenExpiry(token, now, server.access)).toThrow('expired');
  }
  const t = transfer();
  expect(
    decryptTransfer(t.body, t.serviceKey, decodeBase64(encodeBase64(seed))),
  ).toBe(access);
  expect(() => decryptTransfer('x'.repeat(65537), '', seed)).toThrow('invalid');
  expect(() => decryptTransfer(t.body, 'bad', seed)).toThrow('invalid');
  expect(() =>
    decryptTransfer(t.body, t.serviceKey, new Uint8Array(32)),
  ).toThrow('invalid');
});

test('model discovery and per-message thinking use the authenticated server contract', async () => {
  const f = fixture();
  await f.login();
  await f.client.read('/chat/inference');
  await f.client.read('/chat/inference?refresh=true');
  await expect(
    f.client.read('/chat/inference?url=https://example.com'),
  ).rejects.toThrow('invalid');
  const id = await f.client.newRequestId();
  const selection = {
    provider: 'custom:openai',
    model: 'gpt-6.1-sol',
    thinking: 'max',
  };
  await f.client.send(id, 'Synthetic model check', selection);
  expect(f.io.request).toHaveBeenLastCalledWith(
    ORIGIN + '/chat/messages',
    'POST',
    access,
    local,
    csrf,
    JSON.stringify({
      request_id: id,
      text: 'Synthetic model check',
      attachments: [],
      inference: selection,
    }),
  );
});

test('standing responsibility controls require a session and send bounded CSRF-protected decisions', async () => {
  const f = fixture();
  const id = '58e8f3dd-cd82-48a4-9df9-63c3a15b310f';
  await expect(f.client.commitmentControl(true)).rejects.toThrow('expired');
  await f.login();
  await f.client.commitmentControl(true);
  expect(f.io.request).toHaveBeenLastCalledWith(
    ORIGIN + '/chat/responsibilities/commitments',
    'POST',
    access,
    local,
    csrf,
    JSON.stringify({ active: true }),
  );
  await f.client.commitmentDecision(id, 'dismissed');
  expect(f.io.request).toHaveBeenLastCalledWith(
    ORIGIN + '/chat/responsibilities/commitments/' + id,
    'POST',
    access,
    local,
    csrf,
    JSON.stringify({ decision: 'dismissed' }),
  );
  await expect(
    f.client.commitmentDecision('../other', 'confirmed'),
  ).rejects.toThrow('invalid');
  await f.client.read('/chat/responsibilities/commitments/' + id);
  await expect(
    f.client.read('/chat/responsibilities/commitments/' + id + '?owner=other'),
  ).rejects.toThrow('invalid');
});

test('agent notification opt-in requires backend support before registration', async () => {
  const f = fixture();
  await f.login();
  const id = await f.client.newRequestId();
  const registration = f.client.pushRegistration(id, true);
  f.io.request.mockResolvedValueOnce(response({ available: true }));
  await expect(
    registration.register('synthetic-fcm-token-0001', 'ios'),
  ).rejects.toThrow('unsupported');
  f.io.request.mockResolvedValueOnce(
    response({ available: true, commitments: true }),
  );
  await registration.register('synthetic-fcm-token-0001', 'ios');
  expect(f.io.request).toHaveBeenLastCalledWith(
    ORIGIN + '/chat/push/devices/' + id,
    'PUT',
    access,
    local,
    csrf,
    JSON.stringify({
      token: 'synthetic-fcm-token-0001',
      platform: 'ios',
      commitments: true,
    }),
  );
});

test('terminal requests pin the server, CSRF credential and native tab, scrubbing precedes send', async () => {
  const f = fixture();
  await expect(f.client.terminal('status')).rejects.toThrow('expired');
  await f.login();
  await expect(f.client.terminal('../auth' as never)).rejects.toThrow(
    'invalid',
  );
  await f.client.terminal('output', { tab_id: 'spoof', cursor: 4 });
  expect(f.io.request).toHaveBeenLastCalledWith(
    ORIGIN + '/chat/terminal/output',
    'POST',
    access,
    local,
    csrf,
    JSON.stringify({ tab_id: workspaceTab, cursor: 4 }),
  );
  const id = await f.client.newRequestId();
  const context = {
    kind: 'terminal_excerpt',
    label: 'Agent VM terminal',
    captured_at: new Date().toISOString(),
    source: 'selection',
    truncated: false,
    text: 'reviewed',
    terminal_id: id,
    generation: workspaceTab,
  } as const;
  await f.client.send(id, 'explain', null, context);
  const sent = f.io.request.mock.calls.at(-1) as unknown as string[];
  f.io.request.mockResolvedValueOnce(
    response({ error: 'terminal_unavailable' }, 503),
  );
  await expect(
    f.client.send(id, 'explain', null, context),
  ).rejects.toMatchObject({ kind: 'excerpt', admissionRejected: true });
  expect(sent.slice(0, 5)).toEqual([
    ORIGIN + '/chat/messages',
    'POST',
    access,
    local,
    csrf,
  ]);
  expect(JSON.parse(sent[5])).toEqual({
    request_id: id,
    text: 'explain',
    attachments: [],
    terminal_context: context,
  });
  await expect(
    f.client.send(id, 'explain', null, { ...context, text: 'x'.repeat(8193) }),
  ).rejects.toThrow('invalid');
});

test('stream subscription is authenticated and fenced on replacement and logout', async () => {
  const f = fixture(),
    id = workspaceTab;
  const events = { bytes: jest.fn(), end: jest.fn() };
  expect(() => f.client.streamReply(id, events)).toThrow('expired');
  await f.login();
  expect(() => f.client.streamReply('other/host', events)).toThrow('invalid');
  expect(() => f.client.streamReply(id, events)).toThrow('unsupported');
  const stop = jest.fn();
  const streamReply = jest.fn(
    (
      _id: string,
      _auth: unknown,
      _events: Parameters<SessionClient['streamReply']>[1],
    ) => stop,
  );
  Object.assign(f.io, { streamReply });
  f.client.streamReply(id, events);
  expect(streamReply).toHaveBeenCalledWith(
    id,
    { access, local },
    expect.anything(),
  );
  const prior = streamReply.mock.calls[0][2];
  prior.bytes('first');
  f.client.streamReply(id, events);
  prior.end(401);
  prior.bytes('replaced');
  const current = streamReply.mock.calls[1][2];
  current.end(200);
  await f.client.logout();
  current.bytes('stale');
  expect(stop).toHaveBeenCalledTimes(2);
  expect(events.bytes.mock.calls).toEqual([['first']]);
  expect(events.end.mock.calls).toEqual([[200]]);
});

describe('owner-reviewed workspace skills', () => {
  const skill = {
    name: 'trip-brief',
    description: 'Choose a cabin',
    instructions: 'Compare fees.',
  };
  test('same workspace, session and CSRF for confirmation and creation, no credentials in the skill', async () => {
    const { io, client, login } = fixture();
    await expect(client.skills()).rejects.toMatchObject({ kind: 'expired' });
    await login();
    io.request.mockResolvedValueOnce(
      response({
        ...info,
        features: { skills: true },
        assurance_until: '2027-01-01T02:03:00.123456+00:00',
      }),
    );
    await client.confirmSkillOwner(
      info.username,
      'synthetic-owner-password',
      '123456',
    );
    expect(io.request).toHaveBeenLastCalledWith(
      ORIGIN + '/auth/reauthenticate',
      'POST',
      access,
      local,
      csrf,
      JSON.stringify({
        password: 'synthetic-owner-password',
        totp_code: '123456',
      }),
    );
    io.request.mockResolvedValueOnce(
      response({ state: 'installed', name: skill.name }),
    );
    await expect(client.saveSkill(skill)).resolves.toBe(skill.name);
    expect(io.request).toHaveBeenLastCalledWith(
      ORIGIN + '/connections/skills',
      'POST',
      access,
      local,
      csrf,
      JSON.stringify(skill),
    );
    io.request.mockResolvedValueOnce(response({ skills: [skill] }));
    await expect(client.skills()).resolves.toEqual([
      { name: skill.name, description: skill.description },
    ]);
    expect(io.request).toHaveBeenLastCalledWith(
      ORIGIN + '/connections/skills',
      'GET',
      access,
      local,
      csrf,
      '',
    );
    expect(JSON.stringify(io.save.mock.calls)).not.toContain(
      'synthetic-owner-password',
    );
    await client.logout();
    await expect(client.saveSkill(skill)).rejects.toMatchObject({
      kind: 'expired',
    });
    await expect(
      client.confirmSkillOwner('owner', 'pass', ''),
    ).rejects.toMatchObject({ kind: 'expired' });
  });
  test('only an exact receipt confirms installation and an assurance challenge preserves the session', async () => {
    const { io, client, login } = fixture();
    await login();
    for (const body of [
      { state: 'installed', name: 'another' },
      { name: skill.name, state: 'pending' },
      {},
    ]) {
      io.request.mockResolvedValueOnce(response(body));
      await expect(client.saveSkill(skill)).rejects.toMatchObject({
        reason: 'skill_unverified',
      });
    }
    io.request.mockResolvedValueOnce(
      response({ error: 'reauthentication_required' }, 403),
    );
    await expect(client.saveSkill(skill)).rejects.toMatchObject({
      reason: 'reauthentication_required',
    });
    io.request.mockResolvedValueOnce(
      response({ error: 'invalid_credentials' }, 401),
    );
    await expect(
      client.confirmSkillOwner('owner', 'wrong', '123456'),
    ).rejects.toMatchObject({ kind: 'credentials' });
    io.request.mockResolvedValueOnce(
      response({ ...info, username: 'another' }),
    );
    await expect(
      client.confirmSkillOwner('owner', 'pass', ''),
    ).rejects.toMatchObject({ kind: 'expired' });
    io.request.mockResolvedValueOnce(
      response({ error: 'authentication_required' }, 401),
    );
    await expect(client.skills()).rejects.toMatchObject({ kind: 'expired' });
    io.request.mockResolvedValueOnce(
      response({ error: 'skill_unavailable' }, 409),
    );
    await expect(
      client.send(await client.newRequestId(), '/skill trip-brief request'),
    ).rejects.toMatchObject({ kind: 'skill', admissionRejected: true });
  });
});

test('biometrics seal one server session and sign only a fresh skill challenge', async () => {
  const { io, client, login } = fixture();
  await login();
  const raw = io.save.mock.calls[0][0];
  let stored = raw;
  let sealed = { session: '', seed: '' };
  const vault = {
    label: jest.fn(async () => 'Face ID'),
    write: jest.fn(async (session: string, key: string) => {
      sealed = { session, seed: key };
    }),
    read: jest.fn(async () => sealed),
    clear: jest.fn(async () => undefined),
  };
  Object.assign(io, { vault });
  io.load.mockImplementation(async () => stored);
  io.save.mockImplementation(async value => {
    stored = value;
  });
  expect(await client.biometricLabel()).toBe('Face ID');
  io.request.mockResolvedValueOnce(response({ verify: false }));
  expect(await client.skillPreference()).toBe(false);
  io.request.mockResolvedValueOnce(response({ verify: true }));
  expect(await client.skillPreference(true)).toBe(true);
  io.request.mockResolvedValueOnce(
    response({ error: 'reauthentication_required' }, 403),
  );
  await expect(client.skillPreference(false)).rejects.toMatchObject({
    reason: 'reauthentication_required',
  });
  io.request.mockResolvedValueOnce(response({ enabled: true }));
  await client.setBiometrics(true);
  expect(stored).not.toContain(local);
  expect(sealed.session).toBe(raw);
  const next = new SessionClient(io as SessionIO, server);
  await expect(next.restore()).rejects.toMatchObject({ kind: 'locked' });
  expect(vault.read).not.toHaveBeenCalled();
  expect((await next.restore(true))?.username).toBe(info.username);
  await next.unlockSaved();
  const challenge = 'c'.repeat(43);
  io.request
    .mockResolvedValueOnce(response({ challenge }))
    .mockResolvedValueOnce(response({ verified: true }));
  await next.verifySkillBiometrics();
  const calls = io.request.mock.calls as unknown as string[][];
  const { signature } = JSON.parse(calls[calls.length - 1][5]);
  const data = decodeUTF8(
    'radhouse-skill-v1\n' + server.origin + '\n' + challenge,
  );
  expect(
    nacl.sign.detached.verify(
      data,
      decodeBase64(signature),
      nacl.sign.keyPair.fromSeed(seed).publicKey,
    ),
  ).toBe(true);
  io.request.mockResolvedValueOnce(response({ challenge: 'bad' }));
  await expect(next.verifySkillBiometrics()).rejects.toMatchObject({
    kind: 'invalid',
  });
  sealed.session = JSON.stringify({ ...JSON.parse(raw), binding: 'foreign' });
  await expect(next.unlockSaved()).rejects.toMatchObject({ kind: 'locked' });
  sealed.session = raw;
  io.request.mockResolvedValueOnce(response({ enabled: false }));
  await next.setBiometrics(false);
  expect(stored).toBe(raw);
  expect(vault.clear).toHaveBeenCalled();
  expect(next.biometricsEnabled).toBe(false);
});

test('cancellation and failed storage never complete biometric enrollment', async () => {
  const { io, client, login } = fixture();
  await login();
  const raw = io.save.mock.calls[0][0];
  io.load.mockResolvedValue(raw);
  const vault = {
    write: jest.fn(async () => {
      throw new Error('cancelled');
    }),
    clear: jest.fn(),
  };
  Object.assign(io, { vault });
  io.request.mockResolvedValueOnce(response({ enabled: true }));
  await expect(client.setBiometrics(true)).rejects.toThrow('cancelled');
  expect(client.biometricsEnabled).toBe(false);
  expect(vault.clear).toHaveBeenCalled();
  expect(io.save).toHaveBeenCalledTimes(1);
});
