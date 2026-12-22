import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import type {
  Attachment, EngineStatus, FileDiff, Item, ModelOption, NativeSession, PermissionMode, SlashCommand, Todo, ToolItem, ToolKind,
  UsageWindow,
} from '@shared/types';
import { locate, userEnv } from '../env';
import { run } from './claude';
import { clip, diffOf } from './diffs';
import { formContent, formQuestions, type FormSchema } from './elicitation';
import { RpcError, RpcProcess } from './rpc';
import type { Conversation, ConversationOptions, Engine, Sink } from './types';

type Json = Record<string, unknown>;

/** Agent Client Protocol: the interface that Google supports for other user interfaces. */
const PROTOCOL_VERSION = 1;
/** For calls that the start of the app waits for. */
const START_TIMEOUT = 15_000;
const AUTH_REQUIRED = -32000;
const SIGN_IN = 'Antigravity is not signed in. Open Settings › Engines to sign in.';

const TO_AGY: Record<PermissionMode, string> = {
  ask: 'default', acceptEdits: 'accept-edits', plan: 'plan', auto: 'auto', bypass: 'default',
};
const FROM_AGY: Record<string, PermissionMode> = {
  default: 'ask', 'accept-edits': 'acceptEdits', plan: 'plan', auto: 'auto',
};

interface ConfigChoice { value: string; name: string; description?: string | null }
interface ConfigOption {
  id: string; name: string; category?: string | null; type: string; currentValue: string;
  options: (ConfigChoice | { group: string; options: ConfigChoice[] })[];
}

function findOption(options: ConfigOption[] | null | undefined, category: string): ConfigOption | undefined {
  return options?.find((option) => option.category === category) ?? options?.find((option) => option.id === category);
}

function flatten(option: ConfigOption | undefined): ConfigChoice[] {
  return (option?.options ?? []).flatMap((entry) => ('group' in entry ? entry.options : [entry]));
}

interface ToolCall {
  toolCallId: string; title?: string | null; name?: string | null; kind?: string | null; status?: string | null;
  content?: ({ type: string } & Json)[] | null; locations?: { path: string }[] | null; rawInput?: unknown; rawOutput?: unknown;
}

const KINDS: Record<string, ToolKind> = {
  read: 'read', edit: 'edit', delete: 'edit', move: 'edit', search: 'search', execute: 'command', fetch: 'fetch',
};
const KIND_NAMES: Record<string, string> = {
  read: 'Read', edit: 'Edit', delete: 'Delete', move: 'Move', search: 'Search', execute: 'Shell', fetch: 'Fetch', think: 'Think',
};
const STATUS: Record<string, ToolItem['status']> = {
  pending: 'running', in_progress: 'running', completed: 'done', failed: 'failed',
};

function toolDiffs(call: ToolCall): FileDiff[] | undefined {
  const diffs = (call.content ?? []).filter((part) => part.type === 'diff')
    .map((part) => diffOf(String(part.path), part.oldText as string | null, String(part.newText)));
  return diffs.length ? diffs : undefined;
}

function toolItem(call: ToolCall): ToolItem {
  const kind = call.kind ?? 'other';
  const output = (call.content ?? []).filter((part) => part.type === 'content')
    .map((part) => String((part.content as { text?: string }).text ?? '')).filter(Boolean).join('\n');
  const command = (call.rawInput as { command?: string } | undefined)?.command;
  return {
    type: 'tool', id: call.toolCallId, kind: KINDS[kind] ?? 'other', name: KIND_NAMES[kind] ?? call.name ?? 'Tool',
    title: command ?? call.title ?? call.locations?.[0]?.path ?? '', status: STATUS[call.status ?? 'pending'] ?? 'running',
    input: call.rawInput === undefined ? undefined : clip(JSON.stringify(call.rawInput, null, 2), 20_000),
    output: output ? clip(output) : typeof call.rawOutput === 'string' ? clip(call.rawOutput) : undefined,
    diffs: toolDiffs(call),
  };
}

/** Turns ACP session updates into transcript items. Also used to read old sessions. */
export class AcpTranslator {
  readonly tools = new Map<string, ToolCall>();
  private open?: { id: string; kind: 'assistant' | 'thinking' | 'user'; messageId?: string; text: string };

  constructor(private sink: Sink, private replay = false) {}

