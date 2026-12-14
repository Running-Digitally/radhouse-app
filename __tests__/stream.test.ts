import { encodeBase64, decodeUTF8 } from 'tweetnacl-util';
import { DeviceEventEmitter, NativeModules } from 'react-native';
import { renderHook, act } from '@testing-library/react-native';
import { ReplyStream } from '../src/chat/stream';
import { useLiveReply } from '../src/chat/useLiveReply';
import { SessionClient } from '../src/auth/client';
import { ReplyEvents } from '../src/auth/types';
import { nativeSessionIO } from '../src/auth/native';
import { server, workspaceTab as id } from '../fixtures/servers';

const bytes = (text: string) => encodeBase64(decodeUTF8(text));
function event(seq: number, name: string, extra: object = {}) {
  return (
    'id: ' +
    seq +
    '\r\nevent: ' +
    name +
    '\r\ndata: ' +
    JSON.stringify({
      event: name,
      request_id: id,
      run_id: 'run-1',
      seq,
      ...extra,
    }) +
    '\r\n\r\n'
  );
}
function reader() {
  const change = jest.fn(),
    end = jest.fn();
  const stream = new ReplyStream(id, change, end);
  const send = (text: string) => stream.push(bytes(text));
  return { stream, send, change, end };
}
test('a native read can split Unicode or line endings and include multiple events', () => {
  const r = reader();
  const first = decodeUTF8(
    ': ready\r\n\r\n' + event(0, 'message.delta', { delta: '🌲 Café' }),
  );
  for (const b of first) r.stream.push(encodeBase64(Uint8Array.of(b)));
  expect(r.change).toHaveBeenCalledWith(
    expect.objectContaining({ text: '🌲 Café' }),
  );
  r.send(
    event(0, 'message.delta', { delta: 'duplicate' }) +
      event(1, 'message.delta', { delta: ' $340' }) +
      event(2, 'run.completed', { output: 'stored separately' }),
  );
  expect(r.change).toHaveBeenCalledTimes(2);
  expect(r.change).toHaveBeenLastCalledWith({
    id,
    text: '🌲 Café $340',
    note: '',
    activity: 'Writing…',
  });
  expect(r.end).toHaveBeenCalledWith(false);
  r.send(event(3, 'message.delta', { delta: 'stale' }));
  r.stream.finish(true);
  expect(r.end).toHaveBeenCalledTimes(1);
});
test('allows public commentary and labels without private reasoning or raw tool details', () => {
  const r = reader();
  r.send(event(1, 'reasoning.available', { text: 'private' }));
  r.send(
    event(2, 'message.interim', {
      text: 'Already sent',
      already_streamed: true,
    }),
  );
  expect(r.change).not.toHaveBeenCalled();
  r.send(event(3, 'message.interim', { text: 'Comparing prices' }));
  r.send(event(4, 'tool.started', { preview: 'private' }));
  expect(r.change).toHaveBeenLastCalledWith({
    id,
    text: '',
    note: 'Comparing prices',
    activity: 'Using a tool…',
  });
  r.send(event(5, 'message.delta', { delta: 'Birch' }));
  r.send(event(6, 'message.interim', { text: 'Birch' }));
  expect(r.change).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(r.change.mock.calls)).not.toContain('private');
  r.send(event(7, 'replay.truncated'));
  expect(r.end).toHaveBeenCalledWith(false);
});
test.each([
  'data: {\n\n',
  event(-1, 'message.delta', { delta: 'bad' }),
  event(1, 'message.delta', { delta: 1 }),
  event(1, 'message.delta', { request_id: 'wrong', delta: 'bad' }),
  event(1, 'message.interim', { text: null }),
  event(1, 'run.failed'),
  event(1, 'message.delta', { run_id: 'another', delta: 'bad' }),
  'event: message.interim\ndata: {"event":"message.delta"}\n\n',
])('unusable streams stop without overwriting the receipt %#', value => {
  const r = reader();
  r.send(event(0, 'run.running'));
  r.send(value);
  expect(r.change).not.toHaveBeenCalled();
  expect(r.end).toHaveBeenCalledWith(false);
});
test('the server can revoke a stream before the next poll', () => {
  const r = reader();
  r.send(
    'event: run.error\ndata: {"event":"run.error","error":"authentication_required"}\n\n',
  );
  expect(r.end).toHaveBeenCalledWith(true);
});
test('a subscription belongs to one activation and is removed on native completion', async () => {
  const native = {
    activate: jest.fn(async () => id),
    clearCookies: jest.fn(),
    addListener: jest.fn(),
    removeListeners: jest.fn(),
    startReplyStream: jest.fn(),
    stopReplyStream: jest.fn(),
  };
  NativeModules.RadhouseHTTP = native;
  const io = await nativeSessionIO(server);
  let close!: (code: number) => void;
  native.startReplyStream.mockReturnValueOnce(
    new Promise<number>(resolve => {
      close = resolve;
    }),
  );
  const events = { bytes: jest.fn(), end: jest.fn() };
  const stop = io.streamReply!(
    id,
    { local: 'session', access: 'access' },
    events,
  );
  const listener = native.startReplyStream.mock.calls[0][2];
  expect(native.startReplyStream).toHaveBeenCalledWith(
    id,
    id,
    listener,
    'access',
    'session',
  );
  DeviceEventEmitter.emit('RadhouseReply', {
    listener: 'stale',
    bytes: 'ignore',
  });
  DeviceEventEmitter.emit('RadhouseReply', { listener, bytes: 'deliver' });
  close(401);
  await Promise.resolve();
  DeviceEventEmitter.emit('RadhouseReply', { listener, bytes: 'late' });
  expect(events.bytes.mock.calls).toEqual([['deliver']]);
  expect(events.end).toHaveBeenCalledWith(401);
  stop();
  expect(native.stopReplyStream).toHaveBeenCalledTimes(1);
});
test('a partial is isolated from saved turns, clears on hide and never leaks to a new view', () => {
  jest.useFakeTimers();
  try {
    const end = jest.fn(),
      stop = jest.fn();
    let receiver!: ReplyEvents;
    const client = {
      streamReply: jest.fn((_: string, e: ReplyEvents) => {
        receiver = e;
        return stop;
      }),
    } as unknown as SessionClient;
    const h = renderHook(
      (props: { active: boolean }) =>
        useLiveReply(client, props.active ? id : undefined, end),
      { initialProps: { active: true } },
    );
    const first = receiver;
    act(() => {
      receiver.bytes(bytes(event(0, 'message.delta', { delta: 'live' })));
      jest.advanceTimersByTime(51);
    });
    expect(h.result.current?.text).toBe('live');
    h.rerender({ active: false });
    expect(h.result.current).toBeUndefined();
    expect(stop).toHaveBeenCalled();
    act(() => first.end(401));
    expect(end).not.toHaveBeenCalled();
    h.rerender({ active: true });
    act(() => {
      receiver.bytes(bytes(event(1, 'message.delta', { delta: 'new' })));
      receiver.end(0);
    });
    expect(h.result.current?.text).toBe('new');
    expect(end).toHaveBeenCalledWith(false);
    h.unmount();
  } finally {
    jest.useRealTimers();
  }
});
