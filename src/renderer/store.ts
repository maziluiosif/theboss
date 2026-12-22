import { create } from 'zustand';
import {
  ENGINE_NAMES, type Attachment, type EngineId, type EngineStatus, type ModelOption, type PermissionMode,
  type SessionDetail, type SessionEvent, type SessionMeta, type Settings,
} from '@shared/types';
import { applyEvent } from './events';

export type Panel = 'changes' | 'terminal' | 'files' | 'browser' | 'tasks';
export type ViewMode = 'normal' | 'thinking' | 'verbose';
export type Modal =
  | { kind: 'settings'; tab?: string }
  | { kind: 'palette' }
  | { kind: 'import' }
  | { kind: 'shortcuts' }
  | { kind: 'confirm'; title: string; body: string; action: string; danger?: boolean; run(): void | Promise<void> };

export interface Config {
  engine: EngineId;
  model?: string;
  effort?: string;
  mode: PermissionMode;
}

export interface Draft {
  text: string;
  attachments: Attachment[];
}

export interface Comment {
  id: string;
  path: string;
  line: number;
  code: string;
  text: string;
}

export const EMPTY_DRAFT: Draft = { text: '', attachments: [] };

interface State {
  settings: Settings;
  engines: EngineStatus[];
  enginesLoading: boolean;
  sessions: Record<string, SessionMeta>;
  details: Record<string, SessionDetail>;
  /** Session on screen. Null shows the new-session page. */
  current: string | null;
  /** Side chat of each session, while it is open. */
  sideChats: Record<string, string | null>;
  sideChatOpen: boolean;
  panel: Panel | null;
  panelWidth: number;
  sidebar: boolean;
  viewMode: ViewMode;
  modal: Modal | null;
  toasts: { id: number; text: string; error: boolean }[];
  drafts: Record<string, Draft>;
  comments: Record<string, Comment[]>;
  /** File to show in the files panel. */
  openFile: string | null;
}

function remembered<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T | null) ?? fallback;
  } catch {
    return fallback;
  }
}

export const useStore = create<State>(() => ({
  settings: undefined as unknown as Settings,
  engines: [],
  enginesLoading: true,
  sessions: {},
  details: {},
  current: null,
  sideChats: {},
  sideChatOpen: false,
  panel: null,
  panelWidth: remembered('panelWidth', 520),
  sidebar: remembered('sidebar', true),
  viewMode: remembered<ViewMode>('viewMode', 'normal'),
  modal: null,
  toasts: [],
  drafts: {},
  comments: {},
  openFile: null,
}));

const { setState: set, getState: get } = useStore;

useStore.subscribe((state, before) => {
  for (const key of ['panelWidth', 'sidebar', 'viewMode'] as const) {
    if (state[key] !== before[key]) localStorage.setItem(key, JSON.stringify(state[key]));
  }
});

export async function start(): Promise<void> {
  window.boss.on('session', onSession);
  window.boss.on('focusSession', ({ id }) => void open(id));
  const [settings, sessions] = await Promise.all([window.boss.getSettings(), window.boss.listSessions()]);
  set({ settings, sessions: Object.fromEntries(sessions.map((meta) => [meta.id, meta])) });
  void loadEngines(false);
}

export async function loadEngines(refresh: boolean): Promise<void> {
  set({ enginesLoading: true });
  try {
    set({ engines: await window.boss.engines(refresh) });
  } catch (error) {
    fail(error);
  } finally {
    set({ enginesLoading: false });
  }
}

function onSession(event: SessionEvent): void {
  const state = get();
  if (event.type === 'removed') {
    const { [event.id]: _meta, ...sessions } = state.sessions;
    const { [event.id]: _detail, ...details } = state.details;
    set({ sessions, details, current: state.current === event.id ? null : state.current });
    return;
  }
  const id = event.type === 'meta' ? event.meta.id : event.id;
  if (event.type === 'meta') {
    const before = state.sessions[id];
    if (!event.meta.sideOf) set({ sessions: { ...state.sessions, [id]: event.meta } });
    const ended = before && before.status === 'running' && event.meta.status !== 'running';
    if (ended && state.current !== id && !event.meta.unread) void window.boss.updateSession(id, { unread: true });
  }
  const detail = get().details[id];
  if (detail) set({ details: { ...get().details, [id]: applyEvent(detail, event) } });
}

