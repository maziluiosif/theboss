import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ChevronDown, File as FileIcon, Plus, ShieldCheck, Square, X } from 'lucide-react';
import {
  ENGINE_IDS, ENGINE_NAMES, PERMISSION_MODES, type Attachment, type ContextUsage, type SlashCommand,
} from '@shared/types';
import { keys, tokens } from '../lib/util';
import {
  EMPTY_DRAFT, attempt, findModel, modelLabel, setDraft, setStore, useStore, type Config,
} from '../store';
import { EngineMark, MenuButton, Ring, type MenuItem } from './ui';
import { Thumbnail } from './Transcript';

export type ComposerMenu = 'mode' | 'model' | 'effort' | null;

const EFFORT_NAMES: Record<string, string> = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', extra: 'Extra', max: 'Max', ultra: 'Ultra' };
const effortName = (effort: string) => EFFORT_NAMES[effort] ?? effort.charAt(0).toUpperCase() + effort.slice(1);

/** The word being typed when it can be completed: "@path" anywhere, "/command" at the start. */
export function completion(text: string, caret: number): { kind: '@' | '/'; query: string; from: number } | null {
  const before = text.slice(0, caret);
  const command = /^\/([\w:.-]*)$/.exec(before);
  if (command) return { kind: '/', query: command[1], from: 0 };
  const mention = /(?:^|\s)@([^\s@]*)$/.exec(before);
  return mention ? { kind: '@', query: mention[1], from: caret - mention[1].length - 1 } : null;
}

