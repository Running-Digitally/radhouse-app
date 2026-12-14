import React from 'react';
import { AppState } from 'react-native';
import {
  act,
  fireEvent,
  renderAsync,
  waitFor,
} from '@testing-library/react-native';
import { server, workspaceTab } from '../fixtures/servers';
import { SessionClient } from '../src/auth/client';
import { SessionError } from '../src/auth/types';
import { Connected } from '../src/screens/Connected';
import {
  prepareSkill,
  readSkills,
  skillDraft,
  withSkill,
  SkillError,
} from '../src/chat/skillProtocol';

jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));
const summary = { name: 'trip-brief', description: 'Compare two cabins' };
const skill = { ...summary, instructions: 'Check fees.' };
const output =
  'A draft\n\n```skill\nname: trip-brief\ndescription: Compare two cabins\n\nCheck fees.\n```';
const request_id = '58e8f3dd-cd82-48a4-9df9-63c3a15b310f';
async function fixture(skills = true, status = 'completed') {
  const info = { username: 'owner', features: { skills } };
  const turn = { request_id, text: 'Draft a skill', output, status };
  const client = {
    server,
    workspaceTab,
    restore: jest.fn(async () => info),
    logout: jest.fn(async () => undefined),
    newRequestId: jest.fn(async () => request_id),
    send: jest.fn(async () => ({})),
    read: jest.fn(async (path: string) =>
      path === '/auth/session' ? info : { turns: [turn] },
    ),
    confirmSkillOwner: jest.fn(async () => undefined),
    saveSkill: jest.fn(async () => skill.name),
    skills: jest.fn(async () => [summary]),
  };
  const ui = await renderAsync(
    <Connected client={client as unknown as SessionClient} leave={jest.fn()} />,
  );
  await waitFor(() => expect(ui.getByText('Draft a skill')).toBeTruthy());
  const tap = (title: string) => fireEvent.press(ui.getByText(title));
  const fill = (label: string, text: string) =>
    fireEvent.changeText(ui.getByLabelText(label), text);
  return { client, ui, tap, fill, info };
}
beforeEach(() => {
  AppState.currentState = 'active';
  jest
    .spyOn(AppState, 'addEventListener')
    .mockReturnValue({ remove: jest.fn() });
});
afterEach(() => jest.restoreAllMocks());

