import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import {
  getSessionMessages, listSessions, query,
  type CanUseTool, type EffortLevel, type Options, type PermissionMode as ClaudeMode, type PermissionUpdate, type Query,
  type SDKMessage, type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type {
  Attachment, EngineStatus, FileDiff, Item, ModelOption, NativeSession, PermissionMode, Question, Todo, ToolItem,
  ToolKind, UsageWindow,
} from '@shared/types';
import { locate, userEnv, type Launch } from '../env';
import { clip, diffOf } from './diffs';
import type { Conversation, ConversationOptions, Engine, Sink } from './types';

const TO_CLAUDE: Record<PermissionMode, ClaudeMode> = {
  ask: 'default', acceptEdits: 'acceptEdits', plan: 'plan', auto: 'auto', bypass: 'bypassPermissions',
};
const FROM_CLAUDE: Partial<Record<ClaudeMode, PermissionMode>> = {
  default: 'ask', acceptEdits: 'acceptEdits', plan: 'plan', auto: 'auto', bypassPermissions: 'bypass',
};
const READ_ONLY_TOOLS = ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch'];

type Block = { type: string; [key: string]: unknown };
type Input = Record<string, unknown>;

/** Lets a caller feed messages to a query while it runs. */
class Inbox<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private wake?: () => void;
  private ended = false;

  push(item: T): void {
    this.items.push(item);
    this.wake?.();
  }

  end(): void {
    this.ended = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    for (;;) {
      while (this.items.length) yield this.items.shift()!;
      if (this.ended) return;
      await new Promise<void>((resolve) => (this.wake = resolve));
    }
  }
}

export function toolKind(name: string): ToolKind {
  if (name.startsWith('mcp__')) return 'mcp';
  if (['Read', 'NotebookRead', 'LS'].includes(name)) return 'read';
  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(name)) return 'edit';
  if (['Bash', 'PowerShell', 'BashOutput', 'TaskOutput'].includes(name)) return 'command';
  if (['Grep', 'Glob', 'ToolSearch'].includes(name)) return 'search';
  if (['WebFetch', 'WebSearch'].includes(name)) return 'fetch';
  if (['Agent', 'Task', 'Workflow'].includes(name)) return 'agent';
  return 'other';
}

export function toolTitle(name: string, input: Input): string {
  const keys = ['file_path', 'notebook_path', 'command', 'pattern', 'url', 'query', 'description', 'subject', 'skill', 'path'];
  for (const key of keys) if (typeof input[key] === 'string' && input[key]) return input[key] as string;
  if (name === 'AskUserQuestion') return ((input.questions as Input[]) ?? []).map((q) => q.question).join(' · ');
  return '';
}

/** The change an edit tool is about to make, from its input alone. */
function plannedDiffs(name: string, input: Input): FileDiff[] | undefined {
  const path = String(input.file_path ?? '');
  if (!path) return undefined;
  if (name === 'Write') return [diffOf(path, null, String(input.content ?? ''))];
  if (name === 'Edit') return [diffOf(path, String(input.old_string ?? ''), String(input.new_string ?? ''))];
  return undefined;
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as Block[])
    .map((block) => (block.type === 'text' ? String(block.text) : block.type === 'image' ? '[image]' : ''))
    .filter(Boolean)
    .join('\n');
}

/** Turns the messages of Claude Code into transcript items. Also used to read old sessions. */
export class ClaudeTranslator {
  private streaming: { messageId: string; index: number; type: string; id: string }[] = [];
  private messageId = '';
  private finals = 0;
  private todos = new Map<string, Todo>();
  private taskInputs = new Map<string, { name: string; input: Input }>();
  private stopping = false;
  private answered = false;
  private retryId?: string;

  constructor(private sink: Sink) {}

  stop(): void {
    this.stopping = true;
  }

