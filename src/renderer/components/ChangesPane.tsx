import { useCallback, useEffect, useState } from 'react';
import { ChevronRight, CircleCheck, CircleDashed, CircleX, ExternalLink, GitPullRequest, RefreshCw, Undo2 } from 'lucide-react';
import type { GitFile, GitStatus, PullRequest } from '@shared/types';
import { plural } from '../lib/util';
import { attempt, setComments, setStore, toast, useStore, type Comment } from '../store';
import { Diff } from './Diff';
import { Counts } from './Transcript';
import { Dialog, Toggle } from './ui';

const LETTER: Record<GitFile['status'], string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', untracked: 'U', conflicted: '!' };
const NONE: Comment[] = [];

export function reviewMessage(comments: Comment[]): string {
  const list = comments.map((comment) => `- ${comment.path}:${comment.line}\n  \`${comment.code.trim()}\`\n  ${comment.text}`);
  return `Please address these review comments on the current changes:\n\n${list.join('\n\n')}`;
}

export function ChangesPane({ cwd, sessionId }: { cwd: string; sessionId: string | null }) {
  const updated = useStore((state) => (sessionId ? state.details[sessionId]?.items.length : 0));
  const comments = useStore((state) => (sessionId ? state.comments[sessionId] : undefined)) ?? NONE;
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [pull, setPull] = useState<{ available: boolean; pr: PullRequest | null } | null>(null);
  const [creating, setCreating] = useState(false);

  const refresh = useCallback(async () => {
    const next = await attempt(() => window.boss.gitStatus(cwd));
    if (next) setStatus(next);
  }, [cwd]);

  useEffect(() => {
    const timer = setTimeout(() => void refresh(), 300);
    return () => clearTimeout(timer);
  }, [refresh, updated]);

  useEffect(() => {
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refresh]);

  const remote = status?.hasRemote ?? false;
  useEffect(() => {
    if (!remote) return;
    const load = () => window.boss.pullRequest(cwd).then(setPull, () => {});
    void load();
    const timer = setInterval(load, 30_000);
    return () => clearInterval(timer);
  }, [cwd, remote, status?.branch]);

  const work = async (action: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    const ok = await attempt(async () => {
      await action();
      return true;
    });
    if (ok && done) toast(done);
    await refresh();
    setBusy(false);
  };

  if (!status) return <p className="empty">Reading changes…</p>;
  if (!status.isRepo) {
    return (
      <div className="empty">
        <p>This folder is not a git repository, so there is nothing to compare with.</p>
        <button className="small" onClick={() => void work(() => window.boss.gitInit(cwd))}>Start a repository</button>
      </div>
    );
  }

  const staged = status.files.filter((file) => file.staged);
  const total = status.files.reduce((sum, file) => ({ added: sum.added + file.additions, deleted: sum.deleted + file.deletions }), { added: 0, deleted: 0 });
  const send = () => void attempt(async () => {
    await window.boss.send(sessionId!, reviewMessage(comments), []);
    setComments(sessionId!, []);
  });

  return (
    <div className="pane" onKeyDown={(event) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && comments.length) send();
    }}>
      <div className="pane-bar">
        <span>{plural(status.files.length, 'changed file')}</span> <Counts {...total} />
        <span className="spacer" />
        <button className="icon" title="Refresh" aria-label="Refresh changes" onClick={() => void refresh()}><RefreshCw size={14} /></button>
      </div>
      {pull?.pr && <PullCard pr={pull.pr} sessionId={sessionId} />}
      <div className="pane-scroll">
        {status.files.map((file) => (
          <FileRow key={file.path} file={file} cwd={cwd} version={updated ?? 0} sessionId={sessionId} comments={comments} work={work} />
        ))}
        {!status.files.length && <p className="empty">No uncommitted changes</p>}
      </div>
      {comments.length > 0 && (
        <div className="review-bar">
          <span>{plural(comments.length, 'comment')}</span><span className="spacer" />
          <button className="small" onClick={() => setComments(sessionId!, [])}>Clear</button>
          <button className="small primary" onClick={send}>Send to the agent</button>
        </div>
      )}
      <footer className="commit">
        {status.files.length > 0 && (
          <>
            <input value={message} placeholder={`Commit message for ${status.branch}`} aria-label="Commit message" onChange={(event) => setMessage(event.target.value)} />
            <button
              className="small primary" disabled={busy || !message.trim()}
              title={staged.length ? 'Commits the staged files' : 'Stages and commits every change'}
              onClick={() => void work(async () => {
                await window.boss.gitCommit(cwd, message.trim(), !staged.length);
                setMessage('');
              }, 'Committed')}
            >{staged.length ? `Commit ${staged.length} staged` : 'Commit all'}</button>
          </>
        )}
        {status.hasRemote && (status.ahead > 0 || !status.upstream) && (
          <button className="small" disabled={busy} onClick={() => void work(() => window.boss.gitPush(cwd), 'Pushed')}>Push{status.ahead ? ` ${status.ahead}` : ''}</button>
        )}
        {pull?.available && !pull.pr && <button className="small" disabled={busy} onClick={() => setCreating(true)}><GitPullRequest size={13} /> Create PR</button>}
      </footer>
      {creating && (
        <CreatePull onClose={() => setCreating(false)} onCreate={async (title, body, draft) => {
          await work(async () => {
            const url = await window.boss.createPullRequest(cwd, title, body, draft);
            setPull(await window.boss.pullRequest(cwd));
            setCreating(false);
            toast(`Created ${url}`);
          });
        }} />
      )}
    </div>
  );
}

