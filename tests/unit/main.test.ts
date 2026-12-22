import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Item } from '../../src/shared/types';
import { modelName } from '../../src/main/engines/claude';
import { translate, unwrapCommand } from '../../src/main/engines/codex';
import { formContent, formQuestions } from '../../src/main/engines/elicitation';
import { RpcProcess } from '../../src/main/engines/rpc';
import { shimTarget } from '../../src/main/env';
import { score, writeText } from '../../src/main/files';
import * as git from '../../src/main/git';
import { transcript } from '../../src/main/handoff';
import { inside } from '../../src/main/paths';
import { Terminals } from '../../src/main/terminal';

test('finds the program behind an npm shim', () => {
  const shim = '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\nendLocal & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*';
  expect(shimTarget(shim, '/npm')).toBe(resolve('/npm/node_modules/@openai/codex/bin/codex.js'));
  expect(shimTarget('"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*', '/npm')).toBe(resolve('/npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe'));
  expect(shimTarget('echo hi', '/npm')).toBeNull();
});

test('keeps paths inside the project', () => {
  const root = join(tmpdir(), 'project');
  expect(inside(root, 'a/b')).toBe(join(root, 'a', 'b'));
  expect(inside(root, '..name')).toBe(join(root, '..name'));
  expect(() => inside(root, '../other')).toThrow('outside');
  expect(() => inside(root, join(tmpdir(), 'project-2'))).toThrow('outside');
});

test('ranks files by how well they match', () => {
  expect(score('src/app.ts', 'app')!).toBeGreaterThan(score('src/happy.ts', 'app')!);
  expect(score('src/app/main.ts', 'smts')).not.toBeNull();
  expect(score('src/app.ts', 'xyz')).toBeNull();
});

test('names Claude models with their version', () => {
  expect(modelName({ displayName: 'Default (recommended)', description: 'Use the default model (currently Opus 5.6) · $4/$20 per Mtok' })).toBe('Default (Opus 5.6)');
  expect(modelName({ displayName: 'Sonnet', description: 'Sonnet 5.6 · Most efficient' })).toBe('Sonnet 5.6');
  expect(modelName({ displayName: 'Custom', description: 'My own · thing' })).toBe('Custom');
});

describe('Codex items', () => {
  test('shows commands without the shell around them', () => {
    expect(unwrapCommand(`/bin/zsh -lc 'npm test'`)).toBe('npm test');
    expect(unwrapCommand(`bash -lc "echo \\"hi\\""`)).toBe('echo "hi"');
    expect(unwrapCommand('/bin/bash -c ls')).toBe('ls');
    expect(unwrapCommand(`"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -Command 'npm test'`)).toBe('npm test');
    expect(unwrapCommand('ls -la')).toBe('ls -la');
  });

  test('turns new files into a diff', () => {
    const item = translate({ type: 'fileChange', id: '1', status: 'completed', changes: [{ path: '/a.txt', kind: { type: 'add' }, diff: 'one\ntwo\n' }] });
    expect(item).toMatchObject({ status: 'done', diffs: [{ kind: 'add', patch: '@@ -0,0 +1,2 @@\n+one\n+two' }] });
  });
});

test('turns a form into questions and the answers back into values', () => {
  const schema = {
    properties: {
      size: { type: 'string', oneOf: [{ const: 's', title: 'Small' }, { const: 'l', title: 'Large' }] },
      count: { type: 'integer', title: 'How many' }, sure: { type: 'boolean' }, tags: { type: 'array', items: { enum: ['a', 'b'] } },
    },
  };
  expect(formQuestions(schema).map((question) => [question.id, question.options.length, question.multi])).toEqual([['size', 2, false], ['count', 0, false], ['sure', 2, false], ['tags', 2, true]]);
  expect(formContent(schema, { size: ['Large'], count: ['3'], sure: ['No'], tags: ['a', 'b'] })).toEqual({ size: 'l', count: 3, sure: false, tags: ['a', 'b'] });
});