  handle(message: SDKMessage): void {
    switch (message.type) {
      case 'stream_event':
        if (!message.parent_tool_use_id) this.stream(message.event as unknown as Input);
        break;
      case 'assistant':
        this.assistant(
          message.message as unknown as { id: string; content: Block[] },
          message.parent_tool_use_id,
        );
        if (message.error === 'authentication_failed' || message.error === 'oauth_org_not_allowed') {
          this.sink.item(notice('error', 'Claude Code is not signed in. Open Settings › Engines to sign in.'));
        }
        break;
      case 'user':
        this.toolResults(message.message as { content: unknown }, message.tool_use_result);
        break;
      case 'system':
        this.system(message);
        break;
      case 'result': {
        this.sink.native(message.session_id);
        this.sink.cost(message.total_cost_usd);
        const stopped = this.stopping;
        this.stopping = false;
        let error: string | undefined;
        if (message.subtype !== 'success') {
          error = stopped ? undefined : message.errors.join('\n') || message.subtype.replaceAll('_', ' ');
        } else if (message.is_error && !this.answered) {
          error = message.result;
        } else if (message.result && !this.answered) {
          // Local slash commands answer here only.
          this.sink.item({ type: 'assistant', id: message.uuid, engine: 'claude', text: message.result });
        }
        this.answered = false;
        this.retryId = undefined;
        this.streaming = [];
        this.sink.turnEnd({ durationMs: message.duration_ms, stopped, error });
        break;
      }
    }
  }

  private stream(event: Input): void {
    const index = event.index as number;
    if (event.type === 'message_start') {
      this.messageId = (event.message as { id: string }).id;
      return;
    }
    if (event.type === 'content_block_start') {
      const { type } = event.content_block as Block;
      if (type !== 'text' && type !== 'thinking') return;
      const id = `${this.messageId}:${index}`;
      this.streaming.push({ messageId: this.messageId, index, type, id });
      this.sink.item(
        type === 'text'
          ? { type: 'assistant', id, engine: 'claude', text: '', streaming: true }
          : { type: 'thinking', id, text: '', streaming: true },
      );
      return;
    }
    if (event.type === 'content_block_delta') {
      const open = this.streaming.find((entry) => entry.messageId === this.messageId && entry.index === index);
      const delta = event.delta as { text?: string; thinking?: string };
      const text = delta.text ?? delta.thinking;
      if (open && text) this.sink.delta(open.id, 'text', text);
    }
  }

  private assistant(message: { id: string; content: Block[] }, parent: string | null): void {
    for (const block of message.content) {
      if (block.type === 'text' || block.type === 'thinking') {
        if (parent) continue;
        const text = String(block.text ?? block.thinking ?? '');
        const at = this.streaming.findIndex((entry) => entry.messageId === message.id && entry.type === block.type);
        const id = at >= 0 ? this.streaming.splice(at, 1)[0].id : `${message.id}:f${this.finals++}`;
        if (block.type === 'text') {
          this.answered = true;
          this.sink.item({ type: 'assistant', id, engine: 'claude', text });
        } else if (text || at >= 0) {
          this.sink.item({ type: 'thinking', id, text });
        }
      } else if (block.type === 'tool_use' || block.type === 'server_tool_use' || block.type === 'mcp_tool_use') {
        this.answered = true;
        this.toolUse(String(block.id), String(block.name), (block.input ?? {}) as Input, parent);
      }
    }
  }

  private toolUse(id: string, name: string, input: Input, parent: string | null): void {
    if (name === 'TodoWrite') {
      if (!parent) {
        this.sink.todos(
          ((input.todos as { content: string; status: Todo['status'] }[]) ?? []).map((todo) => ({
            text: todo.content, status: todo.status,
          })),
        );
      }
      return;
    }
    if (name === 'TaskCreate' || name === 'TaskUpdate') {
      if (!parent) this.taskInputs.set(id, { name, input });
      return;
    }
    if (name === 'TaskList' || name === 'TaskGet' || name === 'ExitPlanMode') return;
    this.sink.item({
      type: 'tool', id, name, kind: toolKind(name), status: 'running',
      title: toolTitle(name, input),
      input: clip(JSON.stringify(input, null, 2), 20_000),
      diffs: plannedDiffs(name, input),
      parent: parent ?? undefined,
    });
  }