function FileRow({ file, cwd, version, sessionId, comments, work }: {
  file: GitFile; cwd: string; version: number; sessionId: string | null; comments: Comment[];
  work(action: () => Promise<unknown>, done?: string): Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [patch, setPatch] = useState<string | null>(null);
  useEffect(() => {
    if (open && !file.binary) void attempt(() => window.boss.gitDiff(cwd, file)).then((text) => setPatch(text ?? ''));
  }, [open, cwd, file.path, file.status, file.additions, file.deletions, version]);
  const slash = file.path.lastIndexOf('/');
  const own = comments.filter((comment) => comment.path === file.path);
  return (
    <div className="file">
      <div className="file-row">
        <input type="checkbox" title={file.staged ? 'Unstage' : 'Stage'} aria-label={`Stage ${file.path}`} checked={file.staged} onChange={() => void work(() => window.boss.gitStage(cwd, [file.path], !file.staged))} />
        <button className="file-open" aria-expanded={open} title={file.path} onClick={() => setOpen(!open)}>
          <ChevronRight size={14} className={`chevron ${open ? 'open' : ''}`} />
          <span className="file-name">{file.path.slice(slash + 1)}<small>{file.path.slice(0, Math.max(slash, 0))}</small></span>
          <Counts added={file.additions} deleted={file.deletions} />
          <span className={`letter ${file.status}`} title={file.status}>{LETTER[file.status]}</span>
        </button>
        <button className="icon" title="Discard changes" aria-label={`Discard changes to ${file.path}`} onClick={() => setStore({
          modal: {
            kind: 'confirm', title: 'Discard changes?', action: 'Discard', danger: true,
            body: file.status === 'untracked' || file.status === 'added' ? `${file.path} is new and goes to the trash.` : `${file.path} goes back to the last commit. This can't be undone.`,
            run: () => work(() => window.boss.gitDiscard(cwd, file)),
          },
        })}><Undo2 size={13} /></button>
      </div>
      {open && (file.binary ? <div className="diff-empty">Binary file</div> : patch !== null && (
        <Diff
          path={file.path} patch={patch} comments={own}
          onComment={sessionId ? (line, code, text) => setComments(sessionId, [...comments, { id: crypto.randomUUID(), path: file.path, line, code, text }]) : undefined}
          onRemove={(id) => sessionId && setComments(sessionId, comments.filter((comment) => comment.id !== id))}
        />
      ))}
    </div>
  );
}

function PullCard({ pr, sessionId }: { pr: PullRequest; sessionId: string | null }) {
  const failed = pr.checks.filter((check) => check.state === 'fail');
  const pending = pr.checks.filter((check) => check.state === 'pending');
  const Icon = failed.length ? CircleX : pending.length ? CircleDashed : CircleCheck;
  const text = !pr.checks.length ? 'No checks' : failed.length ? `${plural(failed.length, 'check')} failed` : pending.length ? `${plural(pending.length, 'check')} running` : 'All checks passed';
  return (
    <div className="pull">
      <button className="link" onClick={() => void window.boss.openExternal(pr.url)}>#{pr.number} {pr.title} <ExternalLink size={12} /></button>
      <span className="tag">{pr.draft ? 'Draft' : pr.state.toLowerCase()}</span>
      <span className={failed.length ? 'bad' : ''}><Icon size={13} /> {text}</span>
      {failed.length > 0 && sessionId && (
        <button className="small" onClick={() => void attempt(() => window.boss.send(
          sessionId, `These checks failed on pull request #${pr.number} (${pr.url}). Find out why and fix them:\n\n${failed.map((check) => `- ${check.name}${check.url ? ` ${check.url}` : ''}`).join('\n')}`, [],
        ))}>Fix them</button>
      )}
    </div>
  );
}

function CreatePull({ onClose, onCreate }: { onClose(): void; onCreate(title: string, body: string, draft: boolean): Promise<void> }) {
  const title0 = useStore((state) => (state.current ? state.sessions[state.current]?.title : '')) ?? '';
  const [title, setTitle] = useState(title0);
  const [body, setBody] = useState('');
  const [draft, setDraft] = useState(true);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title="Create a pull request" onClose={onClose}>
      <div className="form">
        <label>Title<input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <label>Description<textarea rows={6} value={body} onChange={(event) => setBody(event.target.value)} /></label>
        <div className="form-row"><Toggle label="Draft" checked={draft} onChange={setDraft} /> Create as a draft</div>
      </div>
      <footer>
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={busy || !title.trim()} onClick={() => {
          setBusy(true);
          void onCreate(title.trim(), body, draft).finally(() => setBusy(false));
        }}>Push and create</button>
      </footer>
    </Dialog>
  );
}
