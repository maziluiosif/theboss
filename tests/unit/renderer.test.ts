import { expect, test, vi } from 'vitest';
import type { Item, ToolItem } from '../../src/shared/types';

vi.stubGlobal('window', { boss: { platform: 'darwin', on: () => {} } });
vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} });
const { arrange, summary } = await import('../../src/renderer/components/Transcript');
const { completion } = await import('../../src/renderer/components/Composer');
const { toUrl } = await import('../../src/renderer/components/BrowserPane');
const { parsePatch, countChanges } = await import('../../src/renderer/lib/patch');
const { keys, shortPath } = await import('../../src/renderer/lib/util');

const tool = (id: string, kind: ToolItem['kind'], title = id, extra: Partial<ToolItem> = {}): ToolItem => ({ type: 'tool', id, kind, name: kind, title, status: 'done', ...extra });

test('folds neighbouring tool calls, and hides what the view leaves out', () => {
  const items: Item[] = [
    { type: 'user', id: 'u', at: 0, text: 'Go' }, tool('1', 'read'), { type: 'thinking', id: 't', text: 'hm' }, tool('2', 'command'),
    tool('3', 'read', 'x', { parent: '2' }), { type: 'assistant', id: 'a', engine: 'claude', text: 'Ok' }, tool('4', 'edit'),
  ];
  expect(arrange(items, 'normal').map((entry) => ('tools' in entry ? entry.tools.map((one) => one.id) : entry.id))).toEqual(['u', ['1', '2'], 'a', ['4']]);
  expect(arrange(items, 'verbose')).toHaveLength(7);
});

test('sums up tool calls in words', () => {
  expect(summary([tool('1', 'read', 'a'), tool('2', 'read', 'b'), tool('3', 'command'), tool('4', 'edit', 'a'), tool('5', 'edit', 'a')])).toBe('Read 2 files, ran 1 command, edited 1 file');
});

test('knows when to complete', () => {
  expect(completion('/rev', 4)).toEqual({ kind: '/', query: 'rev', from: 0 });
  expect(completion('see @src/a', 10)).toEqual({ kind: '@', query: 'src/a', from: 4 });
  expect(completion('mail me@example', 15)).toBeNull();
  expect(completion('/review now', 11)).toBeNull();
});

test('numbers the lines of a diff', () => {
  const patch = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -3,3 +3,3 @@ fn()\n same\n-old\n--- dashes\n+new\n\\ No newline at end of file';
  expect(parsePatch(patch)).toEqual([
    { kind: 'hunk', text: 'fn()' }, { kind: 'same', text: 'same', before: 3, after: 3 }, { kind: 'del', text: 'old', before: 4 },
    { kind: 'del', text: '-- dashes', before: 5 }, { kind: 'add', text: 'new', after: 4 },
  ]);
  expect(countChanges(patch)).toEqual({ added: 1, deleted: 2 });
});

test('understands addresses, shortcuts and paths', () => {
  expect(toUrl('3000')).toBe('http://localhost:3000');
  expect(toUrl('localhost:5173/a')).toBe('http://localhost:5173/a');
  expect(toUrl('example.com')).toBe('https://example.com');
  expect(keys('mod+shift+d')).toBe('⌘⇧D');
  expect(shortPath('/work/app/src/a.ts', '/work/app')).toBe('src/a.ts');
});
