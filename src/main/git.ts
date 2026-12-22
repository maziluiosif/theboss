import { execFile } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, stat, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import type { GitFile, GitStatus, PullRequest } from '@shared/types';
import { userEnv } from './env';
import { inside } from './paths';

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const MAX_NEW_FILE = 1_000_000;

interface RunOptions { env?: Record<string, string>; timeout?: number; okCodes?: number[] }

export async function exec(file: string, args: string[], cwd: string, options: RunOptions = {}): Promise<string> {
  const env = { ...(await userEnv()), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...options.env };
  return new Promise((resolve, reject) => {
    execFile(file, args, { cwd, env, maxBuffer: 64 << 20, timeout: options.timeout ?? 60_000, windowsHide: true }, (error, stdout, stderr) => {
      if (!error || options.okCodes?.includes(error.code as number)) resolve(stdout);
      else if (error.code === 'ENOENT') reject(new Error(`${file} is not installed`));
      else reject(new Error(stderr.trim() || error.message));
    });
  });
}

const git = (cwd: string, args: string[], options?: RunOptions) => exec('git', args, cwd, options);

export async function isRepo(cwd: string): Promise<boolean> {
  return git(cwd, ['rev-parse', '--is-inside-work-tree']).then((out) => out.trim() === 'true', () => false);
}

/** What "before" means: the last commit, or nothing in a repository without commits. */
async function base(cwd: string): Promise<string> {
  return git(cwd, ['rev-parse', '--verify', '-q', 'HEAD']).then((out) => out.trim(), () => EMPTY_TREE);
}

export function parseStatus(output: string): GitStatus {
  const status: GitStatus = { isRepo: true, ahead: 0, behind: 0, files: [], hasRemote: false };
  const fields = output.split('\0');
  const NAMES: Record<string, GitFile['status']> = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', C: 'added', T: 'modified' };
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (field.startsWith('# branch.head ')) status.branch = field.slice(14);
    else if (field.startsWith('# branch.upstream ')) status.upstream = field.slice(18);
    else if (field.startsWith('# branch.ab ')) {
      const [ahead, behind] = field.slice(12).split(' ').map(Number);
      status.ahead = ahead;
      status.behind = Math.abs(behind);
    } else if (/^[12] /.test(field)) {
      const parts = field.split(' ');
      const [index, tree] = parts[1];
      const renamed = field[0] === '2';
      status.files.push({
        path: parts.slice(renamed ? 9 : 8).join(' '), from: renamed ? fields[++i] : undefined,
        status: NAMES[index !== '.' ? (tree === 'D' ? 'D' : index) : tree] ?? 'modified',
        staged: tree === '.', additions: 0, deletions: 0,
      });
    } else if (field.startsWith('u ')) {
      status.files.push({ path: field.split(' ').slice(10).join(' '), status: 'conflicted', staged: false, additions: 0, deletions: 0 });
    } else if (field.startsWith('? ')) {
      status.files.push({ path: field.slice(2), status: 'untracked', staged: false, additions: 0, deletions: 0 });
    }
  }
  return status;
}

export async function status(cwd: string): Promise<GitStatus> {
  if (!(await isRepo(cwd))) return { isRepo: false, ahead: 0, behind: 0, files: [], hasRemote: false };
  const root = await top(cwd);
  const [porcelain, numbers, remotes] = await Promise.all([
    git(root, ['status', '--porcelain=v2', '--branch', '--untracked-files=all', '-z']),
    base(root).then((from) => git(root, ['diff', '--numstat', '--no-renames', '-z', from])),
    git(root, ['remote']),
  ]);
  const result = parseStatus(porcelain);
  result.hasRemote = remotes.trim() !== '';
  const counts = new Map<string, [string, string]>();
  for (const line of numbers.split('\0')) {
    const [added, deleted, path] = line.split('\t');
    if (path) counts.set(path, [added, deleted]);
  }
  await Promise.all(result.files.map(async (file) => {
    const count = counts.get(file.path);
    if (count) {
      file.binary = count[0] === '-';
      file.additions = Number(count[0]) || 0;
      file.deletions = Number(count[1]) || 0;
    } else if (file.status === 'untracked') {
      const text = await readNew(join(root, file.path));
      file.binary = text === null;
      file.additions = text ? text.replace(/\n$/, '').split('\n').length : 0;
    }
  }));
  return result;
}

async function top(cwd: string): Promise<string> {
  return (await git(cwd, ['rev-parse', '--show-toplevel'])).trim();
}

