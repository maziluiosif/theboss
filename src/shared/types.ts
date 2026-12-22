/** Types shared by the main process, the preload bridge and the renderer. */

export type EngineId = 'claude' | 'codex' | 'antigravity';

export const ENGINE_IDS: EngineId[] = ['claude', 'codex', 'antigravity'];

export const ENGINE_NAMES: Record<EngineId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
};

/** One vocabulary for permissions. Each engine maps it to its own settings. */
export type PermissionMode = 'ask' | 'acceptEdits' | 'plan' | 'auto' | 'bypass';

export const PERMISSION_MODES: { id: PermissionMode; name: string; hint: string }[] = [
  { id: 'ask', name: 'Ask permissions', hint: 'Asks before edits and commands' },
  { id: 'acceptEdits', name: 'Accept edits', hint: 'Edits files freely, asks before other commands' },
  { id: 'plan', name: 'Plan mode', hint: 'Explores and proposes a plan, changes nothing' },
  { id: 'auto', name: 'Auto mode', hint: 'An automatic reviewer replaces routine prompts' },
  { id: 'bypass', name: 'Bypass permissions', hint: 'Never asks. Only for sandboxes' },
];

export interface ModelOption {
  engine: EngineId;
  /** Value passed to the engine. */
  id: string;
  name: string;
  description?: string;
  efforts: string[];
  defaultEffort?: string;
  isDefault?: boolean;
  supportsAuto?: boolean;
}

export interface EngineStatus {
  id: EngineId;
  installed: boolean;
  path?: string;
  version?: string;
  /** null while unknown: the engine gives no way to tell without a session. */
  signedIn: boolean | null;
  account?: string;
  error?: string;
  /** Something the user can set up to make it work better. */
  hint?: string;
  models: ModelOption[];
}

export interface Attachment {
  name: string;
  path: string;
  mime: string;
}

export interface FileDiff {
  path: string;
  kind: 'add' | 'update' | 'delete';
  /** Unified diff hunks, without the file header. */
  patch: string;
}

export type ToolKind =
  | 'read' | 'edit' | 'command' | 'search' | 'fetch' | 'agent' | 'mcp' | 'other';

export type ToolStatus = 'running' | 'done' | 'failed' | 'denied';

export type Item =
  | { type: 'user'; id: string; at: number; text: string; attachments?: Attachment[]; checkpoint?: string; steer?: boolean }
  | { type: 'assistant'; id: string; text: string; engine: EngineId; streaming?: boolean }
  | { type: 'plan'; id: string; text: string; streaming?: boolean }
  | { type: 'thinking'; id: string; text: string; streaming?: boolean }
  | {
      type: 'tool';
      id: string;
      kind: ToolKind;
      /** Name the engine gives the tool. */
      name: string;
      /** Short subject: a path, a command, a query. */
      title: string;
      status: ToolStatus;
      input?: string;
      output?: string;
      diffs?: FileDiff[];
      /** Tool call of the subagent this one ran in. */
      parent?: string;
    }
  | { type: 'notice'; id: string; level: 'info' | 'warning' | 'error'; text: string }
  | { type: 'turn'; id: string; durationMs: number; costUsd?: number; stopped?: boolean };

export type ToolItem = Extract<Item, { type: 'tool' }>;

