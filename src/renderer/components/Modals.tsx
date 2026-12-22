import { useEffect, useMemo, useRef, useState } from 'react';
import { MessageSquare, Plus, Settings as Gear } from 'lucide-react';
import type { NativeSession } from '@shared/types';
import { ago, basename, keys } from '../lib/util';
import { attempt, newSession, open, setStore, sortedSessions, togglePanel, useStore, type Modal } from '../store';
import { addProject } from './NewSession';
import { PANELS } from './SessionView';
import { Settings } from './Settings';
import { Dialog, EngineMark } from './ui';

const close = () => setStore({ modal: null });

export function Modals() {
  const modal = useStore((state) => state.modal);
  if (!modal) return null;
  if (modal.kind === 'settings') return <Settings tab={modal.tab} />;
  if (modal.kind === 'palette') return <Palette />;
  if (modal.kind === 'import') return <Import />;
  if (modal.kind === 'shortcuts') return <Shortcuts />;
  return <Confirm modal={modal} />;
}

function Confirm({ modal }: { modal: Extract<Modal, { kind: 'confirm' }> }) {
  return (
    <Dialog title={modal.title} onClose={close}>
      <p>{modal.body}</p>
      <footer>
        <button onClick={close}>Cancel</button>
        <button autoFocus className={modal.danger ? 'danger' : 'primary'} onClick={() => {
          close();
          void modal.run();
        }}>{modal.action}</button>
      </footer>
    </Dialog>
  );
}

function Palette() {
  const sessions = useStore((state) => state.sessions);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const entries = useMemo(() => {
    const actions = [
      { key: 'new', label: 'New session', icon: <Plus size={15} />, hint: keys('mod+n'), run: newSession },
      ...PANELS.map((panel) => ({ key: panel.id, label: `Show ${panel.name.toLowerCase()}`, icon: <panel.icon size={15} />, hint: keys(panel.keys), run: () => togglePanel(panel.id) })),
      { key: 'folder', label: 'Open a folder', icon: <Plus size={15} />, hint: '', run: () => void addProject() },
      { key: 'settings', label: 'Settings', icon: <Gear size={15} />, hint: keys('mod+,'), run: () => setStore({ modal: { kind: 'settings' } }) },
      { key: 'shortcuts', label: 'Keyboard shortcuts', icon: <MessageSquare size={15} />, hint: keys('mod+/'), run: () => setStore({ modal: { kind: 'shortcuts' } }) },
    ];
    const found = sortedSessions(sessions).map((meta) => ({
      key: meta.id, label: meta.title, icon: <EngineMark engine={meta.engine} />, hint: basename(meta.project), run: () => void open(meta.id),
    }));
    const wanted = query.toLowerCase().trim();
    const all = wanted ? [...found, ...actions] : [...found.slice(0, 8), ...actions];
    return all.filter((entry) => `${entry.label} ${entry.hint}`.toLowerCase().includes(wanted)).slice(0, 40);
  }, [sessions, query]);
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  return (
    <div className="overlay top" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <div className="palette" role="dialog" aria-label="Search">
        <input
          autoFocus value={query} placeholder="Search sessions and actions" aria-label="Search sessions and actions"
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') close();
            else if (event.key === 'ArrowDown') setActive(Math.min(active + 1, entries.length - 1));
            else if (event.key === 'ArrowUp') setActive(Math.max(active - 1, 0));
            else if (event.key === 'Enter' && entries[active]) {
              close();
              entries[active].run();
            } else return;
            event.preventDefault();
            event.stopPropagation();
          }}
        />
        <div className="palette-list" ref={list}>
          {entries.map((entry, at) => (
            <button key={entry.key} className={`menu-item ${at === active ? 'active' : ''}`} onMouseMove={() => setActive(at)} onClick={() => {
              close();
              entry.run();
            }}>
              <span className="menu-icon">{entry.icon}</span><span className="menu-text"><span>{entry.label}</span></span><small>{entry.hint}</small>
            </button>
          ))}
          {!entries.length && <p className="empty">Nothing found</p>}
        </div>
      </div>
    </div>
  );
}

function Import() {
  const project = useStore((state) => state.settings.last.project);
  const [list, setList] = useState<NativeSession[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setList(null);
    if (project) void attempt(() => window.boss.nativeSessions(project)).then((found) => setList(found ?? []));
  }, [project]);
  return (
    <Dialog title="Continue from a CLI" onClose={close}>
      <p>{project ? <>Conversations that Claude Code, Codex and Antigravity have in <b>{basename(project)}</b>.</> : 'Choose a folder to see its conversations.'}{' '}
        <button className="link" onClick={() => void addProject()}>{project ? 'Other folder' : 'Choose a folder'}</button></p>
      <div className="import-list">
        {project && !list && <p className="empty">Looking…</p>}
        {list?.map((entry) => (
          <button key={`${entry.engine}:${entry.id}`} className="menu-item" disabled={busy} onClick={() => {
            setBusy(true);
            void attempt(() => window.boss.importSession(entry)).then((meta) => {
              setBusy(false);
              if (meta) void open(meta.id);
            });
          }}>
            <span className="menu-icon"><EngineMark engine={entry.engine} /></span><span className="menu-text"><span>{entry.title}</span></span><small>{ago(entry.updatedAt)}</small>
          </button>
        ))}
        {list?.length === 0 && <p className="empty">No conversations in this folder yet</p>}
      </div>
    </Dialog>
  );
}

const SHORTCUTS: [string, string][] = [
  ['mod+n', 'New session'], ['mod+o', 'Open a folder'], ['mod+k', 'Search sessions and actions'], ['mod+b', 'Show or hide the sidebar'],
  ['ctrl+tab', 'Next session'], ['ctrl+shift+tab', 'Previous session'], ['esc', 'Stop the agent'],
  ...PANELS.map((panel): [string, string] => [panel.keys, panel.name]), ['mod+\\', 'Close the panel'], ['mod+;', 'Side chat'],
  ['ctrl+o', 'Change how much detail is shown'], ['mod+shift+m', 'Permission mode'], ['mod+shift+i', 'Model'], ['mod+shift+e', 'Effort'],
  ['mod+,', 'Settings'], ['mod+/', 'This list'],
];

function Shortcuts() {
  return (
    <Dialog title="Keyboard shortcuts" onClose={close}>
      <dl className="shortcuts">{SHORTCUTS.map(([shortcut, name]) => <div key={shortcut}><dt>{name}</dt><dd><kbd>{keys(shortcut)}</kbd></dd></div>)}</dl>
    </Dialog>
  );
}