/** Text of a file that git does not track yet. Null when it is binary or too large to show. */
async function readNew(path: string): Promise<string | null> {
  try {
    if ((await stat(path)).size > MAX_NEW_FILE) return null;
    const data = await readFile(path);
    return data.subarray(0, 8000).includes(0) ? null : data.toString('utf8');
  } catch {
    return null;
  }
}

export async function diff(cwd: string, file: GitFile): Promise<string> {
  const root = await top(cwd);
  inside(root, file.path);
  if (file.status === 'untracked') {
    const text = await readNew(join(root, file.path));
    if (!text) return '';
    const lines = text.replace(/\n$/, '').split('\n');
    return [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join('\n');
  }
  const paths = file.from ? [file.from, file.path] : [file.path];
  return git(root, ['diff', '--no-color', '--no-ext-diff', '-M', await base(root), '--', ...paths]);
}

export async function stage(cwd: string, paths: string[], on: boolean): Promise<void> {
  const root = await top(cwd);
  if (on) await git(root, ['add', '-A', '--', ...paths]);
  else if ((await base(root)) === EMPTY_TREE) await git(root, ['rm', '--cached', '-q', '--', ...paths]);
  else await git(root, ['restore', '--staged', '--', ...paths]);
}

/** Puts a file back to the last commit. A file that git does not know goes to the trash. */
export async function discard(cwd: string, file: GitFile, trash: (path: string) => Promise<void>): Promise<void> {
  const root = await top(cwd);
  const path = inside(root, file.path);
  const known = await git(root, ['cat-file', '-e', `HEAD:${file.path}`]).then(() => true, () => false);
  if (known) await git(root, ['restore', '--source=HEAD', '--staged', '--worktree', '--', file.path]);
  else {
    if (file.status !== 'untracked') await git(root, ['rm', '--cached', '-q', '--', file.path]);
    if (file.from) await git(root, ['restore', '--source=HEAD', '--staged', '--worktree', '--', file.from]);
    await trash(path);
  }
}

export async function commit(cwd: string, message: string, all: boolean): Promise<void> {
  const root = await top(cwd);
  if (all) await git(root, ['add', '-A']);
  await git(root, ['commit', '-m', message]);
}

export async function push(cwd: string): Promise<string> {
  const branch = (await git(cwd, ['branch', '--show-current'])).trim();
  if (!branch) throw new Error('There is no branch to push');
  await git(cwd, ['push', '-u', 'origin', branch], { timeout: 180_000 });
  return branch;
}

export async function init(cwd: string): Promise<void> {
  await git(cwd, ['init']);
}

/* Worktrees */

export function slug(text: string): string {
  const words = text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return words.slice(0, 6).join('-').slice(0, 40).replace(/-$/, '') || 'session';
}

export async function addWorktree(project: string, name: string, prefix: string) {
  const root = await top(project);
  if ((await base(root)) === EMPTY_TREE) throw new Error('A worktree needs a repository with at least one commit');
  const from = (await git(root, ['branch', '--show-current'])).trim() || (await base(root));
  const id = `${slug(name)}-${Math.random().toString(36).slice(2, 6)}`;
  const path = join(root, '.the-boss', 'worktrees', id);
  const branch = `${prefix}${id}`;
  await ignoreOwnFolder(root);
  await git(root, ['worktree', 'add', '-b', branch, path], { timeout: 180_000 });
  await copyIncluded(root, path);
  return { path, branch, base: from, cwd: join(path, relative(root, project)) };
}

async function ignoreOwnFolder(root: string): Promise<void> {
  const file = resolve(root, (await git(root, ['rev-parse', '--git-path', 'info/exclude'])).trim());
  const text = await readFile(file, 'utf8').catch(() => '');
  if (text.split('\n').includes('/.the-boss/')) return;
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, `${text && !text.endsWith('\n') ? '\n' : ''}/.the-boss/\n`);
}

/** Copies ignored files such as .env that .worktreeinclude names. */
async function copyIncluded(root: string, target: string): Promise<void> {
  const list = join(root, '.worktreeinclude');
  if (!(await stat(list).catch(() => null))) return;
  const files = await git(root, ['ls-files', '--others', '--ignored', `--exclude-from=${list}`, '-z']);
  for (const file of files.split('\0').filter((name) => name && !name.startsWith('.the-boss/'))) {
    await mkdir(dirname(join(target, file)), { recursive: true });
    await cp(join(root, file), join(target, file), { recursive: true });
  }
}

