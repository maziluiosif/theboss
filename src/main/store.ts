import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ContextUsage, Item, SessionMeta, Settings, Todo } from '@shared/types';

export interface SavedSession {
  meta: SessionMeta;
  items: Item[];
  todos: Todo[];
  context?: ContextUsage;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system', paths: {}, allowBypass: false, notifications: true, branchPrefix: 'the-boss/', instructions: '',
  projects: [], last: { engine: 'claude', mode: 'ask', worktree: false },
};

/** Keeps everything as JSON files in the app's data folder. */
export class Store {
  settings: Settings = DEFAULT_SETTINGS;
  private writes = new Map<string, Promise<void>>();

  constructor(private dir: string) {}

  async load(): Promise<SavedSession[]> {
    await mkdir(this.sessionsDir, { recursive: true });
    const saved = await readJson<Partial<Settings>>(this.settingsFile);
    this.settings = { ...DEFAULT_SETTINGS, ...saved, last: { ...DEFAULT_SETTINGS.last, ...saved?.last } };
    const names = (await readdir(this.sessionsDir)).filter((name) => name.endsWith('.json'));
    const sessions = await Promise.all(names.map((name) => readJson<SavedSession>(join(this.sessionsDir, name))));
    return sessions.filter((session) => session?.meta?.id !== undefined) as SavedSession[];
  }

  async saveSettings(patch: Partial<Settings>): Promise<Settings> {
    this.settings = { ...this.settings, ...patch };
    await this.write(this.settingsFile, this.settings);
    return this.settings;
  }

  saveSession(session: SavedSession): Promise<void> {
    return this.write(this.sessionFile(session.meta.id), session);
  }

  async deleteSession(id: string): Promise<void> {
    const file = this.sessionFile(id);
    await this.writes.get(file);
    await rm(file, { force: true });
  }

  private get settingsFile(): string {
    return join(this.dir, 'settings.json');
  }

  private get sessionsDir(): string {
    return join(this.dir, 'sessions');
  }

  private sessionFile(id: string): string {
    return join(this.sessionsDir, `${id}.json`);
  }

  /** Writes to a side file first, so a crash can't leave half a file. One write per file at a time. */
  private write(file: string, value: unknown): Promise<void> {
    const text = JSON.stringify(value);
    const next = (this.writes.get(file) ?? Promise.resolve()).catch(() => {}).then(async () => {
      await writeFile(`${file}.tmp`, text);
      await rename(`${file}.tmp`, file);
    });
    this.writes.set(file, next);
    return next;
  }
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}
