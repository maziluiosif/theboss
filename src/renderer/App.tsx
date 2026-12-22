import { useEffect, useState } from 'react';
import { PanelLeft } from 'lucide-react';
import type { ComposerMenu } from './components/Composer';
import { Modals } from './components/Modals';
import { addProject, NewSession } from './components/NewSession';
import { PANELS, SessionView } from './components/SessionView';
import { Sidebar } from './components/Sidebar';
import { SidePanel } from './components/SidePanel';
import { isMac, keys } from './lib/util';
import { attempt, cycleViewMode, getStore, newSession, open, setStore, sortedSessions, togglePanel, useStore, type Panel } from './store';

function step(by: number): void {
  const { sessions, current } = getStore();
  const list = sortedSessions(sessions).filter((meta) => !meta.archived);
  if (!list.length) return;
  const at = list.findIndex((meta) => meta.id === current);
  void open(list[at < 0 ? 0 : (at + by + list.length) % list.length].id);
}

/** Name of a pressed shortcut, in the form that keys() and PANELS use. */
function pressed(event: KeyboardEvent): string {
  const parts: string[] = [];
  if (isMac ? event.metaKey : event.ctrlKey && event.code !== 'Backquote' && event.key !== 'Tab' && !(event.code === 'KeyO' && !event.shiftKey)) parts.push('mod');
  else if (event.ctrlKey) parts.push('ctrl');
  if (event.shiftKey) parts.push('shift');
  if (event.altKey) parts.push('alt');
  const key = event.code.startsWith('Key') ? event.code.slice(3).toLowerCase() : event.code === 'Backquote' ? '`' : event.key.toLowerCase();
  return [...parts, key].join('+');
}

export function App() {
  const current = useStore((state) => state.current);
  const sidebar = useStore((state) => state.sidebar);
  const theme = useStore((state) => state.settings.theme);
  const toasts = useStore((state) => state.toasts);
  const [menu, setMenu] = useState<ComposerMenu>(null);

  useEffect(() => {
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.theme = theme === 'dark' || (theme === 'system' && dark.matches) ? 'dark' : 'light';
    };
    apply();
    dark.addEventListener('change', apply);
    return () => dark.removeEventListener('change', apply);
  }, [theme]);

  useEffect(() => {
    const actions: Record<string, () => void> = {
      'mod+n': newSession, 'mod+o': () => void addProject(), 'ctrl+o': cycleViewMode, 'mod+k': () => setStore({ modal: { kind: 'palette' } }),
      'mod+b': () => setStore({ sidebar: !getStore().sidebar }), 'ctrl+tab': () => step(1), 'ctrl+shift+tab': () => step(-1),
      'mod+\\': () => setStore({ panel: null }), 'mod+;': () => setStore({ sideChatOpen: !getStore().sideChatOpen }),
      'mod+shift+m': () => setMenu('mode'), 'mod+shift+i': () => setMenu('model'), 'mod+shift+e': () => setMenu('effort'),
      'mod+,': () => setStore({ modal: { kind: 'settings' } }), 'mod+/': () => setStore({ modal: { kind: 'shortcuts' } }),
      ...Object.fromEntries(PANELS.map((panel) => [panel.keys, () => togglePanel(panel.id)])),
    };
    const onKey = (event: KeyboardEvent) => {
      const { current: id, sessions, modal } = getStore();
      if (event.key === 'Escape' && !event.defaultPrevented) {
        const status = id ? sessions[id]?.status : undefined;
        const inTerminal = (event.target as HTMLElement).closest?.('.term, .editor');
        if (!modal && !inTerminal && id && (status === 'running' || status === 'waiting')) void attempt(() => window.boss.interrupt(id));
        return;
      }
      const action = actions[pressed(event)];
      if (!action) return;
      event.preventDefault();
      action();
    };
    document.addEventListener('keydown', onKey);
    const off = window.boss.on('menu', ({ command }) => {
      if (command === 'new') newSession();
      else if (command === 'folder') void addProject();
      else if (command === 'settings') setStore({ modal: { kind: 'settings' } });
      else togglePanel(command as Panel);
    });
    return () => {
      document.removeEventListener('keydown', onKey);
      off();
    };
  }, []);

  return (
    <div className={`app ${isMac ? 'mac' : ''} ${sidebar ? '' : 'no-sidebar'}`}>
      {sidebar ? <Sidebar /> : (
        <button className="icon show-sidebar" title={`Show sidebar (${keys('mod+b')})`} aria-label="Show sidebar" onClick={() => setStore({ sidebar: true })}><PanelLeft size={16} /></button>
      )}
      {current ? <SessionView key={current} id={current} menu={menu} onMenu={setMenu} /> : <NewSession menu={menu} onMenu={setMenu} />}
      <SidePanel />
      <Modals />
      <div className="toasts" aria-live="polite">{toasts.map((entry) => <div key={entry.id} className={entry.error ? 'error' : ''}>{entry.text}</div>)}</div>
    </div>
  );
}