export function Composer({ draftKey, cwd, config, onConfig, onSend, onStop, onSideChat, busy, working, commands, context, placeholder, menu, onMenu }: {
  draftKey: string; cwd?: string; config: Config; onConfig(patch: Partial<Config>): void;
  onSend(text: string, attachments: Attachment[]): Promise<boolean>; onStop?(): void; onSideChat?(text: string): void;
  /** A message is being sent. */
  busy?: boolean;
  /** A turn is running. */
  working?: boolean;
  commands: SlashCommand[]; context?: ContextUsage; placeholder: string; menu: ComposerMenu; onMenu(menu: ComposerMenu): void;
}) {
  const draft = useStore((state) => state.drafts[draftKey] ?? EMPTY_DRAFT);
  const engines = useStore((state) => state.engines);
  const allowBypass = useStore((state) => state.settings.allowBypass);
  const input = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [files, setFiles] = useState<string[]>([]);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [dragging, setDragging] = useState(false);

  const setText = (text: string) => setDraft(draftKey, { text });
  const typed = dismissed ? null : completion(draft.text, caret);

  useLayoutEffect(() => {
    const box = input.current!;
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, 320)}px`;
  }, [draft.text]);

  useEffect(() => {
    input.current?.focus();
  }, [draftKey]);

  useEffect(() => {
    setActive(0);
    if (typed?.kind !== '@' || !cwd) return;
    let stale = false;
    window.boss.findFiles(cwd, typed.query).then((found) => !stale && setFiles(found.slice(0, 10)), () => {});
    return () => {
      stale = true;
    };
  }, [typed?.kind, typed?.query, cwd]);

  const suggestions = useMemo(() => {
    if (typed?.kind === '@') return files.map((path) => ({ value: path, hint: '' }));
    if (typed?.kind !== '/') return [];
    const all = onSideChat ? [{ name: 'btw', description: 'Ask a side question that stays out of this conversation' }, ...commands] : commands;
    const wanted = typed.query.toLowerCase();
    return all.filter((command) => command.name.toLowerCase().includes(wanted))
      .sort((a, b) => Number(b.name.toLowerCase().startsWith(wanted)) - Number(a.name.toLowerCase().startsWith(wanted)))
      .slice(0, 12).map((command) => ({ value: command.name, hint: command.description }));
  }, [typed?.kind, typed?.query, files, commands, onSideChat]);

  const accept = (value: string) => {
    if (!typed) return;
    const insert = `${typed.kind}${value} `;
    const text = draft.text.slice(0, typed.from) + insert + draft.text.slice(caret);
    setText(text);
    const at = typed.from + insert.length;
    setCaret(at);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(at, at);
    });
  };

  const attach = (attachments: Attachment[]) => {
    const now = useStore.getState().drafts[draftKey] ?? EMPTY_DRAFT;
    setDraft(draftKey, { attachments: [...now.attachments, ...attachments] });
  };
  const attachFiles = (list: Iterable<File>) => void attempt(async () => {
    for (const file of list) attach([await window.boss.saveAttachment(file.name || 'pasted.png', file.type, await file.arrayBuffer())]);
  });

  const send = async () => {
    const text = draft.text.trim();
    if ((!text && !draft.attachments.length) || busy) return;
    const side = /^\/btw\s+([\s\S]+)/.exec(text);
    if (side && onSideChat) {
      setDraft(draftKey, EMPTY_DRAFT);
      onSideChat(side[1]);
      return;
    }
    setDraft(draftKey, EMPTY_DRAFT);
    // Give the text back when it could not be sent.
    if (!(await onSend(text, draft.attachments))) setDraft(draftKey, draft);
  };

  const model = findModel(engines, config);
  const modelItems = engines.length ? ENGINE_IDS.flatMap((id): MenuItem[] => {
    const engine = engines.find((entry) => entry.id === id)!;
    const section = <><EngineMark engine={id} size={12} /> {ENGINE_NAMES[id]}</>;
    const problem = !engine.installed ? 'Not installed. Set it up…' : engine.signedIn === false ? 'Not signed in. Set it up…' : null;
    if (problem || !engine.models.length) {
      return [{
        key: id, section, label: problem ?? 'No models found. See settings…',
        run: () => setStore({ modal: { kind: 'settings', tab: 'engines' } }),
      }];
    }
    return engine.models.map((option, at) => ({
      key: `${id}:${option.id}`, section: at === 0 ? section : undefined, label: option.name, hint: option.description,
      selected: config.engine === id && model?.id === option.id,
      run: () => onConfig({
        engine: id, model: option.id,
        effort: config.effort && option.efforts.includes(config.effort) ? config.effort : undefined,
      }),
    }));
  }) : [{ key: 'loading', label: 'Looking for engines…', disabled: true, run() {} }];

  const effort = config.effort ?? model?.defaultEffort;
  const mode = PERMISSION_MODES.find((entry) => entry.id === config.mode)!;
  const used = context ? context.used / context.size : 0;

  return (
    <div
      className={`composer ${dragging ? 'dragging' : ''}`}
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        attachFiles(event.dataTransfer.files);
      }}
    >
      {suggestions.length > 0 && (
        <div className="menu up suggestions" role="listbox">
          {suggestions.map((entry, at) => (
            <button
              key={entry.value} role="option" aria-selected={at === active} className={`menu-item ${at === active ? 'active' : ''}`}
              onMouseMove={() => setActive(at)} onMouseDown={(event) => event.preventDefault()} onClick={() => accept(entry.value)}
            >
              {typed?.kind === '@' && <span className="menu-icon"><FileIcon size={14} /></span>}
              <span className="menu-text"><span>{typed?.kind === '/' ? `/${entry.value}` : entry.value}</span>{entry.hint && <small>{entry.hint}</small>}</span>
            </button>
          ))}
        </div>
      )}
      {draft.attachments.length > 0 && (
        <div className="attachments">
          {draft.attachments.map((file) => (
            <span key={file.path} className="attachment">
              <Thumbnail path={file.path} name={file.name} />
              <button title={`Remove ${file.name}`} aria-label={`Remove ${file.name}`} onClick={() => setDraft(draftKey, { attachments: draft.attachments.filter((other) => other !== file) })}><X size={11} /></button>
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={input} rows={1} value={draft.text} placeholder={placeholder} aria-label="Message"
        onChange={(event) => {
          setText(event.target.value);
          setCaret(event.target.selectionStart);
          setDismissed(false);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onPaste={(event) => {
          if (!event.clipboardData.files.length) return;
          event.preventDefault();
          attachFiles(event.clipboardData.files);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (suggestions.length) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              setActive((active + (event.key === 'ArrowDown' ? 1 : suggestions.length - 1)) % suggestions.length);
              return;
            }
            const exact = typed?.kind === '/' && suggestions[active]?.value === typed.query;
            if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && !exact)) {
              event.preventDefault();
              accept(suggestions[active].value);
              return;
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setDismissed(true);
              return;
            }
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            void send();
          }
        }}
      />
      <div className="composer-bar">
        <button className="icon" title="Attach files" aria-label="Attach files" onClick={() => void attempt(async () => attach(await window.boss.pickFiles()))}><Plus size={17} /></button>
        <MenuButton
          className={`pill mode-${config.mode}`} title={`Permission mode (${keys('mod+shift+m')})`} up open={menu === 'mode'} onOpen={(open) => onMenu(open ? 'mode' : null)}
          items={PERMISSION_MODES.map((entry) => {
            const blocked = entry.id === 'bypass' && !allowBypass ? 'Turn it on in Settings first' : entry.id === 'auto' && model?.supportsAuto === false ? 'This model does not support it' : null;
            return { key: entry.id, label: entry.name, hint: blocked ?? entry.hint, selected: entry.id === config.mode, disabled: !!blocked, run: () => onConfig({ mode: entry.id }) };
          })}
        ><ShieldCheck size={14} /> {mode.name} <ChevronDown size={12} /></MenuButton>
        <span className="spacer" />
        {context && (
          <span className="context" title={`${tokens(context.used)} of ${tokens(context.size)} tokens of context used`}><Ring value={used} /> {Math.round(used * 100)}%</span>
        )}
        <MenuButton className="pill" title={`Model (${keys('mod+shift+i')})`} up columns align="right" open={menu === 'model'} onOpen={(open) => onMenu(open ? 'model' : null)} items={modelItems}>
          <EngineMark engine={config.engine} size={13} /> {modelLabel(engines, config)} <ChevronDown size={12} />
        </MenuButton>
        {!!model?.efforts.length && (
          <MenuButton
            className="pill" title={`Effort (${keys('mod+shift+e')})`} up align="right" open={menu === 'effort'} onOpen={(open) => onMenu(open ? 'effort' : null)}
            items={model.efforts.map((level) => ({ key: level, label: effortName(level), selected: level === effort, run: () => onConfig({ effort: level }) }))}
          >{effort ? effortName(effort) : 'Effort'} <ChevronDown size={12} /></MenuButton>
        )}
        {working && !draft.text.trim() && !draft.attachments.length
          ? <button className="send stop" title="Stop (Esc)" aria-label="Stop" onClick={onStop}><Square size={12} fill="currentColor" /></button>
          : <button className="send" title="Send (Enter)" aria-label="Send" disabled={busy || (!draft.text.trim() && !draft.attachments.length)} onClick={() => void send()}><ArrowUp size={17} /></button>}
      </div>
    </div>
  );
}