  private toolResults(message: { content: unknown }, detail: unknown): void {
    if (!Array.isArray(message.content)) return;
    for (const block of message.content as Block[]) {
      if (block.type !== 'tool_result') continue;
      const id = String(block.tool_use_id);
      const task = this.taskInputs.get(id);
      if (task) {
        this.taskInputs.delete(id);
        if (!block.is_error) this.taskChange(task, detail);
        continue;
      }
      const output = resultText(block.content);
      const patch: Partial<ToolItem> = { status: block.is_error ? 'failed' : 'done', output: clip(output) };
      if (block.is_error && /doesn't want to|denied|rejected/i.test(output)) patch.status = 'denied';
      const edit = detail as { filePath?: string; originalFile?: string | null; structuredPatch?: PatchHunk[]; type?: string };
      if (edit?.structuredPatch?.length && edit.filePath) {
        patch.diffs = [{ path: edit.filePath, kind: 'update', patch: edit.structuredPatch.map(formatHunk).join('\n') }];
      }
      this.sink.patchTool(id, patch);
    }
  }

  private taskChange({ name, input }: { name: string; input: Input }, detail: unknown): void {
    if (name === 'TaskCreate') {
      const id = String((detail as { task?: { id?: string } })?.task?.id ?? this.todos.size + 1);
      this.todos.set(id, { id, text: String(input.subject), status: 'pending' });
    } else {
      const id = String(input.taskId);
      const todo = this.todos.get(id);
      if (!todo) return;
      if (input.status === 'deleted') this.todos.delete(id);
      else {
        this.todos.set(id, {
          id, text: String(input.subject ?? todo.text), status: (input.status as Todo['status']) ?? todo.status,
        });
      }
    }
    this.sink.todos([...this.todos.values()]);
  }

  private system(message: Extract<SDKMessage, { type: 'system' }>): void {
    switch (message.subtype) {
      case 'init':
        this.sink.native(message.session_id);
        break;
      case 'status': {
        const mode = message.permissionMode && FROM_CLAUDE[message.permissionMode];
        if (mode) this.sink.mode(mode);
        if (message.compact_error) this.sink.item(notice('error', `Compacting failed: ${message.compact_error}`));
        break;
      }
      case 'compact_boundary':
        this.answered = true;
        this.sink.item(notice('info', 'Earlier messages were compacted to free up context.'));
        break;
      case 'local_command_output':
        this.answered = true;
        this.sink.item({ type: 'assistant', id: message.uuid, engine: 'claude', text: message.content });
        break;
      case 'api_retry':
        this.sink.item({
          ...notice('warning', `The API is not answering. Retrying (${message.attempt}/${message.max_retries})…`),
          id: (this.retryId ??= crypto.randomUUID()),
        });
        break;
      case 'task_started':
        if (!message.ambient && !message.skip_transcript) {
          this.sink.task({ id: message.task_id, title: message.description, status: 'running', detail: message.subagent_type });
        }
        break;
      case 'task_notification':
        if (!message.ambient && !message.skip_transcript) {
          this.sink.task({ id: message.task_id, title: message.summary, status: message.status });
        }
        break;
    }
  }
}

interface PatchHunk { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }

function formatHunk(hunk: PatchHunk): string {
  return `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@\n${hunk.lines.join('\n')}`;
}

function notice(level: 'info' | 'warning' | 'error', text: string): Item {
  return { type: 'notice', id: crypto.randomUUID(), level, text };
}

async function toMessage(text: string, attachments: Attachment[]): Promise<SDKUserMessage> {
  const content: unknown[] = [];
  const paths: string[] = [];
  for (const file of attachments) {
    if (/^image\/(png|jpeg|gif|webp)$/.test(file.mime)) {
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: file.mime, data: (await readFile(file.path)).toString('base64') },
      });
    } else paths.push(file.path);
  }
  const suffix = paths.length ? `\n\nAttached files:\n${paths.map((path) => `- ${path}`).join('\n')}` : '';
  content.push({ type: 'text', text: text + suffix });
  return {
    type: 'user', parent_tool_use_id: null, message: { role: 'user', content } as SDKUserMessage['message'],
  };
}

class ClaudeConversation implements Conversation {
  private inbox = new Inbox<SDKUserMessage>();
  private query: Query;
  private translator: ClaudeTranslator;
  private closed = false;
  private stderr = '';
  private options: ConversationOptions;

