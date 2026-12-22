import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import {
  ENGINE_NAMES, type Attachment, type EngineId, type Item, type NativeSession, type NewSession, type PermissionMode, type Prompt,
  type PromptAnswer, type SessionDetail, type SessionEvent, type SessionMeta, type ToolItem,
} from '@shared/types';
import type { Conversation, ConversationOptions, Engine, Sink } from './engines/types';
import * as git from './git';
import { withHandoff } from './handoff';
import type { SavedSession, Store } from './store';

/** An engine process that nobody has used for this long is closed. It resumes on the next message. */
const IDLE_MS = 10 * 60_000;
const DELTA_MS = 40;
const SAVE_MS = 800;

interface Live extends SessionDetail {
  index: Map<string, number>;
  conversation?: Conversation;
  waiting: Map<string, (answer: PromptAnswer | null) => void>;
  saveTimer?: NodeJS.Timeout;
  idleTimer?: NodeJS.Timeout;
  /** Transcript of the main session, for a side chat's first message. */
  background?: Item[];
}

export interface Notice {
  session: SessionMeta;
  kind: 'done' | 'input' | 'error';
  text: string;
}

export interface Deps {
  store: Store;
  engines: Record<EngineId, Engine>;
  emit(event: SessionEvent): void;
  notify(notice: Notice): void;
  trash(path: string): Promise<void>;
}

export class SessionManager {
  private sessions = new Map<string, Live>();
  private deltas = new Map<string, Extract<SessionEvent, { type: 'delta' }>>();
  private deltaTimer?: NodeJS.Timeout;

  constructor(private deps: Deps) {}

  load(saved: SavedSession[]): void {
    for (const { meta, items, todos, context } of saved) {
      // Whatever was running ended with the app.
      const settled = items.map((item): Item => {
        if (item.type === 'tool' && item.status === 'running') return { ...item, status: 'failed' };
        return 'streaming' in item && item.streaming ? { ...item, streaming: false } : item;
      });
      const status = meta.status === 'error' ? 'error' : 'idle';
      this.add({ meta: { ...meta, status }, items: settled, todos, context });
    }
  }

  private add(saved: SavedSession): Live {
    const live: Live = {
      ...saved, prompts: [], tasks: [], queue: [], commands: [], waiting: new Map(),
      index: new Map(saved.items.map((item, at) => [item.id, at])),
    };
    this.sessions.set(live.meta.id, live);
    return live;
  }

  private get(id: string): Live {
    const live = this.sessions.get(id);
    if (!live) throw new Error('This session no longer exists');
    return live;
  }

  list(): SessionMeta[] {
    return [...this.sessions.values()].map((live) => live.meta).filter((meta) => !meta.sideOf);
  }

  detail(id: string): SessionDetail {
    this.flushDeltas();
    const { meta, items, prompts, todos, tasks, queue, commands, context } = this.get(id);
    return { meta, items, prompts, todos, tasks, queue, commands, context };
  }

  get waitingCount(): number {
    return [...this.sessions.values()].filter((live) => live.meta.status === 'waiting').length;
  }

  async create(input: NewSession): Promise<SessionMeta> {
    if (!(await stat(input.project).catch(() => null))?.isDirectory()) throw new Error(`${input.project} is not a folder`);
    const title = titleOf(input.text);
    const now = Date.now();
    const meta: SessionMeta = {
      id: randomUUID(), title, project: input.project, cwd: input.project, engine: input.engine, model: input.model,
      effort: input.effort, mode: input.mode, native: {}, seen: {}, status: 'idle', createdAt: now, updatedAt: now,
      sideOf: input.sideOf,
    };
    if (input.worktree) {
      const { path, branch, base, cwd } = await git.addWorktree(input.project, title, this.deps.store.settings.branchPrefix);
      meta.worktree = { path, branch, base };
      meta.cwd = cwd;
    }
    const live = this.add({ meta, items: [], todos: [] });
    if (input.sideOf) {
      const main = this.get(input.sideOf);
      live.background = main.items;
      meta.cwd = main.meta.cwd;
    }
    this.deps.emit({ type: 'meta', meta });
    await this.send(meta.id, input.text, input.attachments);
    return live.meta;
  }