test('hands over what was said and done, and cuts from the start', () => {
  const items: Item[] = [
    { type: 'user', id: '1', at: 0, text: 'Fix it' },
    { type: 'thinking', id: '2', text: 'secret' },
    { type: 'tool', id: '3', kind: 'edit', name: 'Edit', title: 'a.ts', status: 'done' },
    { type: 'assistant', id: '4', engine: 'codex', text: 'Fixed' },
  ];
  expect(transcript(items)).toBe('User: Fix it\n\n[Edit a.ts]\n\nCodex: Fixed');
  const long = transcript([...items, { type: 'assistant', id: '5', engine: 'claude', text: `${'x'.repeat(50_000)}END` }]);
  expect(long.length).toBeLessThan(41_000);
  expect(long).toMatch(/^\[Earlier part left out\][\s\S]*END$/);
});

describe('git', () => {
  let repo: string;
  const run = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  const trash = async (path: string) => rmSync(path, { recursive: true });
  const write = (name: string, text: string) => writeFileSync(join(repo, name), text);
  const read = (name: string) => readFileSync(join(repo, name), 'utf8');

  beforeEach(() => {
    process.env.THE_BOSS_PLAIN_ENV = '1';
    repo = realpathSync.native(mkdtempSync(join(tmpdir(), 'the-boss-git-')));
    run('init', '-q', '-b', 'main');
    run('config', 'user.name', 'Test');
    run('config', 'user.email', 'test@example.com');
    run('config', 'core.autocrlf', 'false');
  });

  const commit = () => {
    write('a.txt', 'one\ntwo\n');
    write('b file.txt', 'b\n');
    run('add', '-A');
    run('commit', '-qm', 'Start');
  };

  test('works before the first commit', async () => {
    write('new.txt', 'x\n');
    const status = await git.status(repo);
    expect(status).toMatchObject({ isRepo: true, branch: 'main', files: [{ path: 'new.txt', status: 'untracked', additions: 1 }] });
    await git.stage(repo, ['new.txt'], true);
    expect((await git.status(repo)).files[0]).toMatchObject({ staged: true, status: 'added' });
    await git.stage(repo, ['new.txt'], false);
    expect((await git.status(repo)).files[0].status).toBe('untracked');
  });

  test('reports and shows every kind of change', async () => {
    commit();
    write('a.txt', 'one\nTWO\nthree\n');
    rmSync(join(repo, 'b file.txt'));
    write('ünï cödé.txt', 'x');
    const { files } = await git.status(repo);
    expect(files).toEqual([
      expect.objectContaining({ path: 'a.txt', status: 'modified', additions: 2, deletions: 1, staged: false }),
      expect.objectContaining({ path: 'b file.txt', status: 'deleted', deletions: 1 }),
      expect.objectContaining({ path: 'ünï cödé.txt', status: 'untracked', additions: 1 }),
    ]);
    expect(await git.diff(repo, files[0])).toContain('+TWO');
    expect(await git.diff(repo, files[2])).toBe('@@ -0,0 +1,1 @@\n+x');
  });

  test('discards only the file it is asked to', async () => {
    commit();
    write('a.txt', 'changed');
    write('b file.txt', 'changed');
    write('new.txt', 'new');
    const { files } = await git.status(repo);
    await git.discard(repo, files.find((file) => file.path === 'a.txt')!, trash);
    await git.discard(repo, files.find((file) => file.path === 'new.txt')!, trash);
    expect((await git.status(repo)).files.map((file) => file.path)).toEqual(['b file.txt']);
    expect(read('a.txt')).toBe('one\ntwo\n');
  });

  test('restores a checkpoint without touching the index, the branch or ignored files', async () => {
    commit();
    write('.gitignore', 'secret\n');
    write('secret', 'keep me');
    write('a.txt', 'my own edit\n');
    run('add', 'a.txt');
    const point = (await git.checkpoint(repo, 'session/one'))!;
    const before = run('status', '--porcelain');
    const head = run('rev-parse', 'HEAD');
    expect(run('status', '--porcelain')).toBe(before);

    write('a.txt', 'agent edit\n');
    write('extra.txt', 'agent file\n');
    rmSync(join(repo, 'b file.txt'));
    write('secret', 'changed since');
    const changed = await git.restore(repo, point, 'session/undo', trash);
    expect(changed.sort()).toEqual(['a.txt', 'b file.txt', 'extra.txt']);
    expect(read('a.txt')).toBe('my own edit\n');
    expect(read('b file.txt')).toBe('b\n');
    expect(read('secret')).toBe('changed since');
    expect(run('status', '--porcelain')).toBe(before);
    expect(run('rev-parse', 'HEAD')).toBe(head);

    await git.dropCheckpoints(repo, 'session');
    expect(run('for-each-ref', 'refs/the-boss')).toBe('');
  });

  test('restores only the folder that the session works in', async () => {
    mkdirSync(join(repo, 'app'));
    write('app/x.txt', 'x\n');
    commit();
    const app = join(repo, 'app');
    const point = (await git.checkpoint(app, 's/1'))!;
    write('app/x.txt', 'changed\n');
    write('a.txt', 'changed outside\n');
    expect(await git.restore(app, point, 's/2', trash)).toEqual(['x.txt']);
    expect(read('app/x.txt')).toBe('x\n');
    expect(read('a.txt')).toBe('changed outside\n');
  });

  test('makes worktrees, brings the files they need, and does not delete unsaved work', async () => {
    commit();
    write('.gitignore', '.env\n');
    write('.worktreeinclude', '.env\n');
    write('.env', 'KEY=1');
    run('add', '-A');
    run('commit', '-qm', 'More');
    const tree = await git.addWorktree(repo, 'Repară butonul de export!', 'me/');
    expect(tree.branch).toMatch(/^me\/repara-butonul-de-export-[a-z0-9]+$/);
    expect(readFileSync(join(tree.path, '.env'), 'utf8')).toBe('KEY=1');
    expect((await git.status(repo)).files).toEqual([]);
    writeFileSync(join(tree.path, 'work.txt'), 'unsaved');
    expect(await git.removeWorktree(repo, tree.path, false)).toEqual({ removed: false, dirty: true });
    expect(await git.removeWorktree(repo, tree.path, true)).toEqual({ removed: true, dirty: false });
  });

  test('does not overwrite a file that changed on disk', async () => {
    write('a.txt', 'one');
    await expect(writeText(repo, 'a.txt', 'two', 1)).rejects.toThrow('changed on disk');
    expect(read('a.txt')).toBe('one');
  });
});

