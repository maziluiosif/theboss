import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { _electron, test, type Page } from '@playwright/test';
import type { EngineId, Item, SessionMeta } from '../../src/shared/types';
import { world } from '../fakes/setup';

/** Takes the pictures for the README. The conversations in them are written by hand. */
const out = process.env.SCREENSHOTS ?? 'docs';
const now = Date.now();
const minutes = (count: number) => now - count * 60_000;

function meta(project: string, id: string, title: string, engine: EngineId, ago: number, extra: Partial<SessionMeta> = {}): SessionMeta {
  return { id, title, project, cwd: project, engine, mode: 'acceptEdits', native: {}, seen: {}, status: 'idle', createdAt: minutes(ago + 20), updatedAt: minutes(ago), ...extra };
}

const patch = `@@ -1,3 +1,8 @@
-export function greet(name: string) {
-  return 'Hello ' + name;
+const GREETINGS = { en: 'Hello', ro: 'Salut' } as const;
+
+export type Language = keyof typeof GREETINGS;
+
+export function greet(name: string, language: Language = 'en') {
+  const who = name.trim() || 'there';
+  return \`\${GREETINGS[language]} \${who}\`;
 }`;

const items: Item[] = [
  { type: 'user', id: '1', at: minutes(9), text: 'Add Romanian to the greeting, and handle empty names. Write tests for both.' },
  { type: 'thinking', id: '2', text: 'The function takes a single name today. A second optional argument keeps the callers working.' },
  { type: 'tool', id: '3', kind: 'search', name: 'Grep', title: 'greet\\(', status: 'done', output: 'src/greet.ts:1\nsrc/app.ts:4' },
  { type: 'tool', id: '4', kind: 'read', name: 'Read', title: 'src/greet.ts', status: 'done' },
  { type: 'tool', id: '5', kind: 'read', name: 'Read', title: 'src/app.ts', status: 'done' },
  { type: 'assistant', id: '6', engine: 'claude', text: 'The greeting has one caller, in `src/app.ts`. I\'ll add the language as an optional argument, so that caller keeps working.' },
  { type: 'tool', id: '7', kind: 'edit', name: 'Edit', title: 'src/greet.ts', status: 'done', diffs: [{ path: 'src/greet.ts', kind: 'update', patch }] },
  { type: 'tool', id: '8', kind: 'command', name: 'Bash', title: 'npm test', status: 'done', output: 'Tests  4 passed (4)' },
  { type: 'assistant', id: '9', engine: 'claude', text: '`greet` now takes a language and falls back to a friendly default:\n\n```ts\ngreet(\'Ana\', \'ro\'); // Salut Ana\ngreet(\'  \');        // Hello there\n```\n\n- **Languages** live in one table, so a new one is a single line.\n- **Tests** cover both languages and empty names. All 4 pass.' },
  { type: 'turn', id: '10', durationMs: 48_000 },
  { type: 'user', id: '11', at: minutes(4), text: 'Review this change. Is anything missing?' },
  { type: 'tool', id: '12', kind: 'command', name: 'Shell', title: 'git diff', status: 'done', output: patch },
  { type: 'assistant', id: '13', engine: 'codex', text: 'The change is correct. One suggestion: `language` often comes from a request, so an unknown value would print `undefined Ana`. A fallback to English would prevent that.' },
  { type: 'turn', id: '14', durationMs: 21_000 },
];

async function shot(page: Page, name: string): Promise<void> {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(out, `${name}.png`), scale: 'device' });
}

for (const theme of ['light', 'dark'] as const) {
  test(theme, async () => {
    const here = await world();
    const data = join(here.home, 'data');
    mkdirSync(join(data, 'sessions'), { recursive: true });
    const site = join(here.home, 'website');
    mkdirSync(site);
    const p = here.project;
    const all: [SessionMeta, Item[]][] = [
      [meta(p, 'main', 'Add Romanian to the greeting', 'codex', 2, { native: {}, seen: {} }), items],
      [meta(p, 'b', 'Find the slow query on the dashboard', 'claude', 34, { pinned: true }), items],
      [meta(p, 'c', 'Redesign the empty state', 'antigravity', 95, { unread: true }), items],
      [meta(site, 'd', 'Move the blog to Markdown', 'claude', 60 * 26), items],
      [meta(site, 'e', 'Fix the menu on small screens', 'codex', 60 * 50), items],
    ];
    for (const [one, its] of all) {
      writeFileSync(join(data, 'sessions', `${one.id}.json`), JSON.stringify({
        meta: one, items: its, context: { used: 64_000, size: 272_000 },
        todos: [{ text: 'Add the language table', status: 'completed' }, { text: 'Handle empty names', status: 'completed' }, { text: 'Fall back to English', status: 'in_progress' }],
      }));
    }
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ theme, projects: [p, site], last: { project: p, engine: 'claude', mode: 'ask', worktree: false } }));
    writeFileSync(join(p, 'src/greet.ts'), "const GREETINGS = { en: 'Hello', ro: 'Salut' } as const;\n\nexport type Language = keyof typeof GREETINGS;\n\nexport function greet(name: string, language: Language = 'en') {\n  const who = name.trim() || 'there';\n  return `${GREETINGS[language]} ${who}`;\n}\n");
    writeFileSync(join(p, 'src/greet.test.ts'), "import { expect, test } from 'vitest';\nimport { greet } from './greet';\n\ntest('greets in Romanian', () => {\n  expect(greet('Ana', 'ro')).toBe('Salut Ana');\n});\n");

    const app = await _electron.launch({ args: ['.', '--force-device-scale-factor=2', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])], env: { ...here.env, THE_BOSS_DATA: data } });
    const page = await app.firstWindow();
    await page.getByRole('navigation', { name: 'Sessions' }).waitFor();
    await page.waitForTimeout(4000);
    await shot(page, `new-${theme}`);
    await page.getByText('Add Romanian to the greeting').first().click();
    await shot(page, `session-${theme}`);
    await page.getByRole('button', { name: 'Changes', exact: true }).click();
    await page.locator('button.file-open[title="src/greet.ts"]').click();
    await page.waitForTimeout(600);
    await shot(page, `changes-${theme}`);
    await page.locator('button[title^="Model ("]').click();
    await shot(page, `models-${theme}`);
    await page.keyboard.press('Escape');
    await app.close();
    await here.api.close();
  });
}
