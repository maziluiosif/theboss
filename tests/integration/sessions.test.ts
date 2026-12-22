import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { waitUntil } from '../fakes/helpers';
import { details, engines, harness, here, manager, promptOf, said, settled, start, tools } from './harness';

harness();

test('Claude Code asks questions and gets the answers', async () => {
  const id = await start('claude', '[ask] me');
  const prompt = await promptOf(id);
  if (prompt.kind !== 'question') throw new Error('expected a question');
  expect(prompt.questions[0]).toMatchObject({ question: 'Which color?', options: [{ label: 'Red' }, { label: 'Blue' }] });
  manager.answer(id, prompt.id, { kind: 'question', answers: { 'Which color?': ['Blue'] } });
  await settled(id);
  expect(said(id)).toContain('Blue');
}, 60_000);

test('Antigravity asks questions through a form', async () => {
  const id = await start('antigravity', '[ask] me');
  const prompt = await promptOf(id);
  if (prompt.kind !== 'question') throw new Error('expected a question');
  manager.answer(id, prompt.id, { kind: 'question', answers: { color: ['Blue'] } });
  await settled(id);
  expect(said(id)).toContain('{"color":"b"}');
}, 60_000);

for (const engine of ['claude', 'codex'] as const) {
  test(`${engine} proposes a plan, and approving it leaves plan mode`, async () => {
    const id = await start(engine, 'Make a [plan]', { mode: 'plan' });
    const prompt = await promptOf(id);
    expect(prompt?.kind).toBe('plan');
    expect(details.get(id)!.items.find((item) => item.type === 'plan')).toMatchObject({ text: expect.stringContaining('Check it') });
    manager.answer(id, prompt.id, { kind: 'plan', approve: true, mode: 'acceptEdits' });
    await waitUntil(() => details.get(id)!.meta.mode === 'acceptEdits', 10_000);
    await settled(id);
    expect(details.get(id)!.meta.status).toBe('idle');
  }, 60_000);
}

test.each(['gpt-5.5', 'gpt-6-sol'])('Codex runs a command after approval with %s', async (model) => {
  const id = await start('codex', 'Please [run]', { model });
  const prompt = await promptOf(id);
  expect(prompt).toMatchObject({ kind: 'permission', detail: 'touch ran.txt && echo it-ran' });
  manager.answer(id, prompt.id, { kind: 'permission', option: 'accept' });
  await settled(id);
  expect(tools(id)[0]).toMatchObject({ kind: 'command', status: 'done', output: expect.stringContaining('it-ran') });
}, 60_000);

test('Codex models that call tools through a script still ask before editing', async () => {
  const id = await start('codex', 'Please [write]', { model: 'gpt-6-sol' });
  const prompt = await promptOf(id);
  if (prompt?.kind !== 'permission') throw new Error('expected a permission prompt');
  expect(prompt.diffs?.[0].patch).toContain('+world');
  manager.answer(id, prompt.id, { kind: 'permission', option: 'accept' });
  await settled(id);
  expect(existsSync(join(here.project, 'hello.txt'))).toBe(true);
  expect(tools(id)).toMatchObject([{ kind: 'edit', status: 'done' }]);
}, 60_000);

test('a conversation moves from one engine to the next with its history', async () => {
  const id = await start('claude', 'Remember the number 7');
  await settled(id);
  await manager.configure(id, { engine: 'codex' });
  await manager.send(id, 'Which number?', []);
  await settled(id);
  expect(said(id)).toContain('I have read the earlier conversation');
  const request = here.api.requests.findLast((entry) => entry.path.endsWith('/responses'))!;
  expect(JSON.stringify(request.body)).toContain('Remember the number 7');

  await manager.configure(id, { engine: 'antigravity' });
  await manager.send(id, 'And now?', []);
  await settled(id);
  expect(said(id)).toContain('with the earlier conversation');

  // Going back only brings what Claude Code has missed.
  await manager.configure(id, { engine: 'claude' });
  await manager.send(id, 'Back again', []);
  await settled(id);
  expect(details.get(id)!.meta.status).toBe('idle');
  const messages = here.api.requests.findLast((entry) => entry.path.endsWith('/messages'))!.body.messages as { role: string; content: unknown }[];
  const last = JSON.stringify(messages.findLast((message) => message.role === 'user'));
  expect(last).toContain('Which number?');
  expect(last).not.toContain('Remember the number 7');
}, 120_000);

test('files go back to a checkpoint', async () => {
  const id = await start('claude', 'Please [write]', { mode: 'acceptEdits' });
  await settled(id);
  const message = details.get(id)!.items.find((item) => item.type === 'user')!;
  expect(existsSync(join(here.project, 'hello.txt'))).toBe(true);
  await expect(manager.restoreCheckpoint(id, message.id)).resolves.toEqual({ files: ['hello.txt'] });
  expect(existsSync(join(here.project, 'hello.txt'))).toBe(false);
}, 60_000);

test('a side chat reads the session and leaves it alone', async () => {
  const id = await start('claude', 'Main topic');
  await settled(id);
  const before = details.get(id)!.items.length;
  const side = await start('claude', 'Side question', { sideOf: id });
  await settled(side);
  expect(said(side)).toContain('I have read the earlier conversation');
  expect(details.get(id)!.items).toHaveLength(before);
  expect(manager.list().some((meta) => meta.id === side)).toBe(false);
}, 60_000);

test('sessions of the command-line tools can be continued', async () => {
  for (const engine of ['claude', 'codex', 'antigravity'] as const) {
    const [native] = await engines[engine].nativeSessions(here.project);
    expect(native, engine).toBeTruthy();
    const items = await engines[engine].history(native);
    expect(items.some((item) => item.type === 'user'), engine).toBe(true);
    expect(items.some((item) => item.type === 'assistant'), engine).toBe(true);
  }
}, 60_000);

test('goes on in the project after its worktree is removed', async () => {
  const id = await start('claude', 'Hi', { worktree: true });
  await settled(id);
  expect(await manager.removeWorktree(id, true)).toEqual({ removed: true, dirty: false });
  await manager.send(id, 'And now?', []);
  await settled(id);
  expect(details.get(id)!.meta).toMatchObject({ status: 'idle', cwd: here.project });
  expect(said(id)).toContain('I have read the earlier conversation');
}, 60_000);
