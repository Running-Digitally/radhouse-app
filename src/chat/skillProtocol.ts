import { decodeUTF8 } from 'tweetnacl-util';
import { object } from '../auth/transfer';
import { SessionError } from '../auth/types';

export type SkillInfo = { name: string; description: string };
export type Skill = SkillInfo & { instructions: string };
export type SkillPanel =
  | { page: 'list' }
  | { page: 'edit'; draft: Skill; review: boolean; confirm?: boolean }
  | { page: 'saved'; name: string };

const slug = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const emptySkill: Skill = {
  name: '',
  description: '',
  instructions: '',
};
export const skillErrors = {
  skill_conflict:
    'That name is taken. Choose a different name to keep both skills.',
  skill_blocked:
    'Hermes declined this skill. Check for commands or secrets before trying again.',
  skill_location_managed:
    'Your server manages the skill directory. Ask the operator to install this draft.',
  skill_pending:
    'Hermes needs a separate approval. Check pending changes with your operator.',
  invalid_skill:
    'Check the name and purpose. Use plain Markdown without inline shell commands.',
  managed_by_host: 'Your server manages skill installation.',
  setup_in_progress:
    'Another settings change is in progress. Wait for it to finish and try again.',
  skill_unverified:
    'Couldn’t confirm the save. Check Skills before trying again.',
  reauthentication_required: 'Confirm your identity to save this skill.',
};
export class SkillError extends Error {
  constructor(readonly reason: keyof typeof skillErrors) {
    super(skillErrors[reason]);
  }
}

export function readSkills(data: Record<string, unknown>): SkillInfo[] {
  const seen = new Set<string>();
  if (!Array.isArray(data.skills) || data.skills.length > 4096)
    throw new SessionError('invalid');
  return data.skills.map(row => {
    const { name, description } = object(row);
    if (
      typeof name !== 'string' ||
      !slug.test(name) ||
      seen.has(name) ||
      typeof description !== 'string' ||
      !description.trim() ||
      [...description].length > 60 ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(description)
    )
      throw new SessionError('invalid');
    seen.add(name);
    return { name, description };
  });
}

// Only a complete, explicitly labelled Markdown fence can offer review.
export function skillDraft(text: string): Skill | undefined {
  if (!text.includes('```skill')) return;
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex(line => line.trim() === '```skill');
  if (start < 0) return;
  const end = lines.findIndex(
    (line, index) => index > start && line.trim() === '```',
  );
  if (end < 0) return;
  let i = start + 1;
  if (lines[i] === '---') i++;
  if (
    !lines[i]?.startsWith('name:') ||
    !lines[i + 1]?.startsWith('description:') ||
    i + 2 >= end
  )
    return;
  const name = lines[i++].slice(5).trim(),
    description = lines[i++].slice(12).trim();
  if (lines[i] === '---') i++;
  const instructions = lines.slice(i, end).join('\n').trim();
  return instructions ? { name, description, instructions } : undefined;
}

export function prepareSkill(input: Skill): Skill {
  const name = input.name.trim(),
    description = input.description.trim().replace(/\s+/g, ' '),
    instructions = input.instructions.replace(/\r\n/g, '\n').trim();
  if (
    !slug.test(name) ||
    !description ||
    [...description].length > 60 ||
    /[\p{Cc}\p{Cf}]/u.test(description) ||
    !instructions ||
    /[\r\0]/.test(instructions) ||
    instructions.includes('!`')
  )
    throw new SkillError('invalid_skill');
  const document =
    '---\nname: ' +
    JSON.stringify(name) +
    '\ndescription: ' +
    JSON.stringify(description) +
    '\n---\n\n' +
    instructions +
    '\n';
  if (decodeUTF8(document).length > 24576)
    throw new SkillError('invalid_skill');
  return { name, description, instructions };
}

export function withSkill(name: string, text: string) {
  if (!slug.test(name)) throw new SessionError('invalid');
  const next =
    '/skill ' +
    name +
    ' ' +
    text.replace(/^\/skill\s+[a-z0-9][a-z0-9-]{0,63}(?:\s|$)/, '');
  return next.length > 16000 ? null : next;
}
