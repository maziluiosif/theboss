import { isAbsolute, relative, resolve } from 'node:path';

/** Resolves a path inside a folder, and refuses one that leads out of it. */
export function inside(root: string, path: string): string {
  const full = resolve(root, path);
  const rel = relative(root, full);
  if (rel.split(/[\\/]/)[0] === '..' || isAbsolute(rel)) throw new Error('That path is outside the project folder');
  return full;
}
