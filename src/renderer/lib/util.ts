export const isMac = window.boss.platform === 'darwin';

/** Shortcut as the platform writes it: "mod+shift+d" becomes ⇧⌘D or Ctrl+Shift+D. */
export function keys(shortcut: string): string {
  const parts = shortcut.split('+');
  if (isMac) {
    const symbols: Record<string, string> = { mod: '⌘', shift: '⇧', alt: '⌥', ctrl: '⌃', enter: '↩', esc: 'esc' };
    return parts.map((part) => symbols[part] ?? part.toUpperCase()).join('');
  }
  const names: Record<string, string> = { mod: 'Ctrl', shift: 'Shift', alt: 'Alt', ctrl: 'Ctrl', enter: 'Enter', esc: 'Esc' };
  return parts.map((part) => names[part] ?? part.toUpperCase()).join('+');
}

export function basename(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path;
}

export function shortPath(path: string, cwd?: string): string {
  if (cwd && path.startsWith(cwd)) return path.slice(cwd.length).replace(/^[\\/]/, '') || path;
  return path;
}

export function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function ago(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 10_080) return `${Math.floor(minutes / 1440)}d`;
  return new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function tokens(count: number): string {
  return count < 1000 ? String(count) : count < 1_000_000 ? `${Math.round(count / 1000)}k` : `${(count / 1_000_000).toFixed(1)}M`;
}

const LANGUAGES: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', py: 'python',
  rs: 'rust', go: 'go', java: 'java', kt: 'kotlin', swift: 'swift', rb: 'ruby', php: 'php', cs: 'csharp', c: 'c', h: 'c',
  cpp: 'cpp', hpp: 'cpp', css: 'css', scss: 'scss', html: 'xml', xml: 'xml', vue: 'xml', json: 'json', yml: 'yaml', yaml: 'yaml',
  md: 'markdown', sh: 'bash', bash: 'bash', zsh: 'bash', sql: 'sql', toml: 'ini', ini: 'ini',
};

export function languageOf(path: string): string | undefined {
  return LANGUAGES[path.split('.').pop()?.toLowerCase() ?? ''];
}