  /** Sends a message. While a turn runs, adds it to that turn, or queues it when the engine can't. */
  async send(id: string, text: string, attachments: Attachment[]): Promise<void> {
    const live = this.get(id);
    if (live.meta.archived) this.meta(live, { archived: false });
    if (live.meta.status === 'running' || live.meta.status === 'waiting') {
      if (!text.startsWith('/') && live.conversation && await live.conversation.steer(text, attachments)) {
        this.put(live, { type: 'user', id: randomUUID(), at: Date.now(), text, attachments, steer: true });
        return;
      }
      if (live.meta.status === 'running' || live.meta.status === 'waiting') {
        this.state(live, { queue: [...live.queue, { id: randomUUID(), text, attachments }] });
        return;
      }
    }
    await this.startTurn(live, text, attachments);
  }

  /** Stops the turn so that a queued message goes next. */
  async sendNow(id: string, queuedId: string): Promise<void> {
    const live = this.get(id);
    const queued = live.queue.find((entry) => entry.id === queuedId);
    if (!queued) return;
    this.state(live, { queue: [queued, ...live.queue.filter((entry) => entry !== queued)] });
    if (live.meta.status === 'running' || live.meta.status === 'waiting') await this.stop(live);
  }

  unqueue(id: string, queuedId: string): void {
    const live = this.get(id);
    this.state(live, { queue: live.queue.filter((entry) => entry.id !== queuedId) });
  }

  async interrupt(id: string): Promise<void> {
    const live = this.get(id);
    this.state(live, { queue: [] });
    await this.stop(live);
  }

  private async stop(live: Live): Promise<void> {
    for (const prompt of [...live.prompts]) this.settle(live, prompt.id, null);
    await live.conversation?.interrupt();
  }

