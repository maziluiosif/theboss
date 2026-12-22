import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Camera, ExternalLink, RotateCw } from 'lucide-react';
import { EMPTY_DRAFT, attempt, setDraft, toast, useStore } from '../store';

interface Webview extends HTMLElement {
  src: string;
  loadURL(url: string): Promise<void>;
  goBack(): void;
  goForward(): void;
  reload(): void;
  getURL(): string;
  capturePage(): Promise<{ toDataURL(): string }>;
}

const COMMON = ['http://localhost:3000', 'http://localhost:5173', 'http://localhost:8080'];
const last = new Map<string, string>();

export function toUrl(text: string): string {
  const value = text.trim();
  if (/^https?:\/\//i.test(value)) return value;
  if (/^\d+$/.test(value)) return `http://localhost:${value}`;
  return /^(localhost|127\.|\[::1\])/.test(value) ? `http://${value}` : `https://${value}`;
}

export function BrowserPane({ cwd, sessionId }: { cwd: string; sessionId: string | null }) {
  const [url, setUrl] = useState(last.get(cwd) ?? '');
  const [address, setAddress] = useState(url);
  const [problem, setProblem] = useState<string | null>(null);
  const view = useRef<Webview>(null);

  const go = (target: string) => {
    const next = toUrl(target);
    last.set(cwd, next);
    setProblem(null);
    setAddress(next);
    if (view.current) void view.current.loadURL(next).catch(() => {});
    else setUrl(next);
  };

  useEffect(() => {
    const page = view.current;
    if (!page) return;
    const moved = () => {
      last.set(cwd, page.getURL());
      setAddress(page.getURL());
      setProblem(null);
    };
    const failed = (event: Event) => {
      const { errorCode, errorDescription, isMainFrame } = event as Event & { errorCode: number; errorDescription: string; isMainFrame: boolean };
      if (isMainFrame && errorCode !== -3) setProblem(`This page did not load (${errorDescription}). Is the server running?`);
    };
    page.addEventListener('did-navigate', moved);
    page.addEventListener('did-navigate-in-page', moved);
    page.addEventListener('did-fail-load', failed);
    return () => {
      page.removeEventListener('did-navigate', moved);
      page.removeEventListener('did-navigate-in-page', moved);
      page.removeEventListener('did-fail-load', failed);
    };
  }, [cwd, url]);

  const capture = () => void attempt(async () => {
    const image = (await view.current!.capturePage()).toDataURL();
    const data = Uint8Array.from(atob(image.split(',')[1]), (char) => char.charCodeAt(0));
    const file = await window.boss.saveAttachment('page.png', 'image/png', data.buffer);
    const key = sessionId ?? 'new';
    const draft = useStore.getState().drafts[key] ?? EMPTY_DRAFT;
    setDraft(key, { attachments: [...draft.attachments, file] });
    toast('Screenshot added to your message');
  });

  return (
    <div className="pane">
      <form className="pane-bar" onSubmit={(event) => {
        event.preventDefault();
        if (address.trim()) go(address);
      }}>
        <button type="button" className="icon" title="Back" aria-label="Back" disabled={!url} onClick={() => view.current?.goBack()}><ArrowLeft size={14} /></button>
        <button type="button" className="icon" title="Forward" aria-label="Forward" disabled={!url} onClick={() => view.current?.goForward()}><ArrowRight size={14} /></button>
        <button type="button" className="icon" title="Reload" aria-label="Reload page" disabled={!url} onClick={() => view.current?.reload()}><RotateCw size={13} /></button>
        <input className="address" value={address} placeholder="localhost:3000 or a web address" aria-label="Address" onChange={(event) => setAddress(event.target.value)} />
        <button type="button" className="icon" title="Add a screenshot to your message" aria-label="Add a screenshot to your message" disabled={!url} onClick={capture}><Camera size={14} /></button>
        <button type="button" className="icon" title="Open in your browser" aria-label="Open in your browser" disabled={!url} onClick={() => void window.boss.openExternal(address)}><ExternalLink size={14} /></button>
      </form>
      {problem && <div className="notice warning">{problem}</div>}
      {url ? <webview ref={view as never} src={url} partition="persist:browser" className="webview" /> : (
        <div className="empty">
          <p>Preview your app or look something up.</p>
          <div className="chips">{COMMON.map((entry) => <button key={entry} className="small" onClick={() => go(entry)}>{entry.replace('http://', '')}</button>)}</div>
        </div>
      )}
    </div>
  );
}
