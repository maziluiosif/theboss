import type {
  Attachment, EngineStatus, FileDiff, Item, ModelOption, NativeSession, PermissionMode, SlashCommand, Todo, ToolItem,
  ToolStatus, UsageWindow,
} from '@shared/types';
import { locate, userEnv, type Launch } from '../env';
import { run } from './claude';
import { bodyOf, clip } from './diffs';
import { formContent, formQuestions, type FormSchema } from './elicitation';
import { RpcError, RpcProcess } from './rpc';
import type { Conversation, ConversationOptions, Engine, Sink } from './types';

type Json = Record<string, unknown>;
type CodexItem = Json & { type: string; id: string };

const INIT_PROMPT =
  'Create an AGENTS.md file for this repository: build, test and lint commands, the architecture, and the conventions ' +
  'that a coding agent needs to know. If one exists, improve it.';

const BUILT_IN: SlashCommand[] = [
  { name: 'compact', description: 'Summarize the conversation to free up context' },
  { name: 'review', description: 'Review the uncommitted changes' },
  { name: 'init', description: 'Create an AGENTS.md file for this project' },
];

/** The approval and sandbox settings that match each permission mode. */
export function codexPolicy(mode: PermissionMode, cwd: string) {
  const readOnly = { type: 'readOnly', networkAccess: false };
  const workspace = {
    type: 'workspaceWrite', writableRoots: [cwd], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false,
  };
  switch (mode) {
    case 'ask':
      return { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandboxPolicy: readOnly, sandbox: 'read-only' };
    case 'plan':
      return { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandboxPolicy: readOnly, sandbox: 'read-only' };
    case 'acceptEdits':
      return { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandboxPolicy: workspace, sandbox: 'workspace-write' };
    case 'auto':
      return { approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandboxPolicy: workspace, sandbox: 'workspace-write' };
    case 'bypass':
      return { approvalPolicy: 'never', approvalsReviewer: 'user', sandboxPolicy: { type: 'dangerFullAccess' }, sandbox: 'danger-full-access' };
  }
}

