import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowDown, Ban, Bot, ChevronRight, CircleAlert, Copy, FileText, Globe, Info, ListChecks, LoaderCircle, Paperclip,
  Pencil, Plug, RotateCcw, Search, SquareTerminal, Wrench,
} from 'lucide-react';
import type { Item, SessionDetail, ToolItem, ToolKind } from '@shared/types';
import { countChanges } from '../lib/patch';
import { duration, plural, shortPath } from '../lib/util';
import { attempt, setStore, toast, useStore, type ViewMode } from '../store';
import { Diff } from './Diff';
import { Markdown } from './Markdown';

const ICONS: Record<ToolKind, typeof FileText> = {
  read: FileText, edit: Pencil, command: SquareTerminal, search: Search, fetch: Globe, agent: Bot, mcp: Plug, other: Wrench,
};

type Group = { id: string; tools: ToolItem[] };
type Entry = Item | Group;

/** Puts tool calls that follow each other into one group, and leaves out what this view hides. */
export function arrange(items: Item[], mode: ViewMode): Entry[] {
  const entries: Entry[] = [];
  for (const item of items) {
    if (item.type === 'thinking' && (mode === 'normal' || (!item.text && !item.streaming))) continue;
    if (item.type === 'assistant' && !item.text.trim()) continue;
    if (item.type !== 'tool') {
      entries.push(item);
      continue;
    }
    if (item.parent && mode !== 'verbose') continue;
    const last = entries.at(-1);
    if (mode !== 'verbose' && last && 'tools' in last) last.tools.push(item);
    else entries.push({ id: `group-${item.id}`, tools: [item] });
  }
  return entries;
}

const VERBS: Record<ToolKind, (count: number) => string> = {
  read: (n) => `read ${plural(n, 'file')}`,
  edit: (n) => `edited ${plural(n, 'file')}`,
  command: (n) => `ran ${plural(n, 'command')}`,
  search: (n) => `searched ${n === 1 ? 'once' : `${n} times`}`,
  fetch: (n) => `looked up ${plural(n, 'page')}`,
  agent: (n) => `used ${plural(n, 'subagent')}`,
  mcp: (n) => `used ${plural(n, 'connector tool')}`,
  other: (n) => `used ${plural(n, 'tool')}`,
};

export function summary(tools: ToolItem[]): string {
  const counts = new Map<ToolKind, Set<string>>();
  for (const tool of tools) {
    // The same file edited twice is one file.
    const key = tool.kind === 'edit' || tool.kind === 'read' ? tool.title : tool.id;
    counts.set(tool.kind, (counts.get(tool.kind) ?? new Set()).add(key));
  }
  const text = [...counts].map(([kind, names]) => VERBS[kind](names.size)).join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function changesOf(tools: ToolItem[]) {
  let added = 0;
  let deleted = 0;
  for (const tool of tools) {
    if (tool.status === 'failed' || tool.status === 'denied') continue;
    for (const diff of tool.diffs ?? []) {
      const count = countChanges(diff.patch);
      added += count.added;
      deleted += count.deleted;
    }
  }
  return { added, deleted };
}

export function Counts({ added, deleted }: { added: number; deleted: number }) {
  if (!added && !deleted) return null;
  return <span className="counts">{added > 0 && <b>+{added}</b>} {deleted > 0 && <i>−{deleted}</i>}</span>;
}

const ToolRow = memo(function ToolRow({ tool, cwd, expanded }: { tool: ToolItem; cwd: string; expanded?: boolean }) {
  const [open, setOpen] = useState(false);
  const show = expanded || open;
  const Icon = ICONS[tool.kind];
  const changes = useMemo(() => changesOf([tool]), [tool.diffs, tool.status]);
  const title = tool.kind === 'command' ? tool.title : tool.title.split(', ').map((part) => shortPath(part, cwd)).join(', ');
  return (
    <div className={`tool ${tool.status} ${tool.parent ? 'nested' : ''}`}>
      <button className="tool-row" aria-expanded={show} onClick={() => setOpen(!open)}>
        <Icon size={14} />
        <span className="tool-name">{tool.name}</span>
        <span className={`tool-title ${tool.kind === 'command' ? 'mono' : ''}`}>{title}</span>
        <Counts {...changes} />
        <ToolState status={tool.status} />
        <ChevronRight size={14} className={`chevron ${show ? 'open' : ''}`} />
      </button>
      {show && (
        <div className="tool-body">
          {tool.diffs?.map((diff) => <Diff key={diff.path} path={diff.path} patch={diff.patch} />)}
          {!tool.diffs && tool.kind === 'command' && <pre className="command">$ {tool.title}</pre>}
          {!tool.diffs && tool.kind !== 'command' && tool.input && tool.input !== '{}' && <pre>{tool.input}</pre>}
          {tool.output && (!tool.diffs || tool.status === 'failed') && <pre className="output">{tool.output}</pre>}
        </div>
      )}
    </div>
  );
});

function ToolState({ status }: { status: ToolItem['status'] }) {
  if (status === 'running') return <LoaderCircle size={13} className="spin" aria-label="Running" />;
  if (status === 'failed') return <CircleAlert size={13} className="bad" aria-label="Failed" />;
  if (status === 'denied') return <span className="tag"><Ban size={11} /> Denied</span>;
  return null;
}

const ToolGroup = memo(function ToolGroup({ tools, cwd, mode }: { tools: ToolItem[]; cwd: string; mode: ViewMode }) {
  const [open, setOpen] = useState(false);
  if (mode === 'verbose') return <ToolRow tool={tools[0]} cwd={cwd} expanded />;
  if (tools.length === 1) return <ToolRow tool={tools[0]} cwd={cwd} />;
  const running = tools.findLast((tool) => tool.status === 'running');
  return (
    <div className="tool-group">
      <button className="tool-row summary" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="tool-title">{summary(tools)}{running && <em> · {running.name} {shortPath(running.title, cwd)}</em>}</span>
        <Counts {...changesOf(tools)} />
        {running ? <ToolState status="running" /> : tools.some((tool) => tool.status === 'failed') && <ToolState status="failed" />}
        <ChevronRight size={14} className={`chevron ${open ? 'open' : ''}`} />
      </button>
      {open && <div className="tool-list">{tools.map((tool) => <ToolRow key={tool.id} tool={tool} cwd={cwd} />)}</div>}
    </div>
  );
}, (a, b) => a.cwd === b.cwd && a.mode === b.mode && a.tools.length === b.tools.length && a.tools.every((tool, at) => tool === b.tools[at]));

export function Thumbnail({ path, name }: { path: string; name: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    void window.boss.readImage(path).then(setUrl, () => {});
  }, [path]);
  return url ? <img className="thumbnail" src={url} alt={name} /> : <span className="chip"><Paperclip size={12} />{name}</span>;
}