/** Removes a worktree. Reports instead of removing when it holds work that would be lost. */
export async function removeWorktree(project: string, path: string, force: boolean) {
  const exists = await stat(path).catch(() => null);
  if (exists && !force && (await git(path, ['status', '--porcelain'])).trim()) return { removed: false, dirty: true };
  if (exists) {
    await git(project, ['worktree', 'remove', '--force', path]).catch(async (error: unknown) => {
      if (process.platform !== 'win32') throw error;
      // Windows keeps the folder of a program that is still closing.
      await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });
  }
  await git(project, ['worktree', 'prune']);
  return { removed: true, dirty: false };
}

/* Checkpoints: commits outside any branch that hold the files as they were before a message. */

export async function checkpoint(cwd: string, ref: string): Promise<string | undefined> {
  if (!(await isRepo(cwd))) return undefined;
  const scratch = await mkdtemp(join(tmpdir(), 'the-boss-'));
  try {
    const index = join(scratch, 'index');
    const current = resolve(cwd, (await git(cwd, ['rev-parse', '--git-path', 'index'])).trim());
    await copyFile(current, index).catch(() => {});
    const env = {
      GIT_INDEX_FILE: index, GIT_AUTHOR_NAME: 'The Boss', GIT_AUTHOR_EMAIL: 'checkpoint@localhost',
      GIT_COMMITTER_NAME: 'The Boss', GIT_COMMITTER_EMAIL: 'checkpoint@localhost',
    };
    await git(cwd, ['add', '-A', '--', '.'], { env, timeout: 20_000 });
    const tree = (await git(cwd, ['write-tree'], { env })).trim();
    const id = (await git(cwd, ['commit-tree', tree, '-m', 'Checkpoint'], { env })).trim();
    await git(cwd, ['update-ref', `refs/the-boss/${ref}`, id]);
    return id;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Makes the files match a checkpoint. New files go to the trash. Returns the changed paths. */
export async function restore(cwd: string, target: string, ref: string, trash: (path: string) => Promise<void>): Promise<string[]> {
  const current = await checkpoint(cwd, ref); // So that going back can itself be undone with git.
  if (!current) throw new Error('This folder is not a git repository');
  const fields = (await git(cwd, ['diff', '--name-status', '--no-renames', '--relative', '-z', target, current])).split('\0');
  const back: string[] = [];
  const added: string[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) (fields[i] === 'A' ? added : back).push(fields[i + 1]);
  if (back.length) await git(cwd, ['restore', `--source=${target}`, '--worktree', '--', ...back]);
  for (const path of added) await trash(inside(cwd, path));
  return [...back, ...added];
}

export async function dropCheckpoints(cwd: string, session: string): Promise<void> {
  const refs = await git(cwd, ['for-each-ref', '--format=%(refname)', `refs/the-boss/${session}/`]).catch(() => '');
  for (const ref of refs.split('\n').filter(Boolean)) await git(cwd, ['update-ref', '-d', ref]);
}

/* Pull requests, through the GitHub CLI */

type Check = { name?: string; context?: string; status?: string; conclusion?: string; state?: string; detailsUrl?: string; targetUrl?: string };

export function checkState(check: Check): PullRequest['checks'][number]['state'] {
  const value = (check.conclusion || check.state || check.status || '').toUpperCase();
  if (value === 'SUCCESS' || value === 'NEUTRAL') return 'pass';
  if (value === 'SKIPPED') return 'skipped';
  if (['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(value)) return 'fail';
  return 'pending';
}

export async function pullRequest(cwd: string): Promise<{ available: boolean; pr: PullRequest | null; error?: string }> {
  try {
    const out = await exec('gh', ['pr', 'view', '--json', 'number,title,url,state,isDraft,statusCheckRollup'], cwd, { timeout: 20_000 });
    const pr = JSON.parse(out) as { number: number; title: string; url: string; state: string; isDraft: boolean; statusCheckRollup: Check[] };
    return {
      available: true,
      pr: {
        number: pr.number, title: pr.title, url: pr.url, state: pr.state, draft: pr.isDraft,
        checks: pr.statusCheckRollup.map((check) => ({
          name: check.name ?? check.context ?? 'check', state: checkState(check), url: check.detailsUrl ?? check.targetUrl,
        })),
      },
    };
  } catch (error) {
    const message = (error as Error).message;
    if (/no pull requests found/i.test(message)) return { available: true, pr: null };
    return { available: false, pr: null, error: message };
  }
}

export async function createPullRequest(cwd: string, title: string, body: string, draft: boolean): Promise<string> {
  await push(cwd);
  const out = await exec('gh', ['pr', 'create', '--title', title, '--body', body, ...(draft ? ['--draft'] : [])], cwd);
  return out.trim().split('\n').at(-1) ?? '';
}