const SHELL = /^(?:(?:\S*\/)?(?:ba|z|da)?sh -l?c|(?:"[^"]*(?:pwsh|powershell)(?:\.exe)?"|\S*(?:pwsh|powershell)(?:\.exe)?)(?: -NoProfile)? -Command) /i;

/** Codex reports commands with the shell that runs them; people only want to see their own part. */
export function unwrapCommand(command: string): string {
  const inner = command.replace(SHELL, '');
  const match = inner === command ? null : /^(['"])([\s\S]*)\1$/.exec(inner);
  if (!match) return inner;
  return match[1] === "'" ? match[2].replaceAll(`'\\''`, "'").replaceAll(`'"'"'`, "'") : match[2].replace(/\\(["\\$`])/g, '$1');
}

function fileDiffs(changes: { path: string; kind: { type: FileDiff['kind'] }; diff: string }[]): FileDiff[] {
  return changes.map(({ path, kind, diff }) => {
    if (kind.type === 'update' || diff.startsWith('@@')) return { path, kind: kind.type, patch: bodyOf(diff) };
    // Added and deleted files come as plain content.
    const lines = diff.replace(/\n$/, '').split('\n');
    const sign = kind.type === 'add' ? '+' : '-';
    const header = kind.type === 'add' ? `@@ -0,0 +1,${lines.length} @@` : `@@ -1,${lines.length} +0,0 @@`;
    return { path, kind: kind.type, patch: [header, ...lines.map((line) => sign + line)].join('\n') };
  });
}

function toolStatus(status: unknown): ToolStatus {
  if (status === 'inProgress') return 'running';
  if (status === 'declined') return 'denied';
  return status === 'failed' ? 'failed' : 'done';
}

/** Transcript item for a Codex item. Null for the ones that are not shown. */
export function translate(item: CodexItem): Item | null {
  const tool = (rest: Pick<ToolItem, 'kind' | 'name' | 'title'> & Partial<ToolItem>): ToolItem => ({
    type: 'tool', id: item.id, status: toolStatus(item.status), ...rest,
  });
  switch (item.type) {
    case 'agentMessage':
      return { type: 'assistant', id: item.id, engine: 'codex', text: String(item.text ?? '') };
    case 'plan':
      return { type: 'plan', id: item.id, text: String(item.text ?? '') };
    case 'reasoning': {
      const text = [...((item.summary as string[]) ?? []), ...((item.content as string[]) ?? [])].join('\n\n');
      return { type: 'thinking', id: item.id, text };
    }
    case 'commandExecution':
      return tool({
        kind: 'command', name: 'Shell', title: unwrapCommand(String(item.command)),
        output: item.aggregatedOutput ? clip(String(item.aggregatedOutput)) : undefined,
      });
    case 'fileChange': {
      const diffs = fileDiffs(item.changes as Parameters<typeof fileDiffs>[0]);
      return tool({ kind: 'edit', name: 'Edit', title: diffs.map((diff) => diff.path).join(', '), diffs });
    }
    case 'mcpToolCall': {
      const result = item.result as { content?: { text?: string }[] } | null;
      const error = item.error as { message?: string } | null;
      return tool({
        kind: 'mcp', name: `${item.server}: ${item.tool}`, title: '',
        input: clip(JSON.stringify(item.arguments, null, 2) ?? '', 20_000),
        output: error?.message ?? result?.content?.map((part) => part.text ?? '').join('\n'),
      });
    }
    case 'dynamicToolCall':
      return tool({ kind: 'other', name: String(item.tool), title: '', input: JSON.stringify(item.arguments, null, 2) });
    case 'webSearch':
      return tool({ kind: 'fetch', name: 'WebSearch', title: String(item.query ?? '') });
    case 'collabAgentToolCall':
      return tool({ kind: 'agent', name: String(item.tool), title: String(item.prompt ?? '').split('\n')[0] });
    case 'imageView':
      return tool({ kind: 'read', name: 'View image', title: String(item.path) });
    case 'exitedReviewMode':
      return { type: 'assistant', id: item.id, engine: 'codex', text: String(item.review) };
    case 'contextCompaction':
      return { type: 'notice', id: item.id, level: 'info', text: 'Earlier messages were compacted to free up context.' };
    default:
      return null;
  }
}

class CodexConversation implements Conversation {
  threadId?: string;
  private ready: Promise<void>;
  private turnId?: string;
  private startedAt = 0;
  private model = '';
  private planned = false;
  private skills = new Map<string, string>();
  private stopping = false;
  private retryId?: string;

  constructor(private engine: CodexEngine, private options: ConversationOptions, private sink: Sink) {
    this.ready = this.start();
    this.ready.catch(() => {}); // Reported by the send that waits for it.
  }

  private async start(): Promise<void> {
    const { cwd, model, native, instructions, side } = this.options;
    const { approvalPolicy, approvalsReviewer, sandbox } = codexPolicy(this.options.mode, cwd);
    const common = {
      cwd, model: model ?? null, approvalPolicy: side ? 'never' : approvalPolicy, approvalsReviewer,
      sandbox: side ? 'read-only' : sandbox, developerInstructions: instructions || null,
    };
    const server = await this.engine.server();
    const response = await server.request<{ thread: { id: string }; model: string }>(
      native ? 'thread/resume' : 'thread/start',
      native ? { ...common, threadId: native, excludeTurns: true } : { ...common, ephemeral: side },
    );
    this.threadId = response.thread.id;
    this.model = response.model;
    this.engine.conversations.set(this.threadId, this);
    this.sink.native(this.threadId);
    this.sink.commands(BUILT_IN);
    void this.loadSkills(server);
  }

  private async loadSkills(server: RpcProcess): Promise<void> {
    try {
      const { data } = await server.request<{ data: { skills: { name: string; description: string; path: string; enabled: boolean }[] }[] }>(
        'skills/list', { cwds: [this.options.cwd] },
      );
      const skills = data.flatMap((entry) => entry.skills).filter((skill) => skill.enabled);
      for (const skill of skills) this.skills.set(skill.name, skill.path);
      this.sink.commands([...BUILT_IN, ...skills.map(({ name, description }) => ({ name, description }))]);
    } catch {
      // Older versions have no skills.
    }
  }

  private toInput(text: string, attachments: Attachment[]): Json[] {
    const images = attachments.filter((file) => file.mime.startsWith('image/'));
    const others = attachments.filter((file) => !file.mime.startsWith('image/'));
    const input: Json[] = images.map((file) => ({ type: 'localImage', path: file.path }));
    const command = /^\/(\S+)\s*([\s\S]*)$/.exec(text);
    const skill = command && this.skills.get(command[1]);
    if (skill) input.push({ type: 'skill', name: command[1], path: skill });
    let body = skill ? command[2] : text;
    if (others.length) body += `\n\nAttached files:\n${others.map((file) => `- ${file.path}`).join('\n')}`;
    if (body.trim()) input.push({ type: 'text', text: body, text_elements: [] });
    return input;
  }

  async send(text: string, attachments: Attachment[]): Promise<void> {
    await this.ready;
    const server = await this.engine.server();
    const { threadId } = this;
    this.startedAt = Date.now();
    this.planned = false;
    this.stopping = false;
    const command = text.trim();
    if (command === '/compact') {
      await server.request('thread/compact/start', { threadId });
      return;
    }
    if (command === '/review') {
      await server.request('review/start', { threadId, target: { type: 'uncommittedChanges' }, delivery: 'inline' });
      return;
    }
    const { mode, effort, cwd, side } = this.options;
    const model = this.options.model ?? this.model;
    const { approvalPolicy, approvalsReviewer, sandboxPolicy } = codexPolicy(mode, cwd);
    const response = await server.request<{ turn: { id: string } }>('turn/start', {
      threadId, cwd, model, effort: effort ?? null, summary: 'auto',
      input: this.toInput(command === '/init' ? INIT_PROMPT : text, attachments),
      ...(side ? {} : { approvalPolicy, approvalsReviewer, sandboxPolicy }),
      collaborationMode: {
        mode: mode === 'plan' ? 'plan' : 'default',
        settings: { model, reasoning_effort: effort ?? null, developer_instructions: null },
      },
    });
    this.turnId = response.turn.id;
  }

  async steer(text: string, attachments: Attachment[]): Promise<boolean> {
    if (!this.turnId) return false;
    const server = await this.engine.server();
    try {
      await server.request('turn/steer', {
        threadId: this.threadId, expectedTurnId: this.turnId, input: this.toInput(text, attachments),
      });
      return true;
    } catch {
      return false; // The turn has just ended, or is of a kind that takes no messages.
    }
  }

  async interrupt(): Promise<void> {
    this.stopping = true;
    const server = await this.engine.server();
    if (this.turnId) await server.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId });
  }

  async configure(options: ConversationOptions): Promise<boolean> {
    this.options = options; // Sent along with the next turn.
    return true;
  }

  close(): void {
    if (!this.threadId) return;
    this.engine.conversations.delete(this.threadId);
    void this.engine.running?.request('thread/unsubscribe', { threadId: this.threadId }).catch(() => {});
  }

  lost(reason: string): void {
    this.sink.lost(reason);
  }

  notification(method: string, params: Json): void {
    const itemId = String(params.itemId ?? '');
    switch (method) {
      case 'turn/started':
        this.turnId = (params.turn as { id: string }).id;
        break;
      case 'item/started':
      case 'item/completed': {
        const raw = params.item as CodexItem;
        const item = translate(raw);
        if (!item) break;
        const streaming = method === 'item/started';
        if (item.type === 'plan' && !streaming) this.planned = true;
        if (item.type === 'thinking' && !streaming && !item.text) break;
        if (item.type === 'assistant' || item.type === 'thinking' || item.type === 'plan') this.sink.item({ ...item, streaming });
        else this.sink.item(item);
        break;
      }
      case 'item/agentMessage/delta':
      case 'item/plan/delta':
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta':
        this.sink.delta(itemId, 'text', String(params.delta));
        break;
      case 'item/reasoning/summaryPartAdded':
        if (params.summaryIndex) this.sink.delta(itemId, 'text', '\n\n');
        break;
      case 'item/commandExecution/outputDelta':
        this.sink.delta(itemId, 'output', String(params.delta));
        break;
      case 'item/fileChange/patchUpdated':
        this.sink.patchTool(itemId, { diffs: fileDiffs(params.changes as Parameters<typeof fileDiffs>[0]) });
        break;
      case 'turn/plan/updated':
        this.sink.todos((params.plan as { step: string; status: string }[]).map(({ step, status }): Todo => ({
          text: step, status: status === 'inProgress' ? 'in_progress' : (status as Todo['status']),
        })));
        break;
      case 'thread/tokenUsage/updated': {
        const usage = params.tokenUsage as { last: { totalTokens: number }; modelContextWindow: number | null };
        if (usage.modelContextWindow) this.sink.context({ used: usage.last.totalTokens, size: usage.modelContextWindow });
        break;
      }
      case 'model/rerouted':
        this.sink.item(warning(`Codex switched this turn from ${params.fromModel} to ${params.toModel}.`));
        break;
      case 'error': {
        const { error, willRetry } = params as { error: { message: string }; willRetry: boolean };
        if (willRetry) this.sink.item({ ...warning(`${error.message}. Retrying…`), id: (this.retryId ??= crypto.randomUUID()) });
        break;
      }
      case 'turn/completed': {
        const turn = params.turn as { status: string; durationMs: number | null; error: { message: string; additionalDetails: string | null } | null };
        this.turnId = undefined;
        this.retryId = undefined;
        const stopped = turn.status === 'interrupted' || this.stopping;
        const error = turn.status === 'failed'
          ? [turn.error?.message, turn.error?.additionalDetails].filter(Boolean).join('\n') || 'The turn failed'
          : undefined;
        this.sink.turnEnd({ durationMs: turn.durationMs ?? Date.now() - this.startedAt, stopped, error });
        if (this.planned && !stopped && !error && this.options.mode === 'plan') void this.offerPlan();
        break;
      }
    }
  }

  /** Codex ends its turn with the plan, so approving it starts a new one. */
  private async offerPlan(): Promise<void> {
    const answer = await this.sink.prompt({ kind: 'plan', id: crypto.randomUUID() });
    if (answer?.kind !== 'plan') return;
    if (!answer.approve) {
      if (answer.note) this.sink.followUp(answer.note);
      return;
    }
    const mode = answer.mode ?? 'ask';
    this.options = { ...this.options, mode };
    this.sink.mode(mode);
    this.sink.followUp('Implement the plan.');
  }

  async request(method: string, params: Json, id: string): Promise<unknown> {
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const network = params.networkApprovalContext as { host?: string } | null;
        const decision = await this.approve({
          id, title: network?.host ? `Allow a connection to ${network.host}?` : 'Allow Codex to run this command?',
          detail: params.command ? unwrapCommand(String(params.command)) : undefined, reason: params.reason,
        });
        return { decision };
      }
      case 'item/fileChange/requestApproval': {
        const decision = await this.approve({
          id, title: 'Allow Codex to make these edits?', reason: params.reason, item: String(params.itemId),
        });
        return { decision };
      }
      case 'item/permissions/requestApproval': {
        const asked = params.permissions as { network: unknown; fileSystem: unknown };
        const decision = await this.approve({
          id, title: 'Allow Codex to get more access?', reason: params.reason, detail: JSON.stringify(asked, null, 2),
        });
        if (decision === 'decline' || decision === 'cancel') return { permissions: {}, scope: 'turn' };
        const permissions = Object.fromEntries(Object.entries(asked).filter(([, value]) => value != null));
        return { permissions, scope: decision === 'acceptForSession' ? 'session' : 'turn' };
      }
      case 'item/tool/requestUserInput': {
        const questions = params.questions as {
          id: string; header: string; question: string; isOther: boolean; isSecret: boolean; options: { label: string; description: string }[] | null;
        }[];
        const answer = await this.sink.prompt({
          kind: 'question', id,
          questions: questions.map((q) => ({
            id: q.id, header: q.header, question: q.question, options: q.options ?? [], secret: q.isSecret,
            allowOther: q.isOther || !q.options?.length,
          })),
        });
        const answers = answer?.kind === 'question' && answer.answers ? answer.answers : {};
        return { answers: Object.fromEntries(Object.entries(answers).map(([key, value]) => [key, { answers: value }])) };
      }
      case 'mcpServer/elicitation/request': {
        const schema = (params.requestedSchema ?? {}) as FormSchema;
        if (Object.keys(schema.properties ?? {}).length) {
          const answer = await this.sink.prompt({ kind: 'question', id, questions: formQuestions(schema) });
          if (answer?.kind !== 'question' || !answer.answers) return { action: 'decline', content: null, _meta: null };
          return { action: 'accept', content: formContent(schema, answer.answers), _meta: null };
        }
        const decision = await this.approve({ id, title: `${params.serverName} asks for confirmation`, detail: params.message, once: true });
        return { action: decision === 'accept' ? 'accept' : 'decline', content: decision === 'accept' ? {} : null, _meta: null };
      }
      default:
        throw new RpcError(`Unsupported request ${method}`, -32601);
    }
  }

  private async approve(ask: { id: string; title: string; detail?: unknown; reason?: unknown; item?: string; once?: boolean }) {
    const answer = await this.sink.prompt({
      kind: 'permission', id: ask.id, title: ask.title,
      detail: ask.detail ? String(ask.detail) : undefined, reason: ask.reason ? String(ask.reason) : undefined,
      diffs: ask.item ? this.engine.diffs.get(ask.item) : undefined,
      options: [
        { id: 'accept', label: 'Allow once', tone: 'allow' },
        ...(ask.once ? [] : [{ id: 'acceptForSession', label: 'Allow for this session', tone: 'always' as const }]),
        { id: 'decline', label: 'Deny', tone: 'deny' },
      ],
    });
    if (answer?.kind !== 'permission') return 'cancel';
    if (answer.option === 'decline' && answer.note) void this.steer(answer.note, []);
    return answer.option;
  }
}

function warning(text: string): Item & { type: 'notice' } {
  return { type: 'notice', id: crypto.randomUUID(), level: 'warning', text };
}

/** All Codex conversations share one `codex app-server` process. */
export class CodexEngine implements Engine {
  readonly id = 'codex' as const;
  readonly conversations = new Map<string, CodexConversation>();
  /** File changes by item, because an approval request names only the item. */
  readonly diffs = new Map<string, FileDiff[]>();
  running?: RpcProcess;
  private starting?: Promise<RpcProcess>;
  private cached?: Promise<EngineStatus>;

  constructor(private override: () => string | undefined) {}

  server(): Promise<RpcProcess> {
    if (this.running?.alive) return Promise.resolve(this.running);
    this.starting ??= this.launch().finally(() => (this.starting = undefined));
    return this.starting;
  }

  private async launch(): Promise<RpcProcess> {
    const launch = await locate('codex', this.override());
    if (!launch) throw new Error('Codex is not installed. Open Settings › Engines to install it.');
    const server: RpcProcess = new RpcProcess({
      file: launch.file, args: [...launch.args, 'app-server'], env: await userEnv(), header: false,
      onNotification: (method, params: Json) => {
        if (method === 'account/updated') this.cached = undefined;
        if (method === 'item/started' || method === 'item/completed') {
          const item = params.item as CodexItem;
          if (item.type === 'fileChange') {
            if (method === 'item/started') this.diffs.set(item.id, fileDiffs(item.changes as Parameters<typeof fileDiffs>[0]));
            else this.diffs.delete(item.id);
          }
        }
        this.conversations.get(String(params.threadId))?.notification(method, params);
      },
      onRequest: async (method, params: Json, id) => {
        const conversation = this.conversations.get(String(params.threadId));
        if (!conversation) throw new RpcError('Unknown thread', -32602);
        return conversation.request(method, params, `codex-${id}`);
      },
      onExit: (reason) => {
        if (this.running === server) this.running = undefined;
        const open = [...this.conversations.values()];
        this.conversations.clear();
        for (const conversation of open) conversation.lost(`Codex stopped: ${reason}`);
      },
    });
    await server.request('initialize', {
      clientInfo: { name: 'the_boss', title: 'The Boss', version: '0.1.0' },
      capabilities: { experimentalApi: true, requestAttestation: false },
    }, 15_000);
    server.notify('initialized');
    this.running = server;
    return server;
  }

  status(refresh: boolean): Promise<EngineStatus> {
    if (refresh) this.cached = undefined;
    this.cached ??= this.probe();
    return this.cached;
  }

  private async probe(): Promise<EngineStatus> {
    const launch: Launch | null = await locate('codex', this.override());
    if (!launch) return { id: 'codex', installed: false, signedIn: null, models: [] };
    const status: EngineStatus = { id: 'codex', installed: true, path: launch.path, signedIn: null, models: [] };
    status.version = (await run(launch, ['--version'], await userEnv())).trim().replace(/^codex(-cli)?\s+/, '');
    try {
      const server = await this.server();
      const { account, requiresOpenaiAuth } = await server.request<{
        account: { type: string; email?: string } | null; requiresOpenaiAuth: boolean;
      }>('account/read', {}, 15_000);
      status.signedIn = account !== null || !requiresOpenaiAuth;
      status.account = account?.email ?? (account?.type === 'apiKey' ? 'API key' : undefined);
      if (process.platform === 'win32') {
        const { status: sandbox } = await server.request<{ status: string }>('windowsSandbox/readiness', undefined, 15_000);
        if (sandbox === 'notConfigured') {
          status.hint = 'The Windows sandbox of Codex is not set up, so Codex can ask before each change even when edits are accepted. Run codex once in a terminal to set it up.';
        }
      }
      let cursor: string | null = null;
      do {
        const page: { data: CodexModel[]; nextCursor: string | null } = await server.request('model/list', { cursor }, 15_000);
        status.models.push(...page.data.filter((model) => !model.hidden).map((model): ModelOption => ({
          engine: 'codex', id: model.model, name: model.displayName, description: model.description,
          efforts: model.supportedReasoningEfforts.map((effort) => effort.reasoningEffort),
          defaultEffort: model.defaultReasoningEffort, isDefault: model.isDefault, supportsAuto: true,
        })));
        cursor = page.nextCursor;
      } while (cursor);
    } catch (error) {
      status.error = error instanceof Error ? error.message : String(error);
    }
    return status;
  }

  open(options: ConversationOptions, sink: Sink): Conversation {
    return new CodexConversation(this, options, sink);
  }

  async usage(): Promise<UsageWindow[]> {
    const status = await this.status(false);
    if (!status.installed || !status.signedIn) return [];
    const server = await this.server();
    const { rateLimits } = await server.request<{ rateLimits: Record<'primary' | 'secondary', RateWindow | null> }>('account/rateLimits/read', undefined);
    return [rateLimits.primary, rateLimits.secondary].filter((window) => window !== null).map((window) => ({
      engine: 'codex', label: windowLabel(window.windowDurationMins), usedPercent: window.usedPercent,
      resetsAt: window.resetsAt ? window.resetsAt * 1000 : undefined,
    }));
  }

  async nativeSessions(cwd: string): Promise<NativeSession[]> {
    const server = await this.server();
    const { data } = await server.request<{ data: { id: string; name: string | null; preview: string; cwd: string; updatedAt: number }[] }>(
      'thread/list', { cwd, limit: 50 },
    );
    return data.map((thread) => ({
      engine: 'codex', id: thread.id, title: thread.name ?? thread.preview, cwd: thread.cwd, updatedAt: thread.updatedAt * 1000,
    }));
  }

  async history(session: NativeSession): Promise<Item[]> {
    const server = await this.server();
    const { thread } = await server.request<{ thread: { turns: { startedAt: number | null; items: CodexItem[] }[] } }>(
      'thread/read', { threadId: session.id, includeTurns: true },
    );
    return thread.turns.flatMap((turn) => turn.items.map((item): Item | null => {
      if (item.type !== 'userMessage') return translate(item);
      const text = (item.content as { type: string; text?: string }[]).map((part) => part.text ?? '').join('\n').trim();
      return { type: 'user', id: item.id, at: (turn.startedAt ?? 0) * 1000 || session.updatedAt, text };
    })).filter((item) => item !== null);
  }

  dispose(): void {
    this.running?.kill();
  }
}

interface CodexModel {
  model: string; displayName: string; description: string; hidden: boolean; isDefault: boolean;
  supportedReasoningEfforts: { reasoningEffort: string }[]; defaultReasoningEffort: string;
}

interface RateWindow { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null }

function windowLabel(minutes: number | null): string {
  if (!minutes) return 'Limit';
  return minutes >= 1440 ? `${Math.round(minutes / 1440)} days` : `${Math.round(minutes / 60)} hours`;
}
