import type {
  Attachment, BackgroundTask, ContextUsage, EngineId, EngineStatus, Item, NativeSession, PermissionMode, Prompt,
  PromptAnswer, SlashCommand, Todo, ToolItem, UsageWindow,
} from '@shared/types';

/** What a conversation reports while it runs. The session manager implements it. */
export interface Sink {
  item(item: Item): void;
  /** Changes fields of a tool call that was reported before. */
  patchTool(id: string, patch: Partial<Omit<ToolItem, 'type' | 'id'>>): void;
  delta(itemId: string, field: 'text' | 'output', text: string): void;
  prompt(prompt: Prompt): Promise<PromptAnswer | null>;
  /** The engine no longer waits for this answer. */
  dismiss(promptId: string): void;
  todos(todos: Todo[]): void;
  task(task: BackgroundTask): void;
  commands(commands: SlashCommand[]): void;
  context(context: ContextUsage): void;
  mode(mode: PermissionMode): void;
  native(id: string): void;
  /** Total cost of the conversation so far. */
  cost(usd: number): void;
  /** Exactly one of these ends every turn. */
  turnEnd(result: { durationMs?: number; stopped?: boolean; error?: string }): void;
  /** Sends a message as if the user had typed it. */
  followUp(text: string): void;
  /** The conversation can't be used any more and has to be opened again. */
  lost(reason: string): void;
}

export interface ConversationOptions {
  cwd: string;
  native?: string;
  model?: string;
  effort?: string;
  mode: PermissionMode;
  allowBypass: boolean;
  instructions: string;
  /** A side chat must not leave a conversation behind or change files. */
  side: boolean;
}

export interface Conversation {
  send(text: string, attachments: Attachment[]): Promise<void>;
  /** Adds a message to the running turn. False when the engine can't. */
  steer(text: string, attachments: Attachment[]): Promise<boolean>;
  interrupt(): Promise<void>;
  /** Applies new settings. False when the conversation must be reopened to get them. */
  configure(options: ConversationOptions): Promise<boolean>;
  close(): void;
}

export interface Engine {
  id: EngineId;
  status(refresh: boolean): Promise<EngineStatus>;
  open(options: ConversationOptions, sink: Sink): Conversation;
  usage(): Promise<UsageWindow[]>;
  nativeSessions(cwd: string): Promise<NativeSession[]>;
  history(session: NativeSession): Promise<Item[]>;
  dispose(): void;
}
