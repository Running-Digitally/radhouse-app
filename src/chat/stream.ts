import { decodeBase64, encodeUTF8 } from 'tweetnacl-util';
import { object } from '../auth/transfer';
import { SessionError } from '../auth/types';

export type Preview = {
  id: string;
  text: string;
  note: string;
  activity: string;
};
const progress = new Map([
  ['tool.started', 'Using a tool…'],
  ['tool.completed', 'Reviewing the result…'],
  ['subagent.start', 'Working with another agent…'],
  ['subagent.complete', 'Reviewing the result…'],
  ['run.steered', 'Applying your guidance…'],
  ['run.stopping', 'Stopping…'],
  ['approval.request', 'Waiting for your approval'],
  ['approval.responded', 'Continuing…'],
]);
const finished = new Set([
  'run.completed',
  'run.failed',
  'run.cancelled',
  'run.interrupted',
  'run.error',
]);
const limit = 1048576;
function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new SessionError('invalid');
}

// Split on framing bytes *before* UTF-8 decoding. A native network read may
// end in the middle of a character, line or event, or contain many events.
export class ReplyStream {
  private line: number[] = [];
  private fields: string[] = [];
  private count = 0;
  private sequence = -1;
  private run?: string;
  private closed = false;
  private preview: Preview;
  constructor(
    id: string,
    private change: (next: Preview) => void,
    private end: (expired: boolean) => void,
  ) {
    this.preview = { id, text: '', note: '', activity: '' };
  }
  push(base64: string) {
    if (this.closed) return;
    try {
      for (const byte of decodeBase64(base64)) {
        if (++this.count > limit + 65536) throw new SessionError('invalid');
        if (byte !== 10) {
          this.line.push(byte);
          continue;
        }
        if (this.line.at(-1) === 13) this.line.pop();
        if (this.line.length) {
          this.fields.push(encodeUTF8(Uint8Array.from(this.line)));
          this.line = [];
        } else {
          const lines = this.fields;
          this.fields = [];
          this.count = 0;
          this.frame(lines);
          if (this.closed) return;
        }
      }
    } catch {
      this.finish(false);
    }
  }
  finish(expired: boolean) {
    if (this.closed) return;
    this.closed = true;
    this.end(expired);
  }
  private frame(lines: string[]) {
    const data = lines
      .filter(l => l.startsWith('data:'))
      .map(l => l.slice(5).trimStart());
    if (!data.length) return;
    const item = object(JSON.parse(data.join('\n')));
    const name = item.event;
    const named = lines.find(l => l.startsWith('event:'));
    requireValid(
      typeof name === 'string' && (!named || named.slice(6).trim() === name),
    );
    if (name === 'run.error' && item.error === 'authentication_required') {
      this.finish(true);
      return;
    }
    requireValid(item.request_id === this.preview.id);
    if (item.run_id != null) {
      requireValid(
        typeof item.run_id === 'string' &&
          item.run_id.length <= 200 &&
          (!this.run || item.run_id === this.run),
      );
      this.run = item.run_id;
    }
    if (finished.has(name)) {
      this.finish(false);
      return;
    }
    if (item.seq != null) {
      requireValid(
        typeof item.seq === 'number' &&
          Number.isSafeInteger(item.seq) &&
          item.seq >= 0,
      );
      if (item.seq <= this.sequence) return;
      this.sequence = item.seq;
    }
    if (name === 'message.delta') {
      requireValid(
        typeof item.delta === 'string' &&
          this.preview.text.length + item.delta.length <= limit,
      );
      if (!item.delta) return;
      this.preview = {
        ...this.preview,
        text: this.preview.text + item.delta,
        note: '',
        activity: 'Writing…',
      };
    } else if (name === 'message.interim') {
      requireValid(typeof item.text === 'string' && item.text.length <= limit);
      if (
        item.already_streamed === true ||
        this.preview.text.trimEnd().endsWith(item.text.trim())
      )
        return;
      this.preview = { ...this.preview, note: item.text, activity: 'Working…' };
    } else if (progress.has(name)) {
      this.preview = { ...this.preview, activity: progress.get(name)! };
    } else if (name === 'replay.truncated') {
      this.preview = {
        ...this.preview,
        activity: 'Earlier text unavailable. Waiting for the saved reply…',
      };
      this.change(this.preview);
      this.finish(false);
      return;
    } else return;
    this.change(this.preview);
  }
}