export interface Todo {
  id?: string;
  text: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface Question {
  id: string;
  header?: string;
  question: string;
  multi?: boolean;
  allowOther?: boolean;
  secret?: boolean;
  options: { label: string; description?: string }[];
}

export type Prompt =
  | {
      kind: 'permission';
      id: string;
      title: string;
      detail?: string;
      reason?: string;
      diffs?: FileDiff[];
      options: { id: string; label: string; tone: 'allow' | 'always' | 'deny' }[];
    }
  | { kind: 'question'; id: string; questions: Question[] }
  | { kind: 'plan'; id: string };

export type PromptAnswer =
  | { kind: 'permission'; option: string; note?: string }
  | { kind: 'question'; answers: Record<string, string[]> | null }
  | { kind: 'plan'; approve: boolean; mode?: PermissionMode; note?: string };

export interface SlashCommand {
  name: string;
  description: string;
}

export interface ContextUsage {
  used: number;
  size: number;
}

export interface BackgroundTask {
  id: string;
  title: string;
  status: 'running' | 'completed' | 'failed' | 'stopped';
  detail?: string;
}

export type SessionStatus = 'idle' | 'running' | 'waiting' | 'error';

export interface SessionMeta {
  id: string;
  title: string;
  titleIsCustom?: boolean;
  /** Folder the user picked. */
  project: string;
  /** Folder the agent works in: the project, or a worktree of it. */
  cwd: string;
  worktree?: { path: string; branch: string; base: string };
  engine: EngineId;
  model?: string;
  effort?: string;
  mode: PermissionMode;
  /** Ids of the engines' own conversations, so that each can be resumed. */
  native: Partial<Record<EngineId, string>>;
  /** How many items each engine's conversation has seen, for hand-offs. */
  seen: Partial<Record<EngineId, number>>;
  status: SessionStatus;
  createdAt: number;
  updatedAt: number;
  archived?: boolean;
  pinned?: boolean;
  unread?: boolean;
  /** Set on side chats, which stay out of the sidebar. */
  sideOf?: string;
  costUsd?: number;
}

export interface QueuedMessage {
  id: string;
  text: string;
  attachments: Attachment[];
}

export interface SessionDetail {
  meta: SessionMeta;
  items: Item[];
  prompts: Prompt[];
  todos: Todo[];
  tasks: BackgroundTask[];
  queue: QueuedMessage[];
  commands: SlashCommand[];
  context?: ContextUsage;
}

export type SessionEvent =
  | { type: 'meta'; meta: SessionMeta }
  | { type: 'removed'; id: string }
  | { type: 'item'; id: string; item: Item }
  | { type: 'delta'; id: string; itemId: string; field: 'text' | 'output'; text: string }
  | { type: 'state'; id: string; patch: Partial<Omit<SessionDetail, 'meta' | 'items'>> };

export interface NewSession {
  project: string;
  engine: EngineId;
  model?: string;
  effort?: string;
  mode: PermissionMode;
  worktree?: boolean;
  text: string;
  attachments: Attachment[];
  sideOf?: string;
}

export interface Settings {
  theme: 'system' | 'light' | 'dark';
  /** Executable overrides. Empty means: find it. */
  paths: Partial<Record<EngineId, string>>;
  allowBypass: boolean;
  notifications: boolean;
  branchPrefix: string;
  instructions: string;
  projects: string[];
  last: { project?: string; engine: EngineId; model?: string; effort?: string; mode: PermissionMode; worktree: boolean };
}

export interface GitFile {
  path: string;
  from?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'conflicted';
  staged: boolean;
  additions: number;
  deletions: number;
  binary?: boolean;
}

export interface GitStatus {
  isRepo: boolean;
  branch?: string;
  upstream?: string;
  ahead: number;
  behind: number;
  files: GitFile[];
  hasRemote: boolean;
}

export interface PullRequest {
  number: number;
  title: string;
  url: string;
  state: string;
  draft: boolean;
  checks: { name: string; state: 'pass' | 'fail' | 'pending' | 'skipped'; url?: string }[];
}

export interface DirEntry {
  name: string;
  path: string;
  dir: boolean;
}

export interface NativeSession {
  engine: EngineId;
  id: string;
  title: string;
  cwd: string;
  updatedAt: number;
}

export interface UsageWindow {
  engine: EngineId;
  label: string;
  usedPercent: number;
  resetsAt?: number;
}

/** Every call the renderer can make. The preload exposes exactly these. */
export interface Api {
  getSettings(): Promise<Settings>;
  saveSettings(patch: Partial<Settings>): Promise<Settings>;
  engines(refresh?: boolean): Promise<EngineStatus[]>;
  usage(): Promise<UsageWindow[]>;

