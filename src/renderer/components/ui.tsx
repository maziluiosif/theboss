import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, X } from 'lucide-react';
import type { EngineId } from '@shared/types';

/** Our own small marks for the engines, not their logos. */
export function EngineMark({ engine, size = 14 }: { engine: EngineId; size?: number }) {
  const shapes: Record<EngineId, ReactNode> = {
    claude: <path d="M8 1.5v13M1.5 8h13M3.4 3.4l9.2 9.2M12.6 3.4l-9.2 9.2" strokeWidth="1.8" strokeLinecap="round" />,
    codex: <path d="M8 1.8 13.4 5v6L8 14.2 2.6 11V5L8 1.8Zm-2.2 4.4L8 8l-2.2 1.8" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />,
    antigravity: <path d="M2.5 13.5C5 13 6 3 8 3s3 10 5.5 10.5" strokeWidth="1.8" strokeLinecap="round" />,
  };
  return (
    <svg className={`mark mark-${engine}`} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden>
      {shapes[engine]}
    </svg>
  );
}

export interface MenuItem {
  key: string;
  label: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  selected?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** Starts a new group with this title. */
  section?: ReactNode;
  run(): void;
}

/** A list that opens next to its button. Arrows, Enter and the digits 1 to 9 work in it. */
export function Menu({ items, onClose, align = 'left', up, columns }: {
  items: MenuItem[]; onClose(): void; align?: 'left' | 'right'; up?: boolean;
  /** Puts each section in a column of its own. */
  columns?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const usable = items.filter((item) => !item.disabled);
  const [active, setActive] = useState(Math.max(0, usable.findIndex((item) => item.selected)));
  const latest = useRef({ usable, active, onClose });
  latest.current = { usable, active, onClose };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const state = latest.current;
      const pick = (at: number) => {
        state.onClose();
        state.usable[at]?.run();
      };
      if (event.key === 'Escape') state.onClose();
      else if (event.key === 'ArrowDown') setActive((state.active + 1) % state.usable.length);
      else if (event.key === 'ArrowUp') setActive((state.active - 1 + state.usable.length) % state.usable.length);
      else if (event.key === 'Enter') pick(state.active);
      else if (/^[1-9]$/.test(event.key) && Number(event.key) <= state.usable.length) pick(Number(event.key) - 1);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.parentElement?.contains(event.target as Node)) latest.current.onClose();
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onDown);
    };
  }, []);

  // Keeps the whole menu inside the window: turns it over, or makes it scroll.
  useLayoutEffect(() => {
    const menu = ref.current!;
    const anchor = menu.parentElement!.getBoundingClientRect();
    const above = anchor.top - 14;
    const below = window.innerHeight - anchor.bottom - 14;
    const needed = menu.scrollHeight;
    const goUp = up ? above >= needed || above >= below : below < needed && above > below;
    menu.classList.toggle('up', goUp);
    menu.style.maxHeight = `${Math.min(goUp ? above : below, 560)}px`;
    const { left, right } = menu.getBoundingClientRect();
    if (left < 8) menu.style.translate = `${8 - left}px`;
    else if (right > window.innerWidth - 8) menu.style.translate = `${window.innerWidth - 8 - right}px`;
  }, [up]);

  useLayoutEffect(() => {
    ref.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const groups: MenuItem[][] = [];
  for (const item of items) {
    if (item.section || !groups.length) groups.push([]);
    groups.at(-1)!.push(item);
  }

  return (
    <div ref={ref} className={`menu ${align} ${columns ? 'columns' : ''}`} role="menu">
      {groups.map((group) => (
        <div key={group[0].key} role="group">
          {group[0].section && <div className="menu-section">{group[0].section}</div>}
          {group.map((item) => (
            <button
              key={item.key} role="menuitem" title={typeof item.hint === 'string' ? item.hint : undefined}
              className={`menu-item ${usable[active] === item ? 'active' : ''} ${item.danger ? 'danger' : ''}`}
              disabled={item.disabled}
              onMouseMove={() => setActive(usable.indexOf(item))}
              onClick={() => {
                onClose();
                item.run();
              }}
            >
              {item.icon && <span className="menu-icon">{item.icon}</span>}
              <span className="menu-text">
                <span>{item.label}</span>
                {item.hint && !columns && <small>{item.hint}</small>}
              </span>
              {item.selected && <Check size={14} />}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

export function MenuButton({ items, children, className = '', title, align, up, columns, open: controlled, onOpen, disabled }: {
  items: MenuItem[]; children: ReactNode; className?: string; title: string; align?: 'left' | 'right'; up?: boolean;
  columns?: boolean; open?: boolean; onOpen?(open: boolean): void; disabled?: boolean;
}) {
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const setOpen = onOpen ?? setOwn;
  return (
    <span className="menu-anchor">
      <button type="button" className={className} title={title} aria-label={title} aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
        {children}
      </button>
      {open && <Menu items={items} align={align} up={up} columns={columns} onClose={() => setOpen(false)} />}
    </span>
  );
}

export function Dialog({ title, onClose, children, wide }: { title: string; onClose(): void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className={`dialog ${wide ? 'wide' : ''}`} role="dialog" aria-label={title}>
        <header>
          <h2>{title}</h2>
          <button className="icon" title="Close" aria-label="Close" onClick={onClose}><X size={16} /></button>
        </header>
        {children}
      </div>
    </div>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange(checked: boolean): void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className={`toggle ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}>
      <i />
    </button>
  );
}

/** A ring that shows how full the context window is. */
export function Ring({ value }: { value: number }) {
  const length = 2 * Math.PI * 6;
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" className={`ring ${value > 0.85 ? 'full' : ''}`}>
      <circle cx="8" cy="8" r="6" />
      <circle cx="8" cy="8" r="6" className="ring-value" strokeDasharray={`${length * Math.min(value, 1)} ${length}`} transform="rotate(-90 8 8)" />
    </svg>
  );
}
