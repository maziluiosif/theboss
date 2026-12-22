import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import type { DirEntry } from '@shared/types';
import { exec, isRepo } from './git';
import { inside } from './paths';

const MAX_TEXT = 2_000_000;
const SKIP = new Set(['.git', 'node_modules', '.the-boss', '.DS_Store']);

export async function listDir(cwd: string, path: string): Promise<DirEntry[]> {
  const dir = inside(cwd, path);
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.name !== '.git' && entry.name !== '.DS_Store')
    .map((entry) => ({ name: entry.name, path: relative(cwd, join(dir, entry.name)), dir: entry.isDirectory() }))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
}

export async function readText(cwd: string, path: string) {
  const full = inside(cwd, path);
  const { size, mtimeMs } = await stat(full);
  if (size > MAX_TEXT) return { text: '', binary: false, tooLarge: true, mtime: mtimeMs };
  const data = await readFile(full);
  const binary = data.subarray(0, 8000).includes(0);
  return { text: binary ? '' : data.toString('utf8'), binary, tooLarge: false, mtime: mtimeMs };
}

export async function writeText(cwd: string, path: string, text: string, mtime: number) {
  const full = inside(cwd, path);
  const before = await stat(full).catch(() => null);
  if (before && Math.abs(before.mtimeMs - mtime) > 1) {
    throw new Error('The file changed on disk since you opened it. Reload it first.');
  }
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, text);
  return { mtime: (await stat(full)).mtimeMs };
}

const lists = new Map<string, { at: number; files: Promise<string[]> }>();

function allFiles(cwd: string): Promise<string[]> {
  const cached = lists.get(cwd);
  if (cached && Date.now() - cached.at < 10_000) return cached.files;
  const files = isRepo(cwd).then(async (repo) => {
    if (!repo) return walk(cwd);
    const out = await exec('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], cwd);
    return out.split('\0').filter(Boolean);
  });
  lists.set(cwd, { at: Date.now(), files });
  return files;
}

async function walk(cwd: string): Promise<string[]> {
  const found: string[] = [];
  const queue = [cwd];
  while (queue.length && found.length < 20_000) {
    const dir = queue.shift()!;
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (SKIP.has(entry.name)) continue;
      if (entry.isDirectory()) queue.push(join(dir, entry.name));
      else found.push(relative(cwd, join(dir, entry.name)));
    }
  }
  return found;
}

/** Higher is better. Null when the letters of the query do not appear in order. */
export function score(path: string, query: string): number | null {
  const text = path.toLowerCase();
  const wanted = query.toLowerCase();
  const name = text.slice(text.lastIndexOf('/') + 1);
  if (name.startsWith(wanted)) return 1000 - path.length;
  if (name.includes(wanted)) return 800 - path.length;
  if (text.includes(wanted)) return 600 - path.length;
  let at = -1;
  for (const letter of wanted) {
    at = text.indexOf(letter, at + 1);
    if (at < 0) return null;
  }
  return 200 - path.length;
}

export async function findFiles(cwd: string, query: string): Promise<string[]> {
  const files = await allFiles(cwd);
  if (!query) return files.slice(0, 30);
  return files
    .map((path) => ({ path, rank: score(path.replaceAll('\\', '/'), query) }))
    .filter((entry): entry is { path: string; rank: number } => entry.rank !== null)
    .sort((a, b) => b.rank - a.rank)
    .slice(0, 30)
    .map((entry) => entry.path);
}
