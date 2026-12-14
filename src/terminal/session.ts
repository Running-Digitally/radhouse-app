import { decodeUTF8, encodeBase64 } from 'tweetnacl-util';
import type { SessionClient } from '../auth/client';
import { SessionError } from '../auth/types';
import {
  Binding,
  Grid,
  Excerpt,
  check,
  status,
  selection,
  excerpt,
} from './protocol';

export type Phase =
  | 'checking'
  | 'closed'
  | 'open'
  | 'exited'
  | 'offline'
  | 'uncertain';
type Sink = {
  phase: (p: Phase) => void;
  output: (bytes: string, truncated: boolean) => void;
  expired: () => void;
};
// Retain the write fence if a tab is hidden or the phone locks mid-command.
// Only a deliberate reattachment can clear it for the same shell.
export type Fence = { generation?: string };

export class TerminalSession {
  private epoch = 0;
  private binding: Binding | null = null;
  private phase: Phase = 'checking';
  private timer?: ReturnType<typeof setTimeout>;
  private sequence = 0;
  private cursor = 0;
  private size: Grid = { cols: 80, rows: 24 };
  private writing = Promise.resolve();
  private queued = 0;
  private paused = false;
  constructor(
    private client: SessionClient,
    private fence: Fence,
    private sink: Sink,
  ) {}
  private update(p: Phase) {
    this.phase = p;
    this.sink.phase(p);
  }
  dispose() {
    this.epoch++;
    clearTimeout(this.timer);
    this.binding = null;
    this.paused = true;
  }
  private fail(epoch: number, e: unknown) {
    if (epoch !== this.epoch) return;
    if (e instanceof SessionError && e.kind === 'expired') {
      this.dispose();
      this.sink.expired();
      return;
    }
    this.dispose();
    this.update('offline');
  }
  async connect(open = false) {
    this.dispose();
    this.paused = false;
    const epoch = this.epoch;
    this.cursor = 0;
    this.update('checking');
    try {
      const payload = open
        ? { request_id: await this.client.newRequestId(), ...this.size }
        : {};
      if (epoch !== this.epoch) return;
      const value = status(
        await this.client.terminal(open ? 'open' : 'status', payload),
      );
      if (epoch !== this.epoch) return;
      const id = value.binding;
      if (!id || value.state === 'closed') {
        this.update('closed');
        return;
      }
      this.binding = id;
      this.sequence = value.last_sequence;
      if (open) this.fence.generation = undefined;
      const blocked =
        !open &&
        (this.fence.generation === id.generation ||
          value.last_outcome === 'uncertain');
      this.update(
        value.state === 'open' && blocked ? 'uncertain' : value.state,
      );
      this.schedule(epoch, 0);
    } catch (error) {
      this.fail(epoch, error);
    }
  }
  private schedule(epoch: number, delay: number) {
    this.timer = setTimeout(() => this.poll(epoch), delay);
  }
  private async poll(epoch: number) {
    const id = this.binding;
    if (!id || epoch !== this.epoch) return;
    try {
      const result = await this.client.terminal('output', {
        ...id,
        cursor: this.cursor,
        wait_ms: 12000,
      });
      if (epoch !== this.epoch) return;
      const value = status(result, id);
      const data = result.data_b64;
      check(
        typeof data === 'string' &&
          data.length <= 87384 &&
          data.length % 4 === 0 &&
          /^[a-zA-Z0-9+/]*={0,2}$/.test(data) &&
          typeof result.truncated === 'boolean' &&
          value.next_cursor >= this.cursor,
      );
      if (value.state === 'closed') {
        this.dispose();
        this.update('closed');
        return;
      }
      this.cursor = value.next_cursor;
      if (data || result.truncated) this.sink.output(data, result.truncated);
      if (value.state === 'exited') this.update('exited');
      if (value.state === 'open' || data) this.schedule(epoch, data ? 16 : 200);
    } catch (error) {
      this.fail(epoch, error);
    }
  }
  async resize(size: Grid) {
    this.size = size;
    const id = this.binding,
      epoch = this.epoch;
    if (!id || this.phase !== 'open') return;
    try {
      const value = await this.client.terminal('resize', { ...id, ...size });
      status(value, id);
    } catch (error) {
      this.fail(epoch, error);
    }
  }
  input(text: string) {
    const id = this.binding,
      epoch = this.epoch;
    if (!id || this.paused || this.phase !== 'open' || !text) return;
    const bytes = decodeUTF8(text);
    if (!bytes.length || bytes.length > 65536 || this.queued >= 512) {
      this.fence.generation = id.generation;
      this.update('uncertain');
      return;
    }
    this.queued++;
    this.writing = this.writing.then(async () => {
      this.queued--;
      if (epoch !== this.epoch || this.phase !== 'open') return;
      const sequence = ++this.sequence;
      this.fence.generation = id.generation;
      try {
        const result = await this.client.terminal('input', {
          ...id,
          sequence,
          data_b64: encodeBase64(bytes),
        });
        const value = status(result, id);
        check(
          value.last_sequence === sequence && value.last_outcome === 'written',
        );
        if (epoch === this.epoch && this.phase === 'open')
          this.fence.generation = undefined;
      } catch (error) {
        if (epoch !== this.epoch) return;
        if (error instanceof SessionError && error.kind === 'expired')
          this.fail(epoch, error);
        else this.update('uncertain');
      }
    });
    return this.writing;
  }
  async review(data: unknown): Promise<Excerpt> {
    const id = this.binding,
      epoch = this.epoch;
    check(id);
    const payload = {
      terminal_id: id.terminal_id,
      generation: id.generation,
      ...selection(data),
      captured_at: new Date().toISOString(),
    };
    try {
      const result = excerpt(
        await this.client.terminal('context-scrub', payload),
      );
      check(
        epoch === this.epoch &&
          result.terminal_id === id.terminal_id &&
          result.generation === id.generation &&
          result.captured_at === payload.captured_at &&
          result.source === payload.source &&
          result.truncated === payload.truncated,
      );
      return result;
    } catch (error) {
      if (error instanceof SessionError && error.kind === 'expired')
        this.fail(epoch, error);
      throw error;
    }
  }
  async close() {
    const id = this.binding;
    if (!id) return;
    this.dispose();
    this.update('checking');
    const epoch = this.epoch;
    try {
      const result = status(await this.client.terminal('close', id), id);
      check(result.state === 'closed');
      if (epoch === this.epoch) {
        this.fence.generation = undefined;
        this.update('closed');
      }
    } catch (error) {
      this.fail(epoch, error);
    }
  }
}