  constructor(launch: Launch, env: NodeJS.ProcessEnv, options: ConversationOptions, private sink: Sink) {
    this.options = options;
    this.translator = new ClaudeTranslator(sink);
    this.query = query({
      prompt: this.inbox,
      options: {
        ...baseOptions(launch, env),
        cwd: options.cwd,
        resume: options.native,
        model: options.model,
        effort: options.effort as EffortLevel | undefined,
        permissionMode: options.side ? 'default' : TO_CLAUDE[options.mode],
        allowDangerouslySkipPermissions: options.allowBypass,
        tools: options.side ? READ_ONLY_TOOLS : { type: 'preset', preset: 'claude_code' },
        persistSession: !options.side,
        includePartialMessages: true,
        systemPrompt: {
          type: 'preset', preset: 'claude_code', ...(options.instructions ? { append: options.instructions } : {}),
        },
        canUseTool: this.ask,
        stderr: (data) => (this.stderr = (this.stderr + data).slice(-2000)),
      },
    });
    void this.read();
    this.query.initializationResult().then(
      (init) => sink.commands(init.commands.map(({ name, description }) => ({ name, description }))),
      () => {},
    );
  }

  async send(text: string, attachments: Attachment[]): Promise<void> {
    this.inbox.push(await toMessage(text, attachments));
  }

  async steer(text: string, attachments: Attachment[]): Promise<boolean> {
    this.inbox.push({ ...(await toMessage(text, attachments)), priority: 'next' });
    return true;
  }

  async interrupt(): Promise<void> {
    this.translator.stop();
    await this.query.interrupt();
  }

  async configure(next: ConversationOptions): Promise<boolean> {
    const before = this.options;
    if (next.allowBypass !== before.allowBypass && next.mode === 'bypass') return false;
    this.options = next;
    if (next.model !== before.model) await this.query.setModel(next.model);
    if (next.effort !== before.effort) {
      await this.query.applyFlagSettings({ effortLevel: (next.effort as EffortLevel | undefined) ?? null });
    }
    if (next.mode !== before.mode) await this.query.setPermissionMode(TO_CLAUDE[next.mode]);
    return true;
  }

  close(): void {
    this.closed = true;
    this.inbox.end();
    this.query.close();
  }

  private async read(): Promise<void> {
    try {
      for await (const message of this.query) {
        this.translator.handle(message);
        if (message.type === 'result') void this.reportContext();
      }
      if (!this.closed) this.sink.lost('Claude Code stopped. Send a message to start it again.');
    } catch (error) {
      if (this.closed) return;
      const detail = this.stderr.trim();
      this.sink.lost([error instanceof Error ? error.message : String(error), detail].filter(Boolean).join('\n'));
    }
  }

  private async reportContext(): Promise<void> {
    try {
      const usage = await this.query.getContextUsage({ detail: 'summary' });
      this.sink.context({ used: usage.totalTokens, size: usage.maxTokens });
    } catch {
      // The process is going away, or is too old to know.
    }
  }