test('only a complete, labelled assistant draft can open review', () => {
  expect(skillDraft(output)).toEqual(skill);
  expect(
    skillDraft(
      output
        .replace(/\n/g, '\r\n')
        .replace('name:', '---\r\nname:')
        .replace('cabins', 'cabins\r\n---'),
    ),
  ).toEqual(skill);
  for (const bad of [
    output.slice(0, -1),
    output.replace('skill', 'markdown'),
    output.replace('name:', 'id:'),
    output.replace('Check fees.', ''),
    output.replace('```skill', 'quote ```skill'),
  ]) {
    expect(skillDraft(bad)).toBeUndefined();
  }
});
test('catalog names and Markdown size are bounded including multibyte text and metadata', () => {
  expect(readSkills({ skills: [summary] })).toEqual([summary]);
  for (const bad of [
    {},
    { skills: [summary, summary] },
    { skills: [{ ...summary, name: '../../a' }] },
    { skills: [{ ...summary, description: 'test\ncode' }] },
  ])
    expect(() => readSkills(bad)).toThrow('invalid');
  expect(
    prepareSkill({ ...skill, description: ' Compare\ntwo  cabins ' }),
  ).toEqual(skill);
  for (const bad of [
    { name: '-abc' },
    { name: 'a'.repeat(65) },
    { description: 'x'.repeat(61) },
    { instructions: '🪴'.repeat(6144) },
    { instructions: '!`run`' },
    { instructions: ' ' },
  ])
    expect(() => prepareSkill({ ...skill, ...bad })).toThrow(SkillError);
  expect(withSkill('new', '/skill old keep me')).toBe('/skill new keep me');
  expect(withSkill('new', 'x'.repeat(16000))).toBeNull();
  expect(() => withSkill('bad name', '')).toThrow('invalid');
});
test('older servers and unfinished replies never trigger setup', async () => {
  const old = await fixture(false);
  expect(old.ui.queryByText('Skills')).toBeNull();
  expect(old.ui.queryByText('Review skill')).toBeNull();
  expect(old.client.skills).not.toHaveBeenCalled();
  await old.ui.unmountAsync();
  const live = await fixture(true, 'running');
  expect(live.ui.queryByText('Review skill')).toBeNull();
  expect(live.client.saveSkill).not.toHaveBeenCalled();
});
test('review is editable, saved by choice and inserted without sending or losing a draft', async () => {
  const { ui, client, tap, fill } = await fixture();
  fill('Message Radhouse', 'For July');
  tap('Review skill');
  expect(ui.getByLabelText('Skill name').props.value).toBe('trip-brief');
  expect(client.saveSkill).not.toHaveBeenCalled();
  fill('Skill instructions', 'Cite prices.');
  tap('Save skill');
  await ui.findByText('Skill saved');
  expect(client.saveSkill).toHaveBeenCalledWith({
    ...skill,
    instructions: 'Cite prices.',
  });
  tap('Use in chat');
  expect(ui.getByText('Skill · trip-brief')).toBeTruthy();
  expect(ui.getByLabelText('Message Radhouse').props.value).toBe('For July');
  expect(client.send).not.toHaveBeenCalled();
  tap('Skills');
  await ui.findByText('Compare two cabins');
  tap('trip-brief');
  expect(ui.getByLabelText('Message Radhouse').props.value).toBe('For July');
  client.send.mockRejectedValueOnce(new SessionError('skill', true));
  fill('Message Radhouse', 'For July');
  tap('Send message');
  await ui.findByText(/This skill is unavailable/);
  expect(client.send).toHaveBeenCalledWith(
    request_id,
    '/skill trip-brief For July',
  );
  fireEvent.press(ui.getByLabelText('Remove skill'));
  expect(ui.queryByText('Skill · trip-brief')).toBeNull();
  expect(ui.getByLabelText('Message Radhouse').props.editable).toBe(true);
  expect(ui.getByLabelText('Message Radhouse').props.value).toBe('For July');
});
test('manual creation retains edits through conflicts, reauthentication and invalid credentials', async () => {
  const { ui, client, tap, fill } = await fixture();
  client.skills.mockRejectedValueOnce(new Error('sensitive details'));
  tap('Skills');
  await ui.findByText('Try again');
  tap('Try again');
  await ui.findByText('trip-brief');
  tap('New skill');
  fill('Skill name', 'trip-brief');
  fill('When to use it', skill.description);
  fill('Skill instructions', skill.instructions);
  client.saveSkill
    .mockRejectedValueOnce(new SkillError('skill_conflict'))
    .mockRejectedValueOnce(new SkillError('reauthentication_required'))
    .mockResolvedValueOnce('day-trip');
  tap('Save skill');
  await ui.findByText(/That name is taken/);
  fill('Skill name', 'day-trip');
  tap('Save skill');
  await ui.findByText('Confirm your identity');
  expect(client.confirmSkillOwner).not.toHaveBeenCalled();
  client.confirmSkillOwner.mockRejectedValueOnce(
    new SessionError('credentials'),
  );
  fill('Owner password', 'wrong');
  tap('Confirm and save');
  await ui.findByText(/fresh authenticator/);
  expect(ui.getByLabelText('Owner password').props.value).toBe('');
  expect(client.saveSkill).toHaveBeenCalledTimes(2);
  fill('Owner password', 'synthetic');
  fill('Authenticator code', '123456');
  tap('Confirm and save');
  await ui.findByText('Skill saved');
  expect(client.confirmSkillOwner).toHaveBeenLastCalledWith(
    'owner',
    'synthetic',
    '123456',
  );
  expect(client.saveSkill).toHaveBeenLastCalledWith({
    ...skill,
    name: 'day-trip',
  });
  tap('Done');
  expect(client.send).not.toHaveBeenCalled();
});
test('lock screen hides the review, clears secrets and drops a stale identity confirmation', async () => {
  const { ui, client, tap, fill } = await fixture();
  client.saveSkill.mockRejectedValueOnce(
    new SkillError('reauthentication_required'),
  );
  let finish!: () => void;
  client.confirmSkillOwner.mockImplementationOnce(
    () =>
      new Promise<undefined>(res => {
        finish = () => res(undefined);
      }),
  );
  tap('Review skill');
  tap('Save skill');
  await ui.findByText('Confirm your identity');
  fill('Owner password', 'temporary');
  tap('Confirm and save');
  const onState = (AppState.addEventListener as jest.Mock).mock.calls
    .slice()
    .reverse()
    .find(([type]) => type === 'change')[1];
  act(() => onState('background'));
  expect(ui.queryByText('Confirm your identity')).toBeNull();
  await act(async () => finish());
  expect(client.saveSkill).toHaveBeenCalledTimes(1);
  act(() => onState('active'));
  await ui.findByText('Confirm your identity');
  expect(ui.getByLabelText('Owner password').props.value).toBe('');
  tap('Back to review');
  expect(ui.getByLabelText('Skill instructions').props.value).toBe(
    skill.instructions,
  );
  tap('Cancel');
  expect(client.logout).not.toHaveBeenCalled();
});
