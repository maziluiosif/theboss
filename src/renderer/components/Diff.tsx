import hljs from 'highlight.js/lib/common';
import { memo, useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { parsePatch } from '../lib/patch';
import { languageOf } from '../lib/util';
import type { Comment } from '../store';

const MAX_LINES = 1500;

export const Diff = memo(function Diff({ path, patch, comments, onComment, onRemove }: {
  path: string; patch: string; comments?: Comment[];
  onComment?(line: number, code: string, text: string): void; onRemove?(id: string): void;
}) {
  const lines = useMemo(() => parsePatch(patch), [patch]);
  const [all, setAll] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const language = languageOf(path);
  const shown = all ? lines : lines.slice(0, MAX_LINES);
  const rendered = useMemo(
    () => shown.map((line) => (language && line.kind !== 'hunk' && line.text.length < 2000
      ? hljs.highlight(line.text, { language, ignoreIllegals: true }).value : null)),
    [shown.length, lines, language],
  );
  if (!lines.length) return <div className="diff-empty">No text changes to show</div>;
  return (
    <div className="diff">
      <div className="diff-body">
        {shown.map((line, at) => {
          if (line.kind === 'hunk') return at === 0 && !line.text ? null : <div key={at} className="diff-hunk">⋯ {line.text}</div>;
          const number = line.after ?? line.before ?? 0;
          const notes = comments?.filter((comment) => comment.line === number && (line.kind !== 'del' || comment.code === line.text)) ?? [];
          return (
            <div key={at}>
              <div className={`diff-line ${line.kind}`}>
                <span className="diff-number">
                  {number}
                  {onComment && (
                    <button title="Comment on this line" aria-label={`Comment on line ${number}`} onClick={() => setEditing(at)}><Plus size={12} /></button>
                  )}
                </span>
                <span className="diff-sign">{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}</span>
                {rendered[at] === null ? <code>{line.text}</code> : <code dangerouslySetInnerHTML={{ __html: rendered[at] }} />}
              </div>
              {notes.map((note) => (
                <div key={note.id} className="diff-comment">
                  <span>{note.text}</span>
                  <button className="link" onClick={() => onRemove?.(note.id)}>Remove</button>
                </div>
              ))}
              {editing === at && (
                <CommentBox
                  onCancel={() => setEditing(null)}
                  onSave={(text) => {
                    onComment?.(number, line.text, text);
                    setEditing(null);
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
      {!all && lines.length > MAX_LINES && (
        <button className="link diff-more" onClick={() => setAll(true)}>Show {lines.length - MAX_LINES} more lines</button>
      )}
    </div>
  );
});

function CommentBox({ onSave, onCancel }: { onSave(text: string): void; onCancel(): void }) {
  const [text, setText] = useState('');
  return (
    <div className="diff-comment">
      <textarea
        autoFocus rows={2} value={text} placeholder="What should change here?"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onCancel();
          }
          if (event.key === 'Enter' && !event.shiftKey && text.trim()) {
            event.preventDefault();
            onSave(text.trim());
          }
        }}
      />
      <button className="small" onClick={onCancel}>Cancel</button>
      <button className="small primary" disabled={!text.trim()} onClick={() => onSave(text.trim())}>Add comment</button>
    </div>
  );
}
