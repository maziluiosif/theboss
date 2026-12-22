import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll } from 'vitest';
import type { EngineId, Item, Prompt, SessionDetail, SessionEvent } from '../../src/shared/types';
import { AntigravityEngine } from '../../src/main/engines/antigravity';
import { ClaudeEngine } from '../../src/main/engines/claude';
import { CodexEngine } from '../../src/main/engines/codex';
import type { Engine } from '../../src/main/engines/types';
import { SessionManager } from '../../src/main/sessions';
import { Store } from '../../src/main/store';
import { applyEvents, waitUntil } from '../fakes/helpers';
import { world, type World } from '../fakes/setup';

/** Drives the real Claude Code and Codex programs against a fake API, and a fake Antigravity. */
export let here: World;
export let manager: SessionManager;
export let engines: Record<EngineId, Engine>;
export let details: Map<string, SessionDetail>;

const TIMEOUT = 20_000;

export function harness(): void {
  const saved = { ...process.env };

  beforeAll(async () => {
    here = await world();
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, here.env);
    const store = new Store(join(here.home, 'data'));
    await store.load();
    engines = { claude: new ClaudeEngine(() => undefined), codex: new CodexEngine(() => undefined), antigravity: new AntigravityEngine(() => undefined) };
    details = new Map();
    manager = new SessionManager({
      store, engines, notify() {}, emit: (event: SessionEvent) => applyEvents(details, event), trash: async (path) => rmSync(path, { recursive: true }),
    });
  });

  afterEach(() => rmSync(join(here.project, 'hello.txt'), { force: true }));

  afterAll(async () => {
    await manager.dispose();
    for (const engine of Object.values(engines)) engine.dispose();
    await here.api.close();
    Object.assign(process.env, saved);
  });
}

export const start = async (engine: EngineId, text: string, extra: object = {}) =>
  (await manager.create({ project: here.project, engine, mode: 'ask', text, attachments: [], ...extra })).id;
const report = (id: string) => JSON.stringify([details.get(id)?.items, details.get(id)?.prompts, details.get(id)?.meta.status], null, 1);
export const settled = (id: string) => waitUntil(() => ['idle', 'error'].includes(details.get(id)!.meta.status), TIMEOUT, () => report(id));
export const promptOf = async (id: string): Promise<Prompt> => {
  await waitUntil(() => details.get(id)!.prompts.length > 0 || details.get(id)!.meta.status === 'error', TIMEOUT, () => report(id));
  return details.get(id)!.prompts[0];
};
export const said = (id: string) => details.get(id)!.items.filter((item) => item.type === 'assistant').map((item) => item.text).join('\n');
export const tools = (id: string) => details.get(id)!.items.filter((item): item is Extract<Item, { type: 'tool' }> => item.type === 'tool');
