import { TerminalSession, Fence } from '../src/terminal/session';
import { grid, selection, status } from '../src/terminal/protocol';
import type { SessionClient } from '../src/auth/client';
import { SessionError } from '../src/auth/types';
import { workspaceTab } from '../fixtures/servers';
const { createHash } = require('node:crypto');
import vendor from '../src/terminal/vendor.json';
import manifest from '../src/terminal/versions.json';

const id = {
  terminal_id: workspaceTab,
  generation: '00000000-0000-4000-8000-000000000001',
  attach_epoch: 2,
};
const live = {
  ...id,
  state: 'open',
  last_sequence: 3,
  last_outcome: 'written',
  next_cursor: 4,
};
function fixture() {
  const call = jest.fn(
    async (
      op: string,
      data: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
      if (op === 'context-scrub')
        return {
          ...data,
          label: 'Agent VM terminal',
          kind: 'terminal_excerpt',
          text: 'masked',
        };
      if (op === 'input') return { ...live, last_sequence: data.sequence };
      if (op === 'output')
        return { ...live, data_b64: 'YWJjZA==', truncated: false };
      if (op === 'close') return { ...live, state: 'closed' };
      return live;
    },
  );
  const client = {
    terminal: call,
    newRequestId: async () => workspaceTab,
  } as unknown as SessionClient;
  const sink = { phase: jest.fn(), output: jest.fn(), expired: jest.fn() };
  const fence: Fence = {};
  const session = new TerminalSession(client, fence, sink);
  return { session, call, sink, fence };
}
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());
test('the shipped browser assets match the pinned upstream distribution', () => {
  const hash = (s: string) => createHash('sha256').update(s).digest('hex');
  expect(hash(vendor.xterm)).toBe(manifest.files['xterm.js']);
  expect(hash(vendor.fit)).toBe(manifest.files['addon-fit.js']);
  expect(hash(vendor.css)).toBe(manifest.files['xterm.css']);
});
test('opening is explicit, output follows the cursor, resize and close are bound to this shell', async () => {
  const { session, call, sink } = fixture();
  await session.resize(grid({ rows: 18, cols: 38 }));
  await session.connect(true);
  expect(call).toHaveBeenCalledWith('open', {
    request_id: workspaceTab,
    rows: 18,
    cols: 38,
  });
  await jest.advanceTimersByTimeAsync(17);
  expect(call).toHaveBeenCalledWith('output', {
    ...id,
    cursor: 0,
    wait_ms: 12000,
  });
  expect(call).toHaveBeenCalledWith('output', {
    ...id,
    cursor: 4,
    wait_ms: 12000,
  });
  expect(sink.output).toHaveBeenCalledWith('YWJjZA==', false);
  await session.resize({ rows: 25, cols: 45 });
  expect(call).toHaveBeenCalledWith('resize', { ...id, rows: 25, cols: 45 });
  await session.close();
  expect(call).toHaveBeenCalledWith('close', id);
  expect(sink.phase).toHaveBeenLastCalledWith('closed');
  await jest.advanceTimersByTimeAsync(5000);
  expect(call).toHaveBeenCalledTimes(5);
});
test('serializes Unicode and escape sequences and never writes while hidden', async () => {
  const { session, call } = fixture();
  await session.connect();
  session.input('é');
  await session.input('\x1b[A');
  expect(call.mock.calls.slice(1)).toEqual([
    ['input', { ...id, sequence: 4, data_b64: 'w6k=' }],
    ['input', { ...id, sequence: 5, data_b64: 'G1tB' }],
  ]);
  session.dispose();
  session.input('no');
  expect(call).toHaveBeenCalledTimes(3);
});
test.each([
  { last_outcome: 'uncertain' },
  { last_sequence: 1 },
  { attach_epoch: 9 },
  { generation: workspaceTab },
  null,
])(
  'blocks queued input on a missing or mismatched acknowledgement %j',
  async mismatch => {
    const { session, call, sink, fence } = fixture();
    await session.connect();
    if (mismatch)
      call.mockResolvedValueOnce({ ...live, last_sequence: 4, ...mismatch });
    else call.mockRejectedValueOnce(Error('lost'));
    session.input('one');
    await session.input('two');
    expect(sink.phase).toHaveBeenLastCalledWith('uncertain');
    expect(fence.generation).toBe(id.generation);
    session.dispose();
    await session.connect();
    expect(sink.phase).toHaveBeenLastCalledWith('uncertain');
    session.input('three');
    await session.connect(true);
    expect(fence.generation).toBeUndefined();
    expect(call.mock.calls.filter(([op]) => op === 'input')).toHaveLength(1);
  },
);
test('locking during a write discards queued bytes and preserves the fence', async () => {
  const { session, call, fence } = fixture();
  await session.connect();
  const waiting = session.input('one');
  session.input('two');
  await Promise.resolve();
  session.dispose();
  await waiting;
  expect(fence.generation).toBe(id.generation);
  expect(call).toHaveBeenCalledTimes(2);
});
test('only returns scrubbed text for the current shell, never raw data or unrelated fields', async () => {
  const { session, call } = fixture();
  await session.connect();
  const pick = { source: 'recent', text: 'sensitive', truncated: false };
  expect(await session.review({ ...pick, extra: 'drop' })).toMatchObject({
    text: 'masked',
    source: 'recent',
    generation: id.generation,
  });
  expect(call.mock.calls[1][1]).not.toHaveProperty('extra');
  const pending = session.review(pick);
  session.dispose();
  await expect(pending).rejects.toThrow('invalid');
  await expect(session.review(pick)).rejects.toThrow();
});
test('wrong tab attachment, stale output after unmount, and expired sessions never display bytes', async () => {
  const { session, call, sink } = fixture();
  await session.connect();
  call.mockResolvedValueOnce({
    ...live,
    attach_epoch: 3,
    data_b64: 'QQ==',
    truncated: false,
  });
  await jest.advanceTimersByTimeAsync(1);
  expect(sink.phase).toHaveBeenLastCalledWith('offline');
  expect(sink.output).not.toHaveBeenCalled();
  call.mockRejectedValueOnce(new SessionError('expired'));
  await session.connect();
  expect(sink.expired).toHaveBeenCalledTimes(1);
  const pending = session.connect();
  session.dispose();
  await pending;
  await jest.advanceTimersByTimeAsync(30);
  expect(sink.output).not.toHaveBeenCalled();
});
test('handles exited shells, unavailable resize and failed close', async () => {
  const { session, call, sink } = fixture();
  await session.connect();
  call.mockResolvedValueOnce({
    ...live,
    state: 'exited',
    data_b64: '',
    truncated: false,
  });
  await jest.advanceTimersByTimeAsync(1);
  expect(sink.phase).toHaveBeenLastCalledWith('exited');
  session.input('ignored');
  call.mockRejectedValueOnce(Error());
  await session.close();
  expect(sink.phase).toHaveBeenLastCalledWith('offline');
  await session.connect();
  call.mockRejectedValueOnce(Error());
  await session.resize({ cols: 40, rows: 8 });
  expect(sink.phase).toHaveBeenLastCalledWith('offline');
});
test('checks byte and line limits, identity and grid bounds', () => {
  for (const text of ['', 'x\n'.repeat(21), 'é'.repeat(4097)])
    expect(() =>
      selection({ source: 'recent', text, truncated: false }),
    ).toThrow();
  expect(() => grid({ rows: 1, cols: 12 })).toThrow();
  expect(() => status({ ...live, generation: 'bad' })).toThrow();
  expect(() => status({ ...live, last_sequence: -1 })).toThrow();
});
