import { decodeUTF8 } from 'tweetnacl-util';
import { SessionError } from '../auth/types';
import { object } from '../auth/transfer';
export const operations = [
  'status',
  'open',
  'resize',
  'output',
  'input',
  'context-scrub',
  'close',
] as const;
export type Operation = (typeof operations)[number];
export type Identity = { terminal_id: string; generation: string };
export type Binding = Identity & { attach_epoch: number };
export type Grid = { cols: number; rows: number };
export type Excerpt = Identity & {
  kind: 'terminal_excerpt';
  label: 'Agent VM terminal';
  captured_at: string;
  source: 'selection' | 'recent';
  text: string;
  truncated: boolean;
};
export type Selection = Pick<Excerpt, 'source' | 'text' | 'truncated'>;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export function check(valid: unknown): asserts valid {
  if (!valid) throw new SessionError('invalid');
}
function counter(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}
export function grid(value: Record<string, unknown>): Grid {
  const { cols, rows } = value;
  check(
    counter(cols) &&
      cols >= 2 &&
      cols <= 2000 &&
      counter(rows) &&
      rows >= 2 &&
      rows <= 1000,
  );
  return { cols, rows };
}
export function status(value: Record<string, unknown>, expected?: Binding) {
  const {
    terminal_id,
    generation,
    attach_epoch,
    state,
    next_cursor,
    last_sequence,
    last_outcome,
  } = value;
  check(state === 'closed' || state === 'open' || state === 'exited');
  check(
    counter(next_cursor) && counter(last_sequence) && counter(attach_epoch),
  );
  check(
    last_outcome === 'uncertain' ||
      last_outcome === 'written' ||
      last_outcome === 'none',
  );
  let binding: Binding | null = null;
  if (terminal_id === null)
    check(state === 'closed' && generation === null && attach_epoch === 0);
  else {
    check(
      typeof terminal_id === 'string' &&
        uuid.test(terminal_id) &&
        typeof generation === 'string' &&
        uuid.test(generation) &&
        attach_epoch > 0,
    );
    binding = { terminal_id, generation, attach_epoch };
  }
  if (expected)
    check(
      terminal_id === expected.terminal_id &&
        generation === expected.generation &&
        attach_epoch === expected.attach_epoch,
    );
  return { binding, state, next_cursor, last_sequence, last_outcome } as const;
}
export function selection(data: unknown): Selection {
  const { source, text, truncated } = object(data);
  check(
    (source === 'selection' || source === 'recent') &&
      typeof truncated === 'boolean' &&
      typeof text === 'string' &&
      text.trim() &&
      text.split('\n').length <= 20 &&
      decodeUTF8(text).length <= 8192,
  );
  return { source, text, truncated };
}
export function excerpt(data: unknown): Excerpt {
  const value = object(data);
  const { terminal_id, generation, kind, label, captured_at } = value;
  check(
    kind === 'terminal_excerpt' &&
      label === 'Agent VM terminal' &&
      typeof terminal_id === 'string' &&
      uuid.test(terminal_id) &&
      typeof generation === 'string' &&
      uuid.test(generation) &&
      typeof captured_at === 'string' &&
      captured_at.length <= 64 &&
      Number.isFinite(Date.parse(captured_at)),
  );
  return {
    terminal_id,
    generation,
    kind,
    label,
    captured_at,
    ...selection(value),
  };
}