const UserMessage = memo(function UserMessage({ item, sessionId }: { item: Extract<Item, { type: 'user' }>; sessionId: string }) {
  const restore = () => setStore({
    modal: {
      kind: 'confirm', title: 'Restore files to this point?', action: 'Restore files', danger: true,
      body: 'Files in this folder go back to how they were before this message, including any changes you made yourself since then. ' +
        'Files created since then go to the trash. The conversation stays as it is.',
      run: async () => {
        await attempt(() => window.boss.restoreCheckpoint(sessionId, item.id));
      },
    },
  });
  return (
    <div className="user-message">
      {!!item.attachments?.length && (
        <div className="attachments">{item.attachments.map((file) => <Thumbnail key={file.path} path={file.path} name={file.name} />)}</div>
      )}
      {item.text && <div className="bubble">{item.text}</div>}
      <div className="message-actions">
        {item.steer && <span>Added while working</span>}
        <button className="icon" title="Copy" aria-label="Copy message" onClick={() => {
          void navigator.clipboard.writeText(item.text);
          toast('Copied');
        }}><Copy size={13} /></button>
        {item.checkpoint && <button className="icon" title="Restore files to this point" aria-label="Restore files to this point" onClick={restore}><RotateCcw size={13} /></button>}
      </div>
    </div>
  );
});

const Thinking = memo(function Thinking({ text, streaming }: { text: string; streaming?: boolean }) {
  return (
    <details className="thinking" open={streaming || undefined}>
      <summary>{streaming ? 'Thinking…' : 'Thought process'}</summary>
      <Markdown text={text} />
    </details>
  );
});

function Row({ entry, detail, mode }: { entry: Entry; detail: SessionDetail; mode: ViewMode }) {
  if ('tools' in entry) return <ToolGroup tools={entry.tools} cwd={detail.meta.cwd} mode={mode} />;
  switch (entry.type) {
    case 'user':
      return <UserMessage item={entry} sessionId={detail.meta.id} />;
    case 'assistant':
      return <Markdown text={entry.text} />;
    case 'thinking':
      return <Thinking text={entry.text} streaming={entry.streaming} />;
    case 'plan':
      return <div className="plan"><header><ListChecks size={14} /> Plan</header><Markdown text={entry.text} /></div>;
    case 'notice': {
      const Icon = entry.level === 'error' ? CircleAlert : entry.level === 'warning' ? AlertTriangle : Info;
      return <div className={`notice ${entry.level}`} role={entry.level === 'error' ? 'alert' : undefined}><Icon size={14} /><span>{entry.text}</span></div>;
    }
    case 'turn':
      return <div className="turn-end">{entry.stopped ? 'Stopped' : `Worked for ${duration(entry.durationMs)}`}</div>;
    default:
      return null;
  }
}

function Working({ since }: { since: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((count) => count + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return <div className="working"><span className="pulse" />Working… {duration(Date.now() - since)}</div>;
}

export function Transcript({ detail, compact }: { detail: SessionDetail; compact?: boolean }) {
  const mode = useStore((state) => state.viewMode);
  const entries = useMemo(() => arrange(detail.items, compact ? 'normal' : mode), [detail.items, mode, compact]);
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [away, setAway] = useState(false);

  useLayoutEffect(() => {
    pinned.current = true;
  }, [detail.meta.id]);

  useEffect(() => {
    const box = ref.current!;
    const follow = () => {
      if (pinned.current) box.scrollTop = box.scrollHeight;
    };
    follow();
    // Also follows growth that comes later, such as images and highlighted code.
    const observer = new ResizeObserver(follow);
    observer.observe(box);
    observer.observe(box.firstElementChild!);
    return () => observer.disconnect();
  }, [detail.meta.id]);

  const lastUser = detail.items.findLast((item) => item.type === 'user');
  return (
    <div className="transcript-wrap">
      <div
        ref={ref} className="transcript"
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
          pinned.current = scrollHeight - scrollTop - clientHeight < 60;
          setAway(!pinned.current);
        }}
      >
        <div className="column">
          {entries.map((entry) => <div key={entry.id} className="row"><Row entry={entry} detail={detail} mode={compact ? 'normal' : mode} /></div>)}
          {detail.meta.status === 'running' && <Working since={lastUser?.type === 'user' ? lastUser.at : detail.meta.updatedAt} />}
        </div>
      </div>
      {away && (
        <button className="jump" title="Go to the latest message" aria-label="Go to the latest message" onClick={() => {
          pinned.current = true;
          ref.current!.scrollTo({ top: ref.current!.scrollHeight, behavior: 'smooth' });
        }}><ArrowDown size={16} /></button>
      )}
    </div>
  );
}