  update(update: { sessionUpdate: string } & Json): void {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        this.chunk('assistant', update);
        return;
      case 'agent_thought_chunk':
        this.chunk('thinking', update);
        return;
      case 'user_message_chunk':
        if (this.replay) this.chunk('user', update);
        return;
      case 'tool_call':
      case 'tool_call_update': {
        this.flush();
        const patch = update as unknown as ToolCall;
        const call = { ...this.tools.get(patch.toolCallId), toolCallId: patch.toolCallId } as ToolCall;
        for (const [key, value] of Object.entries(patch)) if (value != null) (call as unknown as Json)[key] = value;
        this.tools.set(call.toolCallId, call);
        this.sink.item(toolItem(call));
        return;
      }
      case 'plan':
        this.sink.todos((update.entries as { content: string; status: Todo['status'] }[]).map(({ content, status }) => ({ text: content, status })));
        return;
      case 'plan_update': {
        const plan = update.plan as { type: string; planId: string; content?: string; entries?: { content: string; status: Todo['status'] }[] };
        if (plan.type === 'markdown') this.sink.item({ type: 'plan', id: `plan-${plan.planId}`, text: plan.content ?? '' });
        else if (plan.entries) this.sink.todos(plan.entries.map(({ content, status }) => ({ text: content, status })));
        return;
      }
      case 'available_commands_update':
        this.sink.commands((update.availableCommands as SlashCommand[]).map(({ name, description }) => ({ name, description })));
        return;
      case 'current_mode_update': {
        const mode = FROM_AGY[String(update.currentModeId)];
        if (mode) this.sink.mode(mode);
        return;
      }
      case 'usage_update':
        this.sink.context({ used: Number(update.used), size: Number(update.size) });
        return;
      case 'notice': {
        const severity = String(update.severity);
        this.sink.item({
          type: 'notice', id: crypto.randomUUID(), level: severity === 'error' || severity === 'warning' ? severity : 'info',
          text: [update.title, update.description].filter(Boolean).join('\n'),
        });
      }
    }
  }

  /** Marks the message that was streaming as complete. */
  flush(): void {
    const { open } = this;
    if (!open) return;
    this.open = undefined;
    if (open.kind === 'user') this.sink.item({ type: 'user', id: open.id, at: 0, text: open.text });
    else if (open.kind === 'thinking') this.sink.item({ type: 'thinking', id: open.id, text: open.text });
    else this.sink.item({ type: 'assistant', id: open.id, engine: 'antigravity', text: open.text });
  }

  private chunk(kind: 'assistant' | 'thinking' | 'user', update: Json): void {
    const content = update.content as { type: string; text?: string; uri?: string };
    const text = content.type === 'text' ? content.text ?? '' : content.type === 'image' ? '\n[image]\n' : content.uri ?? '';
    const messageId = (update.messageId as string | null) ?? undefined;
    if (this.open && (this.open.kind !== kind || this.open.messageId !== messageId)) this.flush();
    if (!this.open) {
      this.open = { id: crypto.randomUUID(), kind, messageId, text: '' };
      if (kind === 'assistant') this.sink.item({ type: 'assistant', id: this.open.id, engine: 'antigravity', text: '', streaming: true });
      if (kind === 'thinking') this.sink.item({ type: 'thinking', id: this.open.id, text: '', streaming: true });
    }
    this.open.text += text;
    if (kind !== 'user') this.sink.delta(this.open.id, 'text', text);
  }
}

interface SessionOpened { sessionId?: string; configOptions?: ConfigOption[] | null }

class AntigravityConversation implements Conversation {
  sessionId?: string;
  private ready: Promise<RpcProcess>;
  private translator: AcpTranslator;
  private config: ConfigOption[] = [];
  private stopping = false;
  /** Loading an old session replays it; the transcript already has those messages. */
  private muted = false;

  constructor(private engine: AntigravityEngine, private options: ConversationOptions, private sink: Sink) {
    this.translator = new AcpTranslator(sink);
    this.ready = this.start();
    this.ready.catch(() => {}); // Reported by the send that waits for it.
  }

