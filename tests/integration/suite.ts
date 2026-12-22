import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, expect, test } from 'vitest';
import type { EngineId } from '../../src/shared/types';
import { locate } from '../../src/main/env';
import { waitUntil } from '../fakes/helpers';
import { details, engines, harness, here, manager, promptOf, said, settled, start, tools } from './harness';

/** What every engine has to do the same way. */
export function engineSuite(engine: EngineId): void {
  harness();

  beforeAll(async () => {
    if (!(await locate(engine))) throw new Error(`${engine} is not installed. Run: npm i -g @anthropic-ai/claude-code @openai/codex`);
  });

  test('reports its version and models', async () => {
    const status = await engines[engine].status(false);
    expect(status).toMatchObject({ installed: true, version: expect.stringMatching(/^\d+\.\d+/) });
    expect(status.error).toBeUndefined();
    expect(status.models.length).toBeGreaterThan(1);
    expect(status.models.filter((model) => model.isDefault)).toHaveLength(1);
  }, 60_000);

  test('answers, and remembers the conversation id', async () => {
    const id = await start(engine, 'Hi there');
    await settled(id);
    const detail = details.get(id)!;
    expect(detail.meta.status).toBe('idle');
    expect(said(id)).toContain(engine === 'antigravity' ? 'gemini-pro/medium/default' : 'fake model');
    expect(detail.meta.native[engine]).toBeTruthy();
    expect(detail.items.at(-1)!.type).toBe('turn');
    expect(detail.items.some((item) => 'streaming' in item && item.streaming)).toBe(false);
    expect(manager.detail(id).items).toEqual(detail.items);
  }, 60_000);

  test('asks before it writes a file, and writes it when allowed', async () => {
    const id = await start(engine, 'Please [write]');
    const prompt = await promptOf(id);
    expect(prompt).toMatchObject({ kind: 'permission' });
    expect(existsSync(join(here.project, 'hello.txt'))).toBe(false);
    if (prompt.kind !== 'permission') return;
    expect(prompt.diffs?.[0].patch).toContain('+world');
    manager.answer(id, prompt.id, { kind: 'permission', option: prompt.options.find((option) => option.tone === 'allow')!.id });
    await settled(id);
    expect(readFileSync(join(here.project, 'hello.txt'), 'utf8')).toBe('hello\nworld\n');
    expect(tools(id)).toMatchObject([{ kind: 'edit', status: 'done' }]);
  }, 60_000);

  test('does not write the file when denied', async () => {
    const id = await start(engine, 'Please [write]');
    const prompt = await promptOf(id);
    if (prompt.kind !== 'permission') throw new Error('expected a permission prompt');
    manager.answer(id, prompt.id, { kind: 'permission', option: prompt.options.find((option) => option.tone === 'deny')!.id });
    await settled(id);
    expect(existsSync(join(here.project, 'hello.txt'))).toBe(false);
    expect(tools(id)[0].status).not.toBe('done');
  }, 60_000);

  test('writes without asking when edits are accepted', async () => {
    const id = await start(engine, 'Please [write]', { mode: 'acceptEdits' });
    await settled(id);
    expect(existsSync(join(here.project, 'hello.txt'))).toBe(true);
  }, 60_000);

  test('stops when interrupted, and goes on afterwards', async () => {
    const id = await start(engine, 'Go [slow]');
    await waitUntil(() => said(id).length > 20, 30_000);
    await manager.interrupt(id);
    await settled(id);
    expect(details.get(id)!.items.at(-1)).toMatchObject({ type: 'turn', stopped: true });
    expect(details.get(id)!.meta.status).toBe('idle');
    await manager.send(id, 'Hi again', []);
    await settled(id);
    expect(details.get(id)!.meta.status).toBe('idle');
    expect(details.get(id)!.items.at(-1)).toMatchObject({ type: 'turn' });
  }, 90_000);
}
