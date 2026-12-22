import { useEffect, useState } from 'react';
import { Eye, FolderOpen, GitBranch, GitCompare, Globe, ListTodo, MessageCircleQuestion, SquareTerminal, X } from 'lucide-react';
import { ENGINE_NAMES, type QueuedMessage } from '@shared/types';
import { basename, keys } from '../lib/util';
import { attempt, endSideChat, setStore, startSideChat, togglePanel, useStore, type Config, type Panel, type ViewMode } from '../store';
import { Composer, type ComposerMenu } from './Composer';
import { PromptCard } from './PromptCard';
import { Transcript } from './Transcript';
import { MenuButton } from './ui';

export const PANELS: { id: Panel; name: string; icon: typeof Globe; keys: string }[] = [
  { id: 'changes', name: 'Changes', icon: GitCompare, keys: 'mod+shift+d' },
  { id: 'terminal', name: 'Terminal', icon: SquareTerminal, keys: 'ctrl+`' },
  { id: 'files', name: 'Files', icon: FolderOpen, keys: 'mod+shift+f' },
  { id: 'browser', name: 'Browser', icon: Globe, keys: 'mod+shift+b' },
  { id: 'tasks', name: 'Tasks', icon: ListTodo, keys: 'mod+shift+t' },
];

const VIEWS: { id: ViewMode; name: string; hint: string }[] = [
  { id: 'normal', name: 'Normal', hint: 'Tool calls folded into summaries' },
  { id: 'thinking', name: 'Thinking', hint: 'Also shows the thought process' },
  { id: 'verbose', name: 'Verbose', hint: 'Every tool call with its output' },
];

export function SessionView({ id, menu, onMenu }: { id: string; menu: ComposerMenu; onMenu(menu: ComposerMenu): void }) {
  const detail = useStore((state) => state.details[id]);
  const panel = useStore((state) => state.panel);
  const viewMode = useStore((state) => state.viewMode);
  const sideOpen = useStore((state) => state.sideChatOpen);
  if (!detail) return <main className="session-view" />;
  const { meta } = detail;
  const working = meta.status === 'running' || meta.status === 'waiting';
  const running = detail.tasks.filter((task) => task.status === 'running').length + detail.todos.filter((todo) => todo.status !== 'completed').length;

  const configure = (patch: Partial<Config>) => void attempt(() => window.boss.configure(id, patch));

  return (
    <main className="session-view">
      <header className="titlebar">
        <h1 title={meta.cwd}>{meta.title}</h1>
        <span className="crumb">{basename(meta.project)}</span>
        {meta.worktree && <span className="crumb branch"><GitBranch size={12} /> {meta.worktree.branch}</span>}
        <span className="spacer" />
        <MenuButton
          className="icon" title={`View (${keys('ctrl+o')})`} align="right"
          items={VIEWS.map((view) => ({ key: view.id, label: view.name, hint: view.hint, selected: view.id === viewMode, run: () => setStore({ viewMode: view.id }) }))}
        ><Eye size={16} /></MenuButton>
        <button className={`icon ${sideOpen ? 'on' : ''}`} title={`Side chat (${keys('mod+;')})`} aria-label="Side chat" onClick={() => setStore({ sideChatOpen: !sideOpen })}><MessageCircleQuestion size={16} /></button>
        <i className="divider" />
        {PANELS.map(({ id: name, name: label, icon: Icon, keys: shortcut }) => (
          <button key={name} className={`icon ${panel === name ? 'on' : ''}`} title={`${label} (${keys(shortcut)})`} aria-label={label} aria-pressed={panel === name} onClick={() => togglePanel(name)}>
            <Icon size={16} />{name === 'tasks' && running > 0 && <sup>{running}</sup>}
          </button>
        ))}
      </header>
      <Transcript detail={detail} />
      <div className="dock">
        <div className="column">
          {detail.prompts[0] && (
            <PromptCard
              key={detail.prompts[0].id} prompt={detail.prompts[0]} cwd={meta.cwd}
              onAnswer={(answer) => void attempt(() => window.boss.answer(id, detail.prompts[0].id, answer))}
            />
          )}
          <Queue id={id} queue={detail.queue} />
          <Composer
            draftKey={id} cwd={meta.cwd} commands={detail.commands} context={detail.context} working={working} menu={menu} onMenu={onMenu}
            config={{ engine: meta.engine, model: meta.model, effort: meta.effort, mode: meta.mode }} onConfig={configure}
            placeholder={working ? 'Add to what it is doing' : `Reply to ${ENGINE_NAMES[meta.engine]}`}
            onSend={async (text, attachments) => (await attempt(async () => {
              await window.boss.send(id, text, attachments);
              return true;
            })) ?? false}
            onStop={() => void attempt(() => window.boss.interrupt(id))}
            onSideChat={(text) => {
              setStore({ sideChatOpen: true });
              void endSideChat(id).then(() => {
                setStore({ sideChatOpen: true });
                return startSideChat(id, text);
              });
            }}
          />
        </div>
      </div>
      {sideOpen && <SideChat id={id} />}
    </main>
  );
}

function Queue({ id, queue }: { id: string; queue: QueuedMessage[] }) {
  if (!queue.length) return null;
  return (
    <div className="queue">
      {queue.map((entry) => (
        <div key={entry.id}>
          <span className="tag">Next</span>
          <span className="queue-text">{entry.text}</span>
          <button className="link" title="Stops the current turn and sends this" onClick={() => void attempt(() => window.boss.steer(id, entry.id))}>Send now</button>
          <button className="icon" title="Remove" aria-label="Remove queued message" onClick={() => void attempt(() => window.boss.unqueue(id, entry.id))}><X size={13} /></button>
        </div>
      ))}
    </div>
  );
}

/** A question about the session that leaves no trace in it. */
function SideChat({ id }: { id: string }) {
  const sideId = useStore((state) => state.sideChats[id]);
  const detail = useStore((state) => (sideId ? state.details[sideId] : undefined));
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(''), [id]);
  const working = detail?.meta.status === 'running';
  const send = async () => {
    const message = text.trim();
    if (!message || busy) return;
    setText('');
    setBusy(true);
    if (sideId) await attempt(() => window.boss.send(sideId, message, []));
    else await startSideChat(id, message);
    setBusy(false);
  };
  return (
    <aside className="side-chat" aria-label="Side chat">
      <header>
        <span>Side chat</span>
        <span className="spacer" />
        <button className="icon" title="End side chat" aria-label="End side chat" onClick={() => void endSideChat(id)}><X size={14} /></button>
      </header>
      {detail ? <Transcript detail={detail} compact /> : <p className="empty">Ask about this session. It can read the conversation and the files, and nothing you say here goes back into it.</p>}
      {detail?.prompts[0] && (
        <PromptCard prompt={detail.prompts[0]} cwd={detail.meta.cwd} onAnswer={(answer) => void attempt(() => window.boss.answer(sideId!, detail.prompts[0].id, answer))} />
      )}
      <input
        autoFocus value={text} placeholder={working ? 'Answering…' : 'Ask a side question'} aria-label="Side question"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => event.key === 'Enter' && !event.nativeEvent.isComposing && void send()}
      />
    </aside>
  );
}