  private async start(): Promise<RpcProcess> {
    const { cwd, native, mode, side } = this.options;
    const { rpc, capabilities } = await this.engine.server(mode === 'bypass' && !side);
    let opened: SessionOpened;
    if (native) {
      const resume = capabilities.sessionCapabilities?.resume;
      this.attach(rpc, native);
      this.muted = !resume;
      opened = await rpc.request<SessionOpened>(resume ? 'session/resume' : 'session/load', { sessionId: native, cwd, mcpServers: [] });
      this.muted = false;
    } else {
      opened = await rpc.request<SessionOpened>('session/new', { cwd, mcpServers: [] });
      this.attach(rpc, opened.sessionId!);
    }
    this.config = opened.configOptions ?? [];
    this.sink.native(this.sessionId!);
    await this.apply(rpc, {});
    return rpc;
  }

  private attach(rpc: RpcProcess, sessionId: string): void {
    this.sessionId = sessionId;
    this.engine.conversations.set(sessionId, { conversation: this, rpc });
  }

  /** Brings the session's own settings in line with the chosen ones. */
  private async apply(rpc: RpcProcess, before: Partial<ConversationOptions>): Promise<void> {
    const { model, effort, mode, side } = this.options;
    if (model && model !== before.model) await this.setOption(rpc, 'model', model);
    if (effort && (effort !== before.effort || model !== before.model)) await this.setOption(rpc, 'thought_level', effort);
    const target = side ? 'plan' : TO_AGY[mode];
    if (before.mode === undefined || TO_AGY[before.mode] !== target) {
      await rpc.request('session/set_mode', { sessionId: this.sessionId, modeId: target });
    }
  }

  private async setOption(rpc: RpcProcess, category: string, value: string): Promise<void> {
    const option = findOption(this.config, category);
    if (!option || option.currentValue === value || !flatten(option).some((choice) => choice.value === value)) return;
    const { configOptions } = await rpc.request<{ configOptions: ConfigOption[] }>(
      'session/set_config_option', { sessionId: this.sessionId, configId: option.id, value },
    );
    this.config = configOptions;
  }

  async send(text: string, attachments: Attachment[]): Promise<void> {
    const rpc = await this.ready.catch((error: unknown) => {
      throw error instanceof RpcError && error.code === AUTH_REQUIRED ? new Error(SIGN_IN) : error;
    });
    const prompt: Json[] = [{ type: 'text', text }];
    for (const file of attachments) {
      if (file.mime.startsWith('image/')) {
        prompt.push({ type: 'image', mimeType: file.mime, data: (await readFile(file.path)).toString('base64') });
      } else prompt.push({ type: 'resource_link', name: file.name, uri: pathToFileURL(file.path).href, mimeType: file.mime });
    }
    const startedAt = Date.now();
    this.stopping = false;
    rpc.request<{ stopReason: string }>('session/prompt', { sessionId: this.sessionId, prompt }).then(
      ({ stopReason }) => {
        this.translator.flush();
        const error = stopReason === 'refusal' ? 'The model refused to continue.'
          : stopReason.startsWith('max_') ? `The turn reached a limit (${stopReason.replaceAll('_', ' ')}).` : undefined;
        this.sink.turnEnd({ durationMs: Date.now() - startedAt, stopped: stopReason === 'cancelled', error });
      },
      (error: Error) => {
        this.translator.flush();
        if (!rpc.alive) return; // lost() reports it.
        const message = error instanceof RpcError && error.code === AUTH_REQUIRED ? SIGN_IN : error.message;
        this.sink.turnEnd({ durationMs: Date.now() - startedAt, stopped: this.stopping, error: this.stopping ? undefined : message });
      },
    );
  }

  async steer(): Promise<boolean> {
    return false;
  }

  async interrupt(): Promise<void> {
    this.stopping = true;
    (await this.ready).notify('session/cancel', { sessionId: this.sessionId });
  }

  async configure(next: ConversationOptions): Promise<boolean> {
    const before = this.options;
    // Bypassing permissions is a flag of the process, not of the session.
    if ((next.mode === 'bypass') !== (before.mode === 'bypass')) return false;
    this.options = next;
    await this.apply(await this.ready, before);
    return true;
  }

  close(): void {
    if (!this.sessionId) return;
    const entry = this.engine.conversations.get(this.sessionId);
    this.engine.conversations.delete(this.sessionId);
    entry?.rpc.request('session/close', { sessionId: this.sessionId }).catch(() => {});
  }

  lost(reason: string): void {
    this.sink.lost(reason);
  }

  update(update: { sessionUpdate: string } & Json): void {
    if (update.sessionUpdate === 'config_option_update') this.config = update.configOptions as ConfigOption[];
    else if (!this.muted || update.sessionUpdate === 'available_commands_update') this.translator.update(update);
  }