  private async startTurn(live: Live, text: string, attachments: Attachment[]): Promise<void> {
    const { engine } = live.meta;
    clearTimeout(live.idleTimer);
    const message: Extract<Item, { type: 'user' }> = { type: 'user', id: randomUUID(), at: Date.now(), text, attachments };
    const earlier = live.background ?? live.items.slice(live.meta.seen[engine] ?? 0);
    this.put(live, message);
    this.meta(live, { status: 'running', updatedAt: Date.now(), unread: false });
    try {
      if (!live.meta.sideOf) {
        const checkpoint = await git.checkpoint(live.meta.cwd, `${live.meta.id}/${message.id}`).catch(() => undefined);
        if (checkpoint) this.put(live, { ...message, checkpoint });
      }
      const conversation = await this.open(live);
      // A slash command has to stay the first thing in the message, so the hand-over waits for the next one.
      const command = text.startsWith('/');
      const handoff = !command && earlier.some((item) => item.type === 'user');
      await conversation.send(handoff ? withHandoff(earlier, text, !!live.background) : text, attachments);
      if (!command || !earlier.length) {
        live.background = undefined;
        this.meta(live, { seen: { ...live.meta.seen, [engine]: live.items.length } });
      }
    } catch (error) {
      this.close(live);
      this.endTurn(live, engine, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private options(live: Live): ConversationOptions {
    const { cwd, native, engine, model, effort, mode, sideOf } = live.meta;
    const { allowBypass, instructions } = this.deps.store.settings;
    return {
      cwd, model, effort, instructions, allowBypass, side: !!sideOf, native: native[engine],
      mode: mode === 'bypass' && !allowBypass ? 'ask' : mode,
    };
  }

  private async open(live: Live): Promise<Conversation> {
    if (live.conversation) return live.conversation;
    const engine = this.deps.engines[live.meta.engine];
    const status = await engine.status(false);
    if (!status.installed) throw new Error(`${ENGINE_NAMES[engine.id]} is not installed. Open Settings › Engines to install it.`);
    live.conversation = engine.open(this.options(live), this.sink(live, engine.id));
    return live.conversation;
  }

  private close(live: Live): void {
    clearTimeout(live.idleTimer);
    live.conversation?.close();
    live.conversation = undefined;
  }

  private sink(live: Live, engine: EngineId): Sink {
    // Once a conversation is replaced, late reports from it must not reach the transcript.
    const current = () => live.meta.engine === engine && this.sessions.has(live.meta.id);
    const wake = () => {
      // Engines can start a turn on their own, for example when a background task ends.
      if (live.meta.status === 'idle' && live.conversation) this.meta(live, { status: 'running' });
    };
    return {
      item: (item) => {
        if (!current()) return;
        if (item.type !== 'notice') wake();
        this.put(live, item);
      },
      patchTool: (id, patch) => {
        if (current()) this.patchTool(live, id, patch);
      },
      delta: (itemId, field, text) => {
        if (current()) this.delta(live, itemId, field, text);
      },
      prompt: (prompt) => (current() ? this.ask(live, prompt) : Promise.resolve(null)),
      dismiss: (promptId) => this.settle(live, promptId, null),
      todos: (todos) => current() && this.state(live, { todos }),
      task: (task) => {
        if (!current()) return;
        const known = live.tasks.find((entry) => entry.id === task.id);
        this.state(live, {
          tasks: known
            ? live.tasks.map((entry) => (entry === known ? { ...known, ...task, title: known.title, detail: task.detail ?? known.detail } : entry))
            : [...live.tasks, task],
        });
      },
      commands: (commands) => current() && this.state(live, { commands }),
      context: (context) => current() && this.state(live, { context }),
      mode: (mode) => current() && live.meta.mode !== mode && this.meta(live, { mode }),
      native: (id) => {
        if (live.meta.native[engine] !== id && !live.meta.sideOf) this.meta(live, { native: { ...live.meta.native, [engine]: id } });
      },
      cost: (costUsd) => current() && this.meta(live, { costUsd }),
      turnEnd: (result) => this.endTurn(live, engine, result),
      followUp: (text) => void this.send(live.meta.id, text, []).catch(() => {}),
      lost: (reason) => {
        if (!current()) return;
        const busy = live.meta.status !== 'idle' && live.meta.status !== 'error';
        this.close(live);
        if (busy) this.endTurn(live, engine, { error: reason });
      },
    };
  }

  private endTurn(live: Live, engine: EngineId, result: Parameters<Sink['turnEnd']>[0]): void {
    if (!this.sessions.has(live.meta.id)) return;
    for (const prompt of [...live.prompts]) this.settle(live, prompt.id, null);
    for (const item of live.items) {
      if (item.type === 'tool' && item.status === 'running' && !live.tasks.some((task) => task.status === 'running')) {
        this.put(live, { ...item, status: 'failed' });
      } else if ('streaming' in item && item.streaming) this.put(live, { ...item, streaming: false });
    }
    if (result.error) this.put(live, { type: 'notice', id: randomUUID(), level: 'error', text: result.error });
    if (result.durationMs !== undefined || result.stopped) {
      this.put(live, { type: 'turn', id: randomUUID(), durationMs: result.durationMs ?? 0, stopped: result.stopped });
    }
    const seen = result.error ? live.meta.seen : { ...live.meta.seen, [engine]: live.items.length };
    this.meta(live, { status: result.error ? 'error' : 'idle', updatedAt: Date.now(), seen });

    const [next, ...queue] = live.queue;
    if (next && !result.error) {
      this.state(live, { queue });
      void this.startTurn(live, next.text, next.attachments);
      return;
    }
    if (!result.stopped) this.announce(live, result.error ? 'error' : 'done', result.error);
    live.idleTimer = setTimeout(() => {
      if (live.meta.status === 'idle' && !live.tasks.some((task) => task.status === 'running')) this.close(live);
    }, IDLE_MS);
  }

  private announce(live: Live, kind: Notice['kind'], text?: string): void {
    if (live.meta.sideOf) return;
    const last = live.items.findLast((item) => item.type === 'assistant');
    this.deps.notify({ session: live.meta, kind, text: text ?? (last?.type === 'assistant' ? last.text.slice(0, 200) : '') });
  }

  /* Prompts */

  private ask(live: Live, prompt: Prompt): Promise<PromptAnswer | null> {
    return new Promise((resolve) => {
      live.waiting.set(prompt.id, resolve);
      this.state(live, { prompts: [...live.prompts, prompt] });
      this.meta(live, { status: 'waiting' });
      this.announce(live, 'input', prompt.kind === 'permission' ? prompt.title : 'Has a question for you');
    });
  }

  answer(id: string, promptId: string, answer: PromptAnswer): void {
    this.settle(this.get(id), promptId, answer);
  }

  private settle(live: Live, promptId: string, answer: PromptAnswer | null): void {
    const resolve = live.waiting.get(promptId);
    if (!resolve) return;
    live.waiting.delete(promptId);
    this.state(live, { prompts: live.prompts.filter((prompt) => prompt.id !== promptId) });
    if (!live.prompts.length && live.meta.status === 'waiting') {
      // A plan of Codex waits for its answer after the turn has ended.
      const open = live.items.at(-1)?.type === 'turn';
      this.meta(live, { status: open ? 'idle' : 'running' });
    }
    resolve(answer);
  }

  /* Settings of a session */

  async configure(id: string, patch: { engine?: EngineId; model?: string; effort?: string; mode?: PermissionMode }): Promise<void> {
    const live = this.get(id);
    const switching = patch.engine !== undefined && patch.engine !== live.meta.engine;
    const busy = live.meta.status === 'running' || live.meta.status === 'waiting';
    if (switching && busy) throw new Error('Wait for the current turn to end before you switch to another engine');
    if (switching) {
      this.close(live);
      this.state(live, { commands: [], context: undefined });
      this.meta(live, { ...patch, model: patch.model, effort: patch.effort });
      return;
    }
    this.meta(live, patch);
    if (!live.conversation) return;
    const applied = await live.conversation.configure(this.options(live));
    if (applied) return;
    if (busy) throw new Error('This takes effect after the current turn. Stop it first, or wait.');
    this.close(live);
  }

  update(id: string, patch: { title?: string; archived?: boolean; pinned?: boolean; unread?: boolean }): void {
    const live = this.get(id);
    this.meta(live, patch.title === undefined ? patch : { ...patch, titleIsCustom: true });
    if (patch.archived) this.close(live);
  }

  async delete(id: string): Promise<void> {
    const live = this.get(id);
    this.close(live);
    clearTimeout(live.saveTimer);
    this.sessions.delete(id);
    await this.deps.store.deleteSession(id);
    await git.dropCheckpoints(live.meta.project, id).catch(() => {});
    this.deps.emit({ type: 'removed', id });
  }

  async removeWorktree(id: string, force: boolean): Promise<{ removed: boolean; dirty: boolean }> {
    const live = this.get(id);
    if (!live.meta.worktree) return { removed: true, dirty: false };
    this.close(live);
    const result = await git.removeWorktree(live.meta.project, live.meta.worktree.path, force);
    // The engines keep their conversations by folder, so the next message starts a new one with the transcript.
    if (result.removed) this.meta(live, { worktree: undefined, cwd: live.meta.project, native: {}, seen: {} });
    return result;
  }

  async restoreCheckpoint(id: string, itemId: string): Promise<{ files: string[] }> {
    const live = this.get(id);
    if (live.meta.status === 'running' || live.meta.status === 'waiting') throw new Error('Stop the current turn first');
    const item = live.items.find((entry) => entry.id === itemId);
    if (item?.type !== 'user' || !item.checkpoint) throw new Error('There is no checkpoint for this message');
    const files = await git.restore(live.meta.cwd, item.checkpoint, `${id}/before-restore`, this.deps.trash);
    this.put(live, {
      type: 'notice', id: randomUUID(), level: 'info',
      text: files.length ? `Restored ${files.length} file${files.length === 1 ? '' : 's'} to how they were before “${titleOf(item.text)}”.` : 'The files already match that point.',
    });
    return { files };
  }

  async import(native: NativeSession): Promise<SessionMeta> {
    const known = [...this.sessions.values()].find((live) => live.meta.native[native.engine] === native.id);
    if (known) return known.meta;
    const items = await this.deps.engines[native.engine].history(native);
    const meta: SessionMeta = {
      id: randomUUID(), title: titleOf(native.title), project: native.cwd, cwd: native.cwd, engine: native.engine, mode: 'ask',
      native: { [native.engine]: native.id }, seen: { [native.engine]: items.length }, status: 'idle',
      createdAt: native.updatedAt, updatedAt: Date.now(),
    };
    const live = this.add({ meta, items, todos: [] });
    this.meta(live, {});
    return meta;
  }

  /* Changing and reporting state */

  private put(live: Live, item: Item): void {
    this.flushDeltas();
    const at = live.index.get(item.id);
    if (at === undefined) {
      live.index.set(item.id, live.items.length);
      live.items = [...live.items, item];
    } else {
      const before = live.items[at];
      // An engine that reports the whole call again may leave out what it streamed.
      const merged = item.type === 'tool' && before.type === 'tool'
        ? { ...item, output: item.output ?? before.output, diffs: item.diffs ?? before.diffs } : item;
      live.items = live.items.with(at, merged);
      item = merged;
    }
    this.deps.emit({ type: 'item', id: live.meta.id, item });
    this.save(live);
  }

  private patchTool(live: Live, id: string, patch: Partial<ToolItem>): void {
    const item = live.items[live.index.get(id) ?? -1];
    if (item?.type === 'tool') this.put(live, { ...item, ...patch });
  }

  private delta(live: Live, itemId: string, field: 'text' | 'output', text: string): void {
    const at = live.index.get(itemId);
    const item = at === undefined ? undefined : live.items[at];
    if (!item) return;
    if (field === 'text' && 'text' in item) live.items[at!] = { ...item, text: item.text + text };
    else if (field === 'output' && item.type === 'tool') live.items[at!] = { ...item, output: (item.output ?? '') + text };
    else return;
    const key = `${live.meta.id}:${itemId}:${field}`;
    const pending = this.deltas.get(key);
    if (pending) pending.text += text;
    else this.deltas.set(key, { type: 'delta', id: live.meta.id, itemId, field, text });
    this.deltaTimer ??= setTimeout(() => this.flushDeltas(), DELTA_MS);
  }

  private flushDeltas(): void {
    clearTimeout(this.deltaTimer);
    this.deltaTimer = undefined;
    const pending = [...this.deltas.values()];
    this.deltas.clear();
    for (const event of pending) this.deps.emit(event);
  }

  private meta(live: Live, patch: Partial<SessionMeta>): void {
    live.meta = { ...live.meta, ...patch };
    this.deps.emit({ type: 'meta', meta: live.meta });
    this.save(live);
  }

  private state(live: Live, patch: Partial<Omit<SessionDetail, 'meta' | 'items'>>): void {
    Object.assign(live, patch);
    this.deps.emit({ type: 'state', id: live.meta.id, patch });
    this.save(live);
  }

  private save(live: Live): void {
    if (live.meta.sideOf) return;
    live.saveTimer ??= setTimeout(() => {
      live.saveTimer = undefined;
      void this.write(live);
    }, SAVE_MS);
  }

  private write({ meta, items, todos, context }: Live): Promise<void> {
    return this.deps.store.saveSession({ meta, items, todos, context }).catch((error) => console.error('Could not save', error));
  }

  async dispose(): Promise<void> {
    const writes: Promise<void>[] = [];
    for (const live of this.sessions.values()) {
      this.close(live);
      if (live.saveTimer) {
        clearTimeout(live.saveTimer);
        writes.push(this.write(live));
      }
    }
    await Promise.all(writes);
  }
}

export function titleOf(text: string): string {
  const line = text.trim().split('\n')[0].replace(/\s+/g, ' ');
  return line.length > 60 ? `${line.slice(0, 59)}…` : line || 'New session';
}