  listSessions(): Promise<SessionMeta[]>;
  openSession(id: string): Promise<SessionDetail>;
  createSession(input: NewSession): Promise<SessionMeta>;
  send(id: string, text: string, attachments: Attachment[]): Promise<void>;
  steer(id: string, queuedId: string): Promise<void>;
  unqueue(id: string, queuedId: string): Promise<void>;
  interrupt(id: string): Promise<void>;
  answer(id: string, promptId: string, answer: PromptAnswer): Promise<void>;
  configure(id: string, patch: { engine?: EngineId; model?: string; effort?: string; mode?: PermissionMode }): Promise<void>;
  updateSession(id: string, patch: { title?: string; archived?: boolean; pinned?: boolean; unread?: boolean }): Promise<void>;
  deleteSession(id: string): Promise<void>;
  removeWorktree(id: string, force: boolean): Promise<{ removed: boolean; dirty: boolean }>;
  restoreCheckpoint(id: string, itemId: string): Promise<{ files: string[] }>;
  nativeSessions(project: string): Promise<NativeSession[]>;
  importSession(native: NativeSession): Promise<SessionMeta>;

  pickFolder(): Promise<string | null>;
  pickFiles(): Promise<Attachment[]>;
  saveAttachment(name: string, mime: string, data: ArrayBuffer): Promise<Attachment>;
  readImage(path: string): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  reveal(path: string): Promise<void>;

  gitStatus(cwd: string): Promise<GitStatus>;
  gitDiff(cwd: string, file: GitFile): Promise<string>;
  gitStage(cwd: string, paths: string[], stage: boolean): Promise<void>;
  gitDiscard(cwd: string, file: GitFile): Promise<void>;
  gitCommit(cwd: string, message: string, all: boolean): Promise<void>;
  gitPush(cwd: string): Promise<string>;
  gitInit(cwd: string): Promise<void>;
  pullRequest(cwd: string): Promise<{ available: boolean; pr: PullRequest | null; error?: string }>;
  createPullRequest(cwd: string, title: string, body: string, draft: boolean): Promise<string>;

  listDir(cwd: string, path: string): Promise<DirEntry[]>;
  findFiles(cwd: string, query: string): Promise<string[]>;
  readFile(cwd: string, path: string): Promise<{ text: string; binary: boolean; tooLarge: boolean; mtime: number }>;
  writeFile(cwd: string, path: string, text: string, mtime: number): Promise<{ mtime: number }>;

  termOpen(cwd: string, cols: number, rows: number, command?: string): Promise<string>;
  termWrite(id: string, data: string): Promise<void>;
  termResize(id: string, cols: number, rows: number): Promise<void>;
  termClose(id: string): Promise<void>;
}

export const API_METHODS: (keyof Api)[] = [
  'getSettings', 'saveSettings', 'engines', 'usage',
  'listSessions', 'openSession', 'createSession', 'send', 'steer', 'unqueue', 'interrupt', 'answer',
  'configure', 'updateSession', 'deleteSession', 'removeWorktree', 'restoreCheckpoint', 'nativeSessions', 'importSession',
  'pickFolder', 'pickFiles', 'saveAttachment', 'readImage', 'openExternal', 'reveal',
  'gitStatus', 'gitDiff', 'gitStage', 'gitDiscard', 'gitCommit', 'gitPush', 'gitInit', 'pullRequest', 'createPullRequest',
  'listDir', 'findFiles', 'readFile', 'writeFile',
  'termOpen', 'termWrite', 'termResize', 'termClose',
];

export interface Events {
  session: SessionEvent;
  term: { id: string; data?: string; exit?: number };
  menu: { command: string };
  focusSession: { id: string };
}

export interface Bridge extends Api {
  platform: string;
  on<K extends keyof Events>(channel: K, listener: (event: Events[K]) => void): () => void;
}