  async request(method: string, params: Json, id: string): Promise<unknown> {
    if (method === 'session/request_permission') {
      const options = params.options as { optionId: string; name: string; kind: string }[];
      const patch = params.toolCall as ToolCall;
      const call = { ...this.translator.tools.get(patch.toolCallId), ...patch };
      const item = toolItem(call);
      const answer = await this.sink.prompt({
        kind: 'permission', id, diffs: item.diffs,
        title: item.kind === 'command' ? 'Allow Antigravity to run this command?' : item.kind === 'edit'
          ? 'Allow Antigravity to make these edits?' : `Allow ${call.title ?? item.name}?`,
        detail: item.diffs ? undefined : item.title,
        options: options.map((option) => ({
          id: option.optionId, label: option.name,
          tone: option.kind === 'allow_once' ? 'allow' : option.kind === 'allow_always' ? 'always' : 'deny',
        })),
      });
      if (answer?.kind !== 'permission') return { outcome: { outcome: 'cancelled' } };
      const chosen = options.find((option) => option.optionId === answer.option);
      if (chosen?.kind.startsWith('reject')) {
        this.sink.patchTool(patch.toolCallId, { status: 'denied' });
        if (answer.note) this.sink.followUp(answer.note);
      }
      return { outcome: { outcome: 'selected', optionId: answer.option } };
    }
    if (method === 'elicitation/create' && params.mode === 'form') {
      const schema = params.requestedSchema as FormSchema;
      const answer = await this.sink.prompt({ kind: 'question', id, questions: formQuestions(schema) });
      if (answer?.kind !== 'question' || !answer.answers) return { action: 'decline' };
      return { action: 'accept', content: formContent(schema, answer.answers) };
    }
    throw new RpcError(`Unsupported request ${method}`, -32601);
  }
}

interface Capabilities {
  loadSession?: boolean;
  sessionCapabilities?: { resume?: object | null; list?: object | null; options?: object | null; close?: object | null; delete?: object | null };
}

interface Server { rpc: RpcProcess; capabilities: Capabilities }

/** Conversations share one `agy acp` process, plus one for those that bypass permissions. */
export class AntigravityEngine implements Engine {
  readonly id = 'antigravity' as const;
  readonly conversations = new Map<string, { conversation: { update(update: never): void; lost(reason: string): void; request(method: string, params: Json, id: string): Promise<unknown> }; rpc: RpcProcess }>();
  private servers = new Map<boolean, Promise<Server>>();
  private cached?: Promise<EngineStatus>;

  constructor(private override: () => string | undefined) {}

  server(bypass: boolean): Promise<Server> {
    let server = this.servers.get(bypass);
    if (!server) {
      server = this.launch(bypass);
      this.servers.set(bypass, server);
      server.catch(() => this.servers.delete(bypass));
    }
    return server;
  }