export async function load(id: string): Promise<void> {
  const detail = await window.boss.openSession(id);
  set({ details: { ...get().details, [id]: detail } });
}

export async function open(id: string): Promise<void> {
  set({ current: id, modal: null, openFile: null, sideChatOpen: false });
  try {
    if (!get().details[id]) await load(id);
    if (get().sessions[id]?.unread) await window.boss.updateSession(id, { unread: false });
  } catch (error) {
    fail(error);
  }
}

export function newSession(): void {
  set({ current: null, modal: null, panel: null });
}

export function toast(text: string, error = false): void {
  const id = Date.now() + Math.random();
  set({ toasts: [...get().toasts, { id, text, error }] });
  setTimeout(() => set({ toasts: get().toasts.filter((entry) => entry.id !== id) }), error ? 8000 : 3500);
}

export function fail(error: unknown): void {
  toast(error instanceof Error ? error.message : String(error), true);
}

/** Runs a call and shows its error, if any. */
export async function attempt<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (error) {
    fail(error);
    return undefined;
  }
}

export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  // Applies at once, because the next change or message can come before the file is written.
  set({ settings: { ...get().settings, ...patch } });
  await attempt(() => window.boss.saveSettings(patch));
}

export function togglePanel(panel: Panel): void {
  set({ panel: get().panel === panel ? null : panel });
}

export function setDraft(key: string, patch: Partial<Draft>): void {
  const { drafts } = get();
  set({ drafts: { ...drafts, [key]: { ...EMPTY_DRAFT, ...drafts[key], ...patch } } });
}

export function setComments(session: string, comments: Comment[]): void {
  set({ comments: { ...get().comments, [session]: comments } });
}

export function cycleViewMode(): void {
  const order: ViewMode[] = ['normal', 'thinking', 'verbose'];
  set({ viewMode: order[(order.indexOf(get().viewMode) + 1) % order.length] });
}

/** Folder that the panels work in: the session's, or the one picked for a new session. */
export function useCwd(): string | undefined {
  return useStore((state) => (state.current ? state.sessions[state.current]?.cwd : state.settings.last.project));
}

export function sortedSessions(sessions: Record<string, SessionMeta>): SessionMeta[] {
  return Object.values(sessions).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt);
}

export function findModel(engines: EngineStatus[], config: Config): ModelOption | undefined {
  const models = engines.find((engine) => engine.id === config.engine)?.models ?? [];
  return models.find((model) => (config.model ? model.id === config.model : model.isDefault)) ?? (config.model ? undefined : models[0]);
}

export function modelLabel(engines: EngineStatus[], config: Config): string {
  return findModel(engines, config)?.name ?? config.model ?? ENGINE_NAMES[config.engine];
}

export async function startSideChat(sessionId: string, text: string): Promise<void> {
  const { meta } = get().details[sessionId];
  const side = await attempt(() => window.boss.createSession({
    project: meta.project, engine: meta.engine, model: meta.model, effort: meta.effort, mode: 'plan', text, attachments: [], sideOf: sessionId,
  }));
  if (!side) return;
  await load(side.id);
  set({ sideChats: { ...get().sideChats, [sessionId]: side.id } });
}

export async function endSideChat(sessionId: string): Promise<void> {
  const side = get().sideChats[sessionId];
  set({ sideChatOpen: false, sideChats: { ...get().sideChats, [sessionId]: null } });
  if (side) await attempt(() => window.boss.deleteSession(side));
}

export const setStore = set;
export const getStore = get;
