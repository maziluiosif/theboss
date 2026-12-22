import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { ENGINE_NAMES, type EngineId, type EngineStatus, type Settings as Values, type UsageWindow } from '@shared/types';
import { attempt, loadEngines, saveSettings, setStore, useStore } from '../store';
import { CommandTerminal } from './TerminalPane';
import { Dialog, EngineMark, Toggle } from './ui';

const windows = window.boss.platform === 'win32';

/** The vendors' own installers and sign-in commands. The app never sees the credentials. */
const COMMANDS: Record<EngineId, { install: string; signIn: string }> = {
  claude: {
    install: windows ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash',
    signIn: 'claude auth login',
  },
  codex: { install: 'npm install -g @openai/codex', signIn: 'codex login' },
  antigravity: {
    install: windows ? 'irm https://antigravity.google/cli/install.ps1 | iex' : 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    signIn: 'agy login',
  },
};

const TABS = [['general', 'General'], ['engines', 'Engines'], ['usage', 'Usage']] as const;

export function Settings({ tab: initial }: { tab?: string }) {
  const [tab, setTab] = useState(initial ?? 'general');
  return (
    <Dialog title="Settings" wide onClose={() => setStore({ modal: null })}>
      <div className="settings">
        <nav>{TABS.map(([id, name]) => <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{name}</button>)}</nav>
        <div className="settings-body">{tab === 'general' ? <General /> : tab === 'engines' ? <Engines /> : <Usage />}</div>
      </div>
    </Dialog>
  );
}

function General() {
  const settings = useStore((state) => state.settings);
  const [instructions, setInstructions] = useState(settings.instructions);
  const [prefix, setPrefix] = useState(settings.branchPrefix);
  return (
    <>
      <div className="setting">
        <div><b>Theme</b></div>
        <select value={settings.theme} aria-label="Theme" onChange={(event) => void saveSettings({ theme: event.target.value as Values['theme'] })}>
          <option value="system">Match the system</option><option value="light">Light</option><option value="dark">Dark</option>
        </select>
      </div>
      <div className="setting">
        <div><b>Notifications</b><small>When a session finishes or needs you while the app is in the background</small></div>
        <Toggle label="Notifications" checked={settings.notifications} onChange={(notifications) => void saveSettings({ notifications })} />
      </div>
      <div className="setting">
        <div><b>Allow bypassing permissions</b><small>Adds a mode in which agents run any command without asking. Use it only where nothing can be lost.</small></div>
        <Toggle label="Allow bypassing permissions" checked={settings.allowBypass} onChange={(allowBypass) => void saveSettings({ allowBypass })} />
      </div>
      <div className="setting">
        <div><b>Branch prefix</b><small>For the branches of new worktrees</small></div>
        <input value={prefix} aria-label="Branch prefix" onChange={(event) => setPrefix(event.target.value)} onBlur={() => void saveSettings({ branchPrefix: prefix.trim() })} />
      </div>
      <label className="setting column-setting">
        <span><b>Instructions for new conversations</b><small>Added for Claude Code and Codex. Antigravity reads its own rules files.</small></span>
        <textarea rows={5} value={instructions} onChange={(event) => setInstructions(event.target.value)} onBlur={() => void saveSettings({ instructions: instructions.trim() })} />
      </label>
    </>
  );
}

function Engines() {
  const engines = useStore((state) => state.engines);
  const loading = useStore((state) => state.enginesLoading);
  const [command, setCommand] = useState<{ engine: EngineId; text: string } | null>(null);
  return (
    <>
      <div className="setting-head">
        <p>Each engine is the vendor's own command-line tool, with your own account. The app starts it and never sees your password or tokens.</p>
        <button className="small" disabled={loading} onClick={() => void loadEngines(true)}><RefreshCw size={13} className={loading ? 'spin' : ''} /> Check again</button>
      </div>
      {engines.map((engine) => (
        <EngineCard key={engine.id} engine={engine} onRun={(text) => setCommand({ engine: engine.id, text })}>
          {command?.engine === engine.id && (
            <>
              <CommandTerminal command={command.text} />
              <button className="small" onClick={() => {
                setCommand(null);
                void loadEngines(true);
              }}>Done</button>
            </>
          )}
        </EngineCard>
      ))}
      {!engines.length && <p className="empty">Looking for engines…</p>}
    </>
  );
}

function EngineCard({ engine, onRun, children }: { engine: EngineStatus; onRun(command: string): void; children: React.ReactNode }) {
  const paths = useStore((state) => state.settings.paths);
  const [path, setPath] = useState(paths[engine.id] ?? '');
  const state = !engine.installed ? 'Not installed' : engine.signedIn === false ? 'Not signed in' : engine.error ? 'Has a problem' : engine.signedIn ? 'Ready' : 'Installed';
  return (
    <section className="engine">
      <header>
        <EngineMark engine={engine.id} size={18} /><b>{ENGINE_NAMES[engine.id]}</b>
        <span className={`tag ${state === 'Ready' ? 'good' : ''}`}>{state}</span>
        <span className="spacer" />
        {!engine.installed && <button className="small primary" onClick={() => onRun(COMMANDS[engine.id].install)}>Install</button>}
        {engine.installed && <button className={`small ${engine.signedIn ? '' : 'primary'}`} onClick={() => onRun(COMMANDS[engine.id].signIn)}>{engine.signedIn ? 'Switch account' : 'Sign in'}</button>}
      </header>
      <small>{[engine.version && `Version ${engine.version}`, engine.account, engine.models.length && `${engine.models.length} models`, engine.path].filter(Boolean).join(' · ')}</small>
      {engine.error && <div className="notice error">{engine.error}</div>}
      {engine.hint && <div className="notice">{engine.hint}</div>}
      <label>Program path<input value={path} placeholder="Found automatically" onChange={(event) => setPath(event.target.value)} onBlur={() => {
        if (path.trim() === (paths[engine.id] ?? '')) return;
        void saveSettings({ paths: { ...paths, [engine.id]: path.trim() } }).then(() => loadEngines(true));
      }} /></label>
      {children}
    </section>
  );
}

function Usage() {
  const [usage, setUsage] = useState<UsageWindow[] | null>(null);
  useEffect(() => {
    void attempt(() => window.boss.usage()).then((windows) => setUsage(windows ?? []));
  }, []);
  if (!usage) return <p className="empty">Reading your limits…</p>;
  return (
    <>
      <p>How much of your plans you have used. Antigravity does not report this to other apps.</p>
      {!usage.length && <p className="empty">Nothing to show. Limits exist only for accounts signed in with a subscription.</p>}
      {usage.map((entry) => (
        <div key={`${entry.engine}:${entry.label}`} className="usage">
          <span><EngineMark engine={entry.engine} /> {ENGINE_NAMES[entry.engine]} · {entry.label}</span>
          <progress max={100} value={entry.usedPercent} aria-label={`${ENGINE_NAMES[entry.engine]} ${entry.label}`} />
          <span>{Math.round(entry.usedPercent)}%{entry.resetsAt && <small>resets {new Date(entry.resetsAt).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</small>}</span>
        </div>
      ))}
    </>
  );
}