  private async launch(bypass: boolean): Promise<Server> {
    const launch = await locate('antigravity', this.override());
    if (!launch) throw new Error('Antigravity CLI is not installed. Open Settings › Engines to install it.');
    const rpc: RpcProcess = new RpcProcess({
      file: launch.file, args: [...launch.args, 'acp', ...(bypass ? ['--dangerously-skip-permissions'] : [])],
      env: await userEnv(), header: true,
      onNotification: (method, params: Json) => {
        if (method === 'session/update') {
          this.conversations.get(String(params.sessionId))?.conversation.update(params.update as never);
        }
      },
      onRequest: async (method, params: Json, id) => {
        const entry = this.conversations.get(String(params.sessionId));
        if (!entry) throw new RpcError('Unknown session', -32602);
        return entry.conversation.request(method, params, `agy-${bypass ? 'b' : 'n'}-${id}`);
      },
      onExit: (reason) => {
        this.servers.delete(bypass);
        for (const [id, entry] of [...this.conversations]) {
          if (entry.rpc !== rpc) continue;
          this.conversations.delete(id);
          entry.conversation.lost(`Antigravity stopped: ${reason}`);
        }
      },
    });
    const { agentCapabilities } = await rpc.request<{ agentCapabilities?: Capabilities }>('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientInfo: { name: 'the-boss', title: 'The Boss', version: '0.1.0' },
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false }, terminal: false,
        session: { notices: {} }, plan: {}, elicitation: { form: {} },
      },
    }, START_TIMEOUT).catch((error: unknown) => {
      rpc.kill();
      throw error;
    });
    return { rpc, capabilities: agentCapabilities ?? {} };
  }

  status(refresh: boolean): Promise<EngineStatus> {
    if (refresh) this.cached = undefined;
    this.cached ??= this.probe();
    return this.cached;
  }

  private async probe(): Promise<EngineStatus> {
    const launch = await locate('antigravity', this.override());
    if (!launch) return { id: 'antigravity', installed: false, signedIn: null, models: [] };
    const status: EngineStatus = { id: 'antigravity', installed: true, path: launch.path, signedIn: null, models: [] };
    status.version = (await run(launch, ['--version'], await userEnv())).trim().split('\n')[0];
    try {
      const { rpc, capabilities } = await this.server(false);
      let opened: SessionOpened;
      if (capabilities.sessionCapabilities?.options) opened = await rpc.request('session/options', { cwd: homedir() }, START_TIMEOUT);
      else {
        opened = await rpc.request('session/new', { cwd: homedir(), mcpServers: [] }, START_TIMEOUT);
        const drop = capabilities.sessionCapabilities?.delete ? 'session/delete' : 'session/close';
        rpc.request(drop, { sessionId: opened.sessionId }).catch(() => {});
      }
      status.signedIn = true;
      const model = findOption(opened.configOptions, 'model');
      const effort = findOption(opened.configOptions, 'thought_level');
      const auto = flatten(findOption(opened.configOptions, 'mode')).some((choice) => choice.value === 'auto');
      status.models = flatten(model).map((choice): ModelOption => ({
        engine: 'antigravity', id: choice.value, name: choice.name, description: choice.description ?? undefined,
        efforts: flatten(effort).map((level) => level.value), defaultEffort: effort?.currentValue,
        isDefault: choice.value === model?.currentValue, supportsAuto: auto,
      }));
    } catch (error) {
      if (error instanceof RpcError && error.code === AUTH_REQUIRED) status.signedIn = false;
      else status.error = error instanceof Error ? error.message : String(error);
    }
    return status;
  }

  open(options: ConversationOptions, sink: Sink): Conversation {
    return new AntigravityConversation(this, options, sink);
  }

  async usage(): Promise<UsageWindow[]> {
    return []; // ACP does not report quotas.
  }

  async nativeSessions(cwd: string): Promise<NativeSession[]> {
    const { rpc, capabilities } = await this.server(false);
    if (!capabilities.sessionCapabilities?.list) return [];
    const { sessions } = await rpc.request<{ sessions: { sessionId: string; title?: string | null; cwd: string; updatedAt?: string | null }[] }>(
      'session/list', { cwd }, START_TIMEOUT,
    );
    return sessions.map((session) => ({
      engine: 'antigravity', id: session.sessionId, title: session.title ?? 'Untitled', cwd: session.cwd,
      updatedAt: session.updatedAt ? Date.parse(session.updatedAt) : 0,
    }));
  }

  async history(session: NativeSession): Promise<Item[]> {
    const { rpc, capabilities } = await this.server(false);
    if (!capabilities.loadSession) return [];
    const items: Item[] = [];
    const ignore = () => {};
    const translator = new AcpTranslator({
      item(item) {
        const at = items.findIndex((other) => other.id === item.id);
        if (at < 0) items.push(item);
        else items[at] = item;
      },
      patchTool: ignore, delta: ignore, prompt: async () => null, dismiss: ignore, todos: ignore, task: ignore,
      commands: ignore, context: ignore, mode: ignore, native: ignore, cost: ignore, turnEnd: ignore, followUp: ignore, lost: ignore,
    }, true);
    this.conversations.set(session.id, {
      rpc,
      conversation: {
        update: (update) => translator.update(update), lost: ignore,
        request: async () => { throw new RpcError('Not running', -32601); },
      },
    });
    try {
      await rpc.request('session/load', { sessionId: session.id, cwd: session.cwd, mcpServers: [] });
    } finally {
      this.conversations.delete(session.id);
    }
    translator.flush();
    rpc.request('session/close', { sessionId: session.id }).catch(() => {});
    return items;
  }

  dispose(): void {
    for (const server of this.servers.values()) void server.then(({ rpc }) => rpc.kill(), () => {});
  }
}
