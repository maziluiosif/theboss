import { lazy, Suspense } from 'react';
import { Circle, CircleCheck, CircleDot, CircleX, LoaderCircle, X } from 'lucide-react';
import type { SessionDetail } from '@shared/types';
import { keys } from '../lib/util';
import { setStore, useCwd, useStore } from '../store';
import { BrowserPane } from './BrowserPane';
import { ChangesPane } from './ChangesPane';
import { PANELS } from './SessionView';
import { TerminalPane } from './TerminalPane';

const FilesPane = lazy(() => import('./FilesPane').then((module) => ({ default: module.FilesPane })));

export function SidePanel() {
  const panel = useStore((state) => state.panel);
  const width = useStore((state) => state.panelWidth);
  const current = useStore((state) => state.current);
  const detail = useStore((state) => (state.current ? state.details[state.current] : undefined));
  const cwd = useCwd();
  if (!panel) return null;

  const resize = (event: React.PointerEvent<HTMLDivElement>) => {
    const from = event.clientX;
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const move = (next: PointerEvent) => setStore({ panelWidth: Math.max(300, Math.min(window.innerWidth - 420, width + from - next.clientX)) });
    handle.addEventListener('pointermove', move);
    handle.addEventListener('lostpointercapture', () => handle.removeEventListener('pointermove', move), { once: true });
  };

  return (
    <aside className="side-panel" style={{ width }} aria-label={PANELS.find((entry) => entry.id === panel)!.name}>
      <div className="resizer" onPointerDown={resize} />
      <div className="panel-tabs">
        {PANELS.map(({ id, name }) => <button key={id} className={id === panel ? 'on' : ''} onClick={() => setStore({ panel: id })}>{name}</button>)}
        <span className="spacer" />
        <button className="icon" title={`Close (${keys('mod+\\')})`} aria-label="Close panel" onClick={() => setStore({ panel: null })}><X size={15} /></button>
      </div>
      {!cwd ? <p className="empty">Choose a folder first</p>
        : panel === 'changes' ? <ChangesPane key={cwd} cwd={cwd} sessionId={current} />
        : panel === 'terminal' ? <TerminalPane cwd={cwd} />
        : panel === 'files' ? <Suspense><FilesPane key={cwd} cwd={cwd} /></Suspense>
        : panel === 'browser' ? <BrowserPane key={cwd} cwd={cwd} sessionId={current} />
        : <TasksPane detail={detail} />}
    </aside>
  );
}

function TasksPane({ detail }: { detail?: SessionDetail }) {
  if (!detail?.todos.length && !detail?.tasks.length) return <p className="empty">The agent's to-do list and background tasks show up here</p>;
  return (
    <div className="pane-scroll tasks">
      {detail.todos.length > 0 && <h4>To do</h4>}
      {detail.todos.map((todo, at) => (
        <div key={todo.id ?? at} className={`todo ${todo.status}`}>
          {todo.status === 'completed' ? <CircleCheck size={15} /> : todo.status === 'in_progress' ? <CircleDot size={15} /> : <Circle size={15} />}<span>{todo.text}</span>
        </div>
      ))}
      {detail.tasks.length > 0 && <h4>Background tasks</h4>}
      {detail.tasks.map((task) => (
        <div key={task.id} className={`todo ${task.status}`}>
          {task.status === 'running' ? <LoaderCircle size={15} className="spin" /> : task.status === 'completed' ? <CircleCheck size={15} /> : <CircleX size={15} />}
          <span>{task.title}{task.detail && <small>{task.detail}</small>}</span>
        </div>
      ))}
    </div>
  );
}
