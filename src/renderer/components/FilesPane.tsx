import { languages } from '@codemirror/language-data';
import { Compartment, EditorState } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorView, keymap } from '@codemirror/view';
import { basicSetup } from 'codemirror';
import { useEffect, useRef, useState } from 'react';
import { ChevronRight, File as FileIcon, Folder, RefreshCw, Save } from 'lucide-react';
import type { DirEntry } from '@shared/types';
import { basename } from '../lib/util';
import { attempt, setStore, toast, useStore } from '../store';
import { Thumbnail } from './Transcript';

function Tree({ cwd, path, depth, version }: { cwd: string; path: string; depth: number; version: number }) {
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const current = useStore((state) => state.openFile);
  useEffect(() => {
    void attempt(() => window.boss.listDir(cwd, path)).then((list) => list && setEntries(list));
  }, [cwd, path, version]);
  return entries.map((entry) => (
    <div key={entry.path}>
      <button
        className={`tree-row ${current === entry.path ? 'on' : ''}`} style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => {
          if (!entry.dir) setStore({ openFile: entry.path });
          else {
            const next = new Set(open);
            if (!next.delete(entry.path)) next.add(entry.path);
            setOpen(next);
          }
        }}
      >
        {entry.dir ? <ChevronRight size={13} className={`chevron ${open.has(entry.path) ? 'open' : ''}`} /> : <i />}
        {entry.dir ? <Folder size={13} /> : <FileIcon size={13} />}
        <span>{entry.name}</span>
      </button>
      {entry.dir && open.has(entry.path) && <Tree cwd={cwd} path={entry.path} depth={depth + 1} version={version} />}
    </div>
  ));
}

export function FilesPane({ cwd }: { cwd: string }) {
  const file = useStore((state) => state.openFile);
  const [version, setVersion] = useState(0);
  return (
    <div className="pane files">
      <div className="tree">
        <div className="pane-bar"><span>{basename(cwd)}</span><span className="spacer" />
          <button className="icon" title="Refresh" aria-label="Refresh files" onClick={() => setVersion(version + 1)}><RefreshCw size={13} /></button>
        </div>
        <div className="pane-scroll"><Tree cwd={cwd} path="." depth={0} version={version} /></div>
      </div>
      {file ? <Editor key={`${cwd}:${file}`} cwd={cwd} path={file} /> : <p className="empty">Pick a file to view or edit it</p>}
    </div>
  );
}

function Editor({ cwd, path }: { cwd: string; path: string }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  const mtime = useRef(0);
  const [dirty, setDirty] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const image = /\.(png|jpe?g|gif|webp)$/i.test(path);

  const save = () => {
    void attempt(async () => {
      const result = await window.boss.writeFile(cwd, path, view.current!.state.doc.toString(), mtime.current);
      mtime.current = result.mtime;
      setDirty(false);
      toast('Saved');
    });
    return true;
  };

  useEffect(() => {
    if (image) return;
    let gone = false;
    const language = new Compartment();
    void window.boss.readFile(cwd, path).then(async (file) => {
      if (gone) return;
      setProblem(file.binary ? 'This is a binary file' : file.tooLarge ? 'This file is too large to open here' : null);
      if (file.binary || file.tooLarge) return;
      mtime.current = file.mtime;
      setDirty(false);
      const editor = new EditorView({
        parent: host.current!,
        state: EditorState.create({
          doc: file.text,
          extensions: [
            keymap.of([{ key: 'Mod-s', run: save }]), basicSetup, language.of([]),
            document.documentElement.dataset.theme === 'dark' ? oneDark : [],
            EditorView.updateListener.of((update) => update.docChanged && setDirty(true)),
          ],
        }),
      });
      view.current = editor;
      const name = basename(path);
      const support = languages.find((entry) => entry.filename?.test(name) || entry.extensions.includes(name.split('.').pop() ?? ''));
      if (support) {
        const loaded = await support.load();
        if (!gone) editor.dispatch({ effects: language.reconfigure(loaded) });
      }
    }, (error: Error) => setProblem(error.message));
    return () => {
      gone = true;
      view.current?.destroy();
      view.current = null;
    };
  }, [cwd, path, reload]);

  return (
    <div className="editor">
      <div className="pane-bar">
        <span className="path" title={path}>{path}{dirty && ' •'}</span><span className="spacer" />
        <button className="icon" title="Reload from disk" aria-label="Reload file" onClick={() => setReload(reload + 1)}><RefreshCw size={13} /></button>
        <button className="icon" title="Save" aria-label="Save file" disabled={!dirty} onClick={save}><Save size={14} /></button>
      </div>
      {image ? <div className="image"><Thumbnail path={`${cwd}/${path}`} name={path} /></div> : problem ? <p className="empty">{problem}</p> : <div ref={host} className="editor-host" />}
    </div>
  );
}