  private ask: CanUseTool = async (tool, input, { signal, suggestions, title, description, decisionReason, suppressAlwaysAllowRule }) => {
    const id = crypto.randomUUID();
    signal.addEventListener('abort', () => this.sink.dismiss(id), { once: true });

    if (tool === 'AskUserQuestion') {
      const asked = (input.questions ?? []) as { question: string; header: string; multiSelect?: boolean; options: Question['options'] }[];
      const answer = await this.sink.prompt({
        kind: 'question', id,
        questions: asked.map((q) => ({
          id: q.question, header: q.header, question: q.question, multi: q.multiSelect, allowOther: true,
          options: q.options.map(({ label, description: hint }) => ({ label, description: hint })),
        })),
      });
      if (answer?.kind !== 'question' || !answer.answers) {
        return { behavior: 'deny', message: 'The user skipped the questions.' };
      }
      const answers = Object.fromEntries(Object.entries(answer.answers).map(([key, value]) => [key, value.join(', ')]));
      return { behavior: 'allow', updatedInput: { ...input, answers } };
    }

    if (tool === 'ExitPlanMode') {
      this.sink.item({ type: 'plan', id: `plan-${id}`, text: String(input.plan ?? '') });
      const answer = await this.sink.prompt({ kind: 'plan', id });
      if (answer?.kind === 'plan' && answer.approve) {
        const mode = answer.mode ?? 'ask';
        this.options = { ...this.options, mode };
        this.sink.mode(mode);
        return {
          behavior: 'allow', updatedInput: input,
          updatedPermissions: [{ type: 'setMode', mode: TO_CLAUDE[mode], destination: 'session' }],
        };
      }
      const note = answer?.kind === 'plan' ? answer.note : undefined;
      return { behavior: 'deny', message: note || 'The user wants to keep planning. Ask what to change.' };
    }

    const always = suppressAlwaysAllowRule ? undefined : suggestions?.length ? suggestions : undefined;
    const answer = await this.sink.prompt({
      kind: 'permission', id,
      title: toolKind(tool) === 'command' ? 'Allow Claude Code to run this command?'
        : toolKind(tool) === 'edit' ? 'Allow Claude Code to make this edit?' : title ?? `Allow Claude Code to use ${tool}?`,
      detail: plannedDiffs(tool, input) ? undefined : (tool === 'Bash' ? String(input.command) : description ?? toolTitle(tool, input)),
      reason: tool === 'Bash' ? (input.description as string) ?? decisionReason : decisionReason,
      diffs: plannedDiffs(tool, input),
      options: [
        { id: 'allow', label: 'Allow once', tone: 'allow' },
        ...(always ? [{ id: 'always', label: alwaysLabel(always), tone: 'always' as const }] : []),
        { id: 'deny', label: 'Deny', tone: 'deny' },
      ],
    });
    if (answer?.kind === 'permission' && answer.option !== 'deny') {
      return {
        behavior: 'allow', updatedInput: input,
        updatedPermissions: answer.option === 'always' ? always : undefined,
      };
    }
    const note = answer?.kind === 'permission' ? answer.note : undefined;
    return { behavior: 'deny', message: note ? `The user denied this and said: ${note}` : 'The user denied this action.' };
  };
}

function alwaysLabel(updates: PermissionUpdate[]): string {
  const first = updates[0];
  if (first.type === 'setMode' && first.mode === 'acceptEdits') return 'Allow all edits this session';
  if (first.type === 'addDirectories') return `Allow access to ${first.directories.join(', ')}`;
  if (first.type === 'addRules') {
    const rules = first.rules.map((rule) => rule.ruleContent ?? rule.toolName).join(', ');
    return `Always allow ${rules.length > 60 ? `${rules.slice(0, 57)}…` : rules}`;
  }
  return 'Always allow';
}

function baseOptions(launch: Launch, env: NodeJS.ProcessEnv): Options {
  return {
    pathToClaudeCodeExecutable: launch.path,
    env: { ...env, CLAUDE_AGENT_SDK_CLIENT_APP: 'the-boss' },
    settingSources: ['user', 'project', 'local'],
  };
}

export class ClaudeEngine implements Engine {
  readonly id = 'claude' as const;
  private cached?: Promise<EngineStatus>;
  private launch?: Launch;
  private env: NodeJS.ProcessEnv = {};

  constructor(private override: () => string | undefined) {}

  status(refresh: boolean): Promise<EngineStatus> {
    if (refresh) this.cached = undefined;
    this.cached ??= this.probe();
    return this.cached;
  }

  private async prepare(): Promise<Launch | null> {
    this.env = await userEnv();
    const launch = await locate('claude', this.override());
    this.launch = launch ?? undefined;
    return launch;
  }

  private async probe(): Promise<EngineStatus> {
    const launch = await this.prepare();
    if (!launch) return { id: 'claude', installed: false, signedIn: null, models: [] };
    const status: EngineStatus = { id: 'claude', installed: true, path: launch.path, signedIn: null, models: [] };
    const auth = await run(launch, ['auth', 'status'], this.env);
    try {
      const parsed = JSON.parse(auth) as { loggedIn?: boolean; email?: string };
      status.signedIn = parsed.loggedIn ?? null;
      status.account = parsed.email;
    } catch {
      // An older version prints text.
    }
    try {
      await this.withIdleQuery(async (idle) => {
        const init = await idle.initializationResult();
        status.version = init.claude_code_version;
        status.models = init.models.map((model, index): ModelOption => ({
          engine: 'claude', id: model.value, name: modelName(model), description: model.description,
          efforts: model.supportedEffortLevels ?? [], supportsAuto: model.supportsAutoMode,
          isDefault: model.value === 'default' || (index === 0 && !init.models.some((m) => m.value === 'default')),
        }));
      });
    } catch (error) {
      status.error = error instanceof Error ? error.message : String(error);
    }
    return status;
  }

