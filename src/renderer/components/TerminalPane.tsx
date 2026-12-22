import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { useEffect, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { attempt } from '../store';

interface Tab {
  id: string;
  term: Terminal;
  fit: FitAddon;
  host: HTMLDivElement;
}

/** Terminals live outside React, so they keep running and keep their text while the panel is closed. */
const tabs = new Map<string, Tab[]>();
const byId = new Map<string, Tab>();
/** Output that arrives before the call that opened the terminal has returned. */
const early = new Map<string, string[]>();

window.boss.on('term', ({ id, data, exit }) => {
  const tab = byId.get(id);
  const text = data ?? `\r\n\x1b[2m[ended with code ${exit}]\x1b[0m\r\n`;
  if (tab) tab.term.write(text);
  else early.set(id, [...(early.get(id) ?? []), text]);
});

function colors() {
  const style = getComputedStyle(document.documentElement);
  const value = (name: string) => style.getPropertyValue(name).trim();
  return { background: value('--panel'), foreground: value('--text'), cursor: value('--accent'), selectionBackground: value('--select') };
}

async function create(cwd: string, command?: string): Promise<Tab> {
  const term = new Terminal({ fontSize: 12.5, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', theme: colors(), cursorBlink: true, scrollback: 10_000 });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const host = document.createElement('div');
  host.className = 'term-host';
  const id = await window.boss.termOpen(cwd, 80, 24, command);
  const tab: Tab = { id, term, fit, host };
  byId.set(id, tab);
  for (const text of early.get(id) ?? []) term.write(text);
  early.delete(id);
  term.onData((data) => void window.boss.termWrite(id, data));
  term.onResize(({ cols, rows }) => void window.boss.termResize(id, cols, rows));
  return tab;
}

function dispose(tab: Tab): void {
  byId.delete(tab.id);
  void window.boss.termClose(tab.id);
  tab.term.dispose();
}

function View({ tab }: { tab: Tab }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = ref.current!;
    box.append(tab.host);
    if (!tab.term.element) tab.term.open(tab.host);
    tab.term.options.theme = colors();
    const observer = new ResizeObserver(() => tab.fit.fit());
    observer.observe(box);
    tab.term.focus();
    return () => {
      observer.disconnect();
      tab.host.remove();
    };
  }, [tab]);
  return <div ref={ref} className="term" />;
}

export function TerminalPane({ cwd }: { cwd: string }) {
  const [, update] = useState(0);
  const [active, setActive] = useState(0);
  const opening = useRef(false);
  const list = tabs.get(cwd) ?? [];

  const add = async () => {
    if (opening.current) return;
    opening.current = true;
    const tab = await attempt(() => create(cwd));
    opening.current = false;
    if (!tab) return;
    tabs.set(cwd, [...(tabs.get(cwd) ?? []), tab]);
    setActive(tabs.get(cwd)!.length - 1);
    update((count) => count + 1);
  };

  useEffect(() => {
    setActive(0);
    if (!tabs.get(cwd)?.length) void add();
  }, [cwd]);

  const shown = list[Math.min(active, list.length - 1)];
  return (
    <div className="pane">
      <div className="pane-bar tabs">
        {list.map((tab, at) => (
          <span key={tab.id} className={`tab ${tab === shown ? 'on' : ''}`}>
            <button onClick={() => setActive(at)}>Terminal {at + 1}</button>
            <button className="icon" title="Close terminal" aria-label={`Close terminal ${at + 1}`} onClick={() => {
              dispose(tab);
              tabs.set(cwd, list.filter((other) => other !== tab));
              setActive(Math.max(0, at - 1));
              update((count) => count + 1);
            }}><X size={12} /></button>
          </span>
        ))}
        <button className="icon" title="New terminal" aria-label="New terminal" onClick={() => void add()}><Plus size={14} /></button>
      </div>
      {shown && <View key={shown.id} tab={shown} />}
    </div>
  );
}

/** A terminal that runs one command, for installing and signing in. */
export function CommandTerminal({ command }: { command: string }) {
  const [tab, setTab] = useState<Tab | null>(null);
  useEffect(() => {
    let mine: Tab | undefined;
    let gone = false;
    void attempt(() => create('', command)).then((created) => {
      if (!created) return;
      if (gone) dispose(created);
      else {
        mine = created;
        setTab(created);
      }
    });
    return () => {
      gone = true;
      if (mine) dispose(mine);
    };
  }, [command]);
  return <div className="command-terminal">{tab && <View tab={tab} />}</div>;
}