test('reads the state of checks', () => {
  expect(git.checkState({ status: 'COMPLETED', conclusion: 'SUCCESS' })).toBe('pass');
  expect(git.checkState({ status: 'IN_PROGRESS', conclusion: '' })).toBe('pending');
  expect(git.checkState({ state: 'FAILURE' })).toBe('fail');
});

test('a terminal runs what is typed', async () => {
  let output = '';
  const terminals = new Terminals(({ data }) => (output += data ?? ''));
  const id = await terminals.start(tmpdir(), 80, 24);
  await vi.waitFor(() => expect(output).toMatch(/[$#%>] /), 20_000);
  terminals.write(id, 'node -p 6*7+1000');
  await vi.waitFor(() => expect(output).toContain('1000'), 20_000);
  terminals.write(id, '\r');
  await vi.waitFor(() => expect(output).toContain('1042'), 20_000);
  terminals.dispose();
});

test('a terminal runs the command it is opened with', async () => {
  let output = '';
  const terminals = new Terminals(({ data }) => (output += data ?? ''));
  await terminals.start(tmpdir(), 80, 24, 'node -p 6*7+1000');
  await vi.waitFor(() => expect(output).toContain('1042'), 20_000);
  terminals.dispose();
});

test('gives up on an engine that does not answer', async () => {
  const rpc = new RpcProcess({
    file: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], env: process.env, header: true,
    onNotification() {}, onRequest: async () => ({}), onExit() {},
  });
  await expect(rpc.request('initialize', {}, 100)).rejects.toThrow('No answer to initialize');
  rpc.kill();
});