  /** Runs a process that never gets a message, so it costs nothing. */
  private async withIdleQuery<T>(use: (idle: Query) => Promise<T>): Promise<T> {
    const inbox = new Inbox<SDKUserMessage>();
    const idle = query({ prompt: inbox, options: { ...baseOptions(this.launch!, this.env), persistSession: false } });
    const timeout = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('Claude Code did not answer in time')), 30_000).unref?.();
    });
    try {
      return await Promise.race([use(idle), timeout]);
    } finally {
      inbox.end();
      idle.close();
    }
  }

  open(options: ConversationOptions, sink: Sink): Conversation {
    if (!this.launch) throw new Error('Claude Code is not installed. Open Settings › Engines to install it.');
    return new ClaudeConversation(this.launch, this.env, options, sink);
  }

  async usage(): Promise<UsageWindow[]> {
    const status = await this.status(false);
    if (!status.installed || !status.signedIn) return [];
    return this.withIdleQuery(async (idle) => {
      const usage = await idle.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
      const windows: UsageWindow[] = [];
      const add = (label: string, window?: { utilization: number | null; resets_at: string | null } | null) => {
        if (window?.utilization == null) return;
        windows.push({
          engine: 'claude', label, usedPercent: window.utilization,
          resetsAt: window.resets_at ? Date.parse(window.resets_at) : undefined,
        });
      };
      add('5 hours', usage.rate_limits?.five_hour);
      add('7 days', usage.rate_limits?.seven_day);
      return windows;
    });
  }

  async nativeSessions(cwd: string): Promise<NativeSession[]> {
    const sessions = await listSessions({ dir: cwd, limit: 50 });
    return sessions.map((session) => ({
      engine: 'claude', id: session.sessionId, title: session.summary, cwd: session.cwd ?? cwd, updatedAt: session.lastModified,
    }));
  }

  async history(session: NativeSession): Promise<Item[]> {
    const items: Item[] = [];
    const find = (id: string) => items.findIndex((item) => item.id === id);
    const ignore = () => {};
    const translator = new ClaudeTranslator({
      item(item) {
        const at = find(item.id);
        if (at < 0) items.push(item);
        else items[at] = item;
      },
      patchTool(id, patch) {
        const at = find(id);
        if (at >= 0) items[at] = { ...items[at], ...patch } as Item;
      },
      delta: ignore, prompt: async () => null, dismiss: ignore, todos: ignore, task: ignore, commands: ignore,
      context: ignore, mode: ignore, native: ignore, cost: ignore, turnEnd: ignore,
      followUp: ignore, lost: ignore,
    });
    for (const message of await getSessionMessages(session.id, { dir: session.cwd })) {
      if (message.parent_tool_use_id) continue;
      const body = message.message as { content?: unknown };
      if (message.type === 'user') {
        const text = resultText(body.content).trim();
        if (text && !text.startsWith('<')) {
          items.push({ type: 'user', id: message.uuid, at: session.updatedAt, text });
          continue;
        }
      }
      if (message.type !== 'system') translator.handle(message as unknown as SDKMessage);
    }
    for (const item of items) if (item.type === 'tool' && item.status === 'running') item.status = 'failed';
    return items;
  }

  dispose(): void {}
}

/** Claude Code names a family, such as "Opus", and mentions the version only in the description. */
export function modelName({ displayName, description }: { displayName: string; description: string }): string {
  const current = /currently ([^)·]+)\)/.exec(description)?.[1];
  if (current) return `Default (${current})`;
  const versioned = /^([^·]+?) · /.exec(description)?.[1];
  return versioned?.startsWith(displayName) ? versioned : displayName;
}

export function run(launch: Launch, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve) => {
    execFile(launch.file, [...launch.args, ...args], { env, timeout: 20_000, windowsHide: true }, (_error, stdout, stderr) =>
      resolve(String(stdout) || String(stderr)));
  });
}
