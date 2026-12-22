import { useMemo, useState } from 'react';
import { Archive, ArchiveRestore, Download, Ellipsis, FolderOpen, ListFilter, PanelLeft, Pencil, Pin, PinOff, Plus, Search, Settings as Gear, Trash2 } from 'lucide-react';
import { ENGINE_IDS, ENGINE_NAMES, type EngineId, type SessionMeta } from '@shared/types';
import { ago, basename, keys } from '../lib/util';
import { attempt, newSession, open, setStore, sortedSessions, useStore } from '../store';
import { EngineMark, MenuButton, type MenuItem } from './ui';

export function archive(meta: SessionMeta): void {
  const done = () => attempt(() => window.boss.updateSession(meta.id, { archived: true })).then(() => {
    if (useStore.getState().current === meta.id) newSession();
  });
  if (!meta.worktree) {
    void done();
    return;
  }
  void attempt(async () => {
    const { removed } = await window.boss.removeWorktree(meta.id, false);
    if (removed) {
      await done();
      return;
    }
    setStore({
      modal: {
        kind: 'confirm', title: 'This worktree has uncommitted changes', action: 'Delete changes and archive', danger: true,
        body: `The changes in ${meta.worktree!.branch} are not committed and will be lost. Commits on the branch are kept.`,
        run: async () => {
          await attempt(() => window.boss.removeWorktree(meta.id, true));
          await done();
        },
      },
    });
  });
}

function SessionRow({ meta, active }: { meta: SessionMeta; active: boolean }) {
  const [renaming, setRenaming] = useState(false);
  const update = (patch: Parameters<typeof window.boss.updateSession>[1]) => void attempt(() => window.boss.updateSession(meta.id, patch));
  const items: MenuItem[] = [
    { key: 'rename', label: 'Rename', icon: <Pencil size={14} />, run: () => setRenaming(true) },
    { key: 'pin', label: meta.pinned ? 'Unpin' : 'Pin', icon: meta.pinned ? <PinOff size={14} /> : <Pin size={14} />, run: () => update({ pinned: !meta.pinned }) },
    { key: 'reveal', label: 'Show folder', icon: <FolderOpen size={14} />, run: () => void window.boss.reveal(meta.cwd) },
    meta.archived
      ? { key: 'unarchive', label: 'Unarchive', icon: <ArchiveRestore size={14} />, run: () => update({ archived: false }) }
      : { key: 'archive', label: 'Archive', icon: <Archive size={14} />, run: () => archive(meta) },
    {
      key: 'delete', label: 'Delete', icon: <Trash2 size={14} />, danger: true,
      run: () => setStore({
        modal: {
          kind: 'confirm', title: 'Delete this session?', action: 'Delete', danger: true,
          body: meta.worktree ? `“${meta.title}” is removed from this app. Its worktree stays at ${meta.worktree.path}.` : `“${meta.title}” is removed from this app. Your files are not touched.`,
          run: async () => {
            await attempt(() => window.boss.deleteSession(meta.id));
          },
        },
      }),
    },
  ];
  if (renaming) {
    return (
      <input
        className="rename" autoFocus defaultValue={meta.title} aria-label="Session name" onFocus={(event) => event.target.select()}
        onBlur={(event) => {
          const title = event.target.value.trim();
          if (title && title !== meta.title) update({ title });
          setRenaming(false);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') {
            event.currentTarget.value = meta.title;
            event.currentTarget.blur();
          }
        }}
      />
    );
  }
  return (
    <div className={`session ${active ? 'active' : ''} ${meta.unread ? 'unread' : ''}`}>
      <button className="session-open" title={meta.title} onClick={() => void open(meta.id)}>
        <StatusDot meta={meta} />
        <span className="session-title">{meta.title}</span>
        <span className="session-time">{meta.status === 'waiting' ? 'Needs you' : ago(meta.updatedAt)}</span>
      </button>
      <MenuButton className="icon session-more" title="Session options" align="right" items={items}><Ellipsis size={15} /></MenuButton>
    </div>
  );
}

function StatusDot({ meta }: { meta: SessionMeta }) {
  return <span className={`status ${meta.status}`} title={ENGINE_NAMES[meta.engine]}><EngineMark engine={meta.engine} size={14} /></span>;
}

export function Sidebar() {
  const sessions = useStore((state) => state.sessions);
  const current = useStore((state) => state.current);
  const [filter, setFilter] = useState<EngineId | null>(null);
  const [archived, setArchived] = useState(false);

  const groups = useMemo(() => {
    const shown = sortedSessions(sessions).filter((meta) => !!meta.archived === archived && (!filter || meta.engine === filter));
    const result = new Map<string, SessionMeta[]>();
    for (const meta of shown) {
      const key = meta.pinned ? '\0pinned' : meta.project;
      result.set(key, [...(result.get(key) ?? []), meta]);
    }
    return [...result];
  }, [sessions, filter, archived]);

  return (
    <nav className="sidebar" aria-label="Sessions">
      <div className="sidebar-top">
        <button className="icon" title={`Hide sidebar (${keys('mod+b')})`} aria-label="Hide sidebar" onClick={() => setStore({ sidebar: false })}><PanelLeft size={16} /></button>
        <span className="spacer" />
        <button className="icon" title={`Search (${keys('mod+k')})`} aria-label="Search" onClick={() => setStore({ modal: { kind: 'palette' } })}><Search size={16} /></button>
      </div>
      <button className={`nav-item ${current === null ? 'active' : ''}`} onClick={newSession}><Plus size={16} /> New session <kbd>{keys('mod+n')}</kbd></button>
      <button className="nav-item" onClick={() => setStore({ modal: { kind: 'import' } })}><Download size={16} /> Continue from a CLI</button>
      <div className="sidebar-heading">
        <span>{archived ? 'Archived' : 'Sessions'}</span>
        <MenuButton
          className={`icon ${filter || archived ? 'on' : ''}`} title="Filter sessions" align="right"
          items={[
            { key: 'all', label: 'All engines', selected: !filter, run: () => setFilter(null) },
            ...ENGINE_IDS.map((id) => ({ key: id, label: ENGINE_NAMES[id], icon: <EngineMark engine={id} />, selected: filter === id, run: () => setFilter(id) })),
            { key: 'archived', section: 'Show', label: 'Archived sessions', selected: archived, run: () => setArchived(!archived) },
          ]}
        ><ListFilter size={14} /></MenuButton>
      </div>
      <div className="session-list">
        {groups.map(([key, list]) => (
          <section key={key}>
            <h4 title={key === '\0pinned' ? undefined : key}>{key === '\0pinned' ? 'Pinned' : basename(key)}</h4>
            {list.map((meta) => <SessionRow key={meta.id} meta={meta} active={meta.id === current} />)}
          </section>
        ))}
        {!groups.length && <p className="empty">{archived ? 'Nothing archived' : filter ? `No ${ENGINE_NAMES[filter]} sessions` : 'Your sessions show up here'}</p>}
      </div>
      <button className="nav-item" onClick={() => setStore({ modal: { kind: 'settings' } })}><Gear size={16} /> Settings <kbd>{keys('mod+,')}</kbd></button>
    </nav>
  );
}
