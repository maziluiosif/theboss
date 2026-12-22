import { useEffect, useState } from 'react';
import { ChevronDown, Folder, FolderPlus, GitBranch } from 'lucide-react';
import type { GitStatus } from '@shared/types';
import { basename } from '../lib/util';
import { attempt, open, saveSettings, setStore, useStore, type Config } from '../store';
import { Composer, type ComposerMenu } from './Composer';
import { MenuButton, Toggle } from './ui';

export async function addProject(): Promise<void> {
  const path = await attempt(() => window.boss.pickFolder());
  if (path) await selectProject(path);
}

async function selectProject(project: string): Promise<void> {
  const { settings } = useStore.getState();
  await saveSettings({
    projects: [project, ...settings.projects.filter((other) => other !== project)].slice(0, 20),
    last: { ...settings.last, project },
  });
}

export function NewSession({ menu, onMenu }: { menu: ComposerMenu; onMenu(menu: ComposerMenu): void }) {
  const settings = useStore((state) => state.settings);
  const engines = useStore((state) => state.engines);
  const loading = useStore((state) => state.enginesLoading);
  const { project, worktree, ...config } = settings.last;
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setStatus(null);
    if (project) window.boss.gitStatus(project).then(setStatus, () => {});
  }, [project]);

  const onConfig = (patch: Partial<Config>) => void saveSettings({ last: { ...useStore.getState().settings.last, ...patch } });
  const ready = engines.some((engine) => engine.installed && engine.signedIn !== false);

  return (
    <main className="new-session">
      <div className="new-inner">
        <h1>What should we build?</h1>
        <div className="project-bar">
          <MenuButton
            className="pill" title="Project folder"
            items={[
              ...settings.projects.map((path) => ({
                key: path, label: basename(path), hint: path, icon: <Folder size={14} />, selected: path === project, run: () => void selectProject(path),
              })),
              { key: 'add', label: 'Open a folder…', icon: <FolderPlus size={14} />, run: () => void addProject() },
            ]}
          ><Folder size={14} /> {project ? basename(project) : 'Choose a folder'} <ChevronDown size={12} /></MenuButton>
          {status?.isRepo && (
            <>
              <span className="branch"><GitBranch size={13} /> {status.branch}</span>
              <label className="worktree" title="Works in a separate copy on its own branch, so sessions don't get in each other's way">
                <Toggle label="Use a worktree" checked={worktree} onChange={(on) => void saveSettings({ last: { ...useStore.getState().settings.last, worktree: on } })} /> Worktree
              </label>
            </>
          )}
        </div>
        <Composer
          draftKey="new" cwd={project} config={config} onConfig={onConfig} commands={[]} busy={busy} menu={menu} onMenu={onMenu}
          placeholder="Describe a task, or type @ to mention a file"
          onSend={async (text, attachments) => {
            if (!project) {
              await addProject();
              return false;
            }
            setBusy(true);
            const meta = await attempt(() => window.boss.createSession({
              project, ...config, text, attachments, worktree: worktree && status?.isRepo,
            }));
            setBusy(false);
            if (!meta) return false;
            await open(meta.id);
            return true;
          }}
        />
        {!loading && !ready && (
          <div className="callout">
            <span>None of the engines is ready yet. Install one and sign in to start.</span>
            <button className="small primary" onClick={() => setStore({ modal: { kind: 'settings', tab: 'engines' } })}>Set up engines</button>
          </div>
        )}
      </div>
    </main>
  );
}
