import { createTwoFilesPatch } from 'diff';
import type { FileDiff } from '@shared/types';

/** Unified hunks between two texts, without the header lines. */
export function hunks(before: string, after: string): string {
  const patch = createTwoFilesPatch('a', 'b', before, after, '', '', { context: 3 });
  const start = patch.indexOf('@@');
  return start < 0 ? '' : patch.slice(start).trimEnd();
}

export function diffOf(path: string, before: string | null | undefined, after: string): FileDiff {
  return { path, kind: before == null ? 'add' : 'update', patch: hunks(before ?? '', after) };
}

/** Drops "diff --git", "---" and "+++" lines from a git-style patch. */
export function bodyOf(patch: string): string {
  const start = patch.search(/^@@/m);
  return start < 0 ? patch.trimEnd() : patch.slice(start).trimEnd();
}

export function clip(text: string, limit = 60_000): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n… ${text.length - limit} more characters`;
}
