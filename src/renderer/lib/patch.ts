export interface PatchLine {
  kind: 'add' | 'del' | 'same' | 'hunk';
  text: string;
  before?: number;
  after?: number;
}

/** Splits a unified diff into numbered lines. File headers are left out. */
export function parsePatch(patch: string): PatchLine[] {
  const lines: PatchLine[] = [];
  let before = 0;
  let after = 0;
  let inHunk = false;
  for (const line of patch.split('\n')) {
    const header = /^@@+ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (header) {
      before = Number(header[1]);
      after = Number(header[2]);
      inHunk = true;
      lines.push({ kind: 'hunk', text: header[3].trim() });
    } else if (!inHunk || line.startsWith('\\')) continue;
    else if (line.startsWith('diff --git ')) inHunk = false;
    else if (line.startsWith('+')) lines.push({ kind: 'add', text: line.slice(1), after: after++ });
    else if (line.startsWith('-')) lines.push({ kind: 'del', text: line.slice(1), before: before++ });
    else if (line.startsWith(' ')) lines.push({ kind: 'same', text: line.slice(1), before: before++, after: after++ });
  }
  return lines;
}

export function countChanges(patch: string): { added: number; deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const line of parsePatch(patch)) {
    if (line.kind === 'add') added++;
    else if (line.kind === 'del') deleted++;
  }
  return { added, deleted };
}
