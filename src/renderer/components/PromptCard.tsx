import { useState } from 'react';
import { PERMISSION_MODES, type PermissionMode, type Prompt, type PromptAnswer, type Question } from '@shared/types';
import { shortPath } from '../lib/util';
import { Diff } from './Diff';

/** What the agent waits for: a permission, answers, or a decision about its plan. */
export function PromptCard({ prompt, cwd, onAnswer }: { prompt: Prompt; cwd: string; onAnswer(answer: PromptAnswer): void }) {
  if (prompt.kind === 'permission') return <Permission prompt={prompt} cwd={cwd} onAnswer={onAnswer} />;
  if (prompt.kind === 'question') return <Questions questions={prompt.questions} onAnswer={onAnswer} />;
  return <PlanDecision onAnswer={onAnswer} />;
}

function Permission({ prompt, cwd, onAnswer }: { prompt: Extract<Prompt, { kind: 'permission' }>; cwd: string; onAnswer(answer: PromptAnswer): void }) {
  const [note, setNote] = useState('');
  const deny = prompt.options.find((option) => option.tone === 'deny');
  return (
    <section className="prompt" aria-label="Permission request">
      <h3>{prompt.title}</h3>
      {prompt.reason && <p>{prompt.reason}</p>}
      {prompt.detail && <pre className="command">{prompt.detail}</pre>}
      {prompt.diffs?.map((diff) => (
        <div key={diff.path} className="prompt-diff"><header>{shortPath(diff.path, cwd)}</header><Diff path={diff.path} patch={diff.patch} /></div>
      ))}
      <div className="prompt-actions">
        <input
          value={note} placeholder="Or say what to do instead" aria-label="Reason for denying" onChange={(event) => setNote(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && note.trim() && deny) onAnswer({ kind: 'permission', option: deny.id, note: note.trim() });
          }}
        />
        {[...prompt.options].reverse().map((option) => (
          <button
            key={option.id} className={option.tone === 'allow' ? 'primary' : ''}
            onClick={() => onAnswer({ kind: 'permission', option: option.id, note: option.tone === 'deny' && note.trim() ? note.trim() : undefined })}
          >{option.label}</button>
        ))}
      </div>
    </section>
  );
}

function Questions({ questions, onAnswer }: { questions: Question[]; onAnswer(answer: PromptAnswer): void }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const answers = Object.fromEntries(questions.map((question) => {
    const own = other[question.id]?.trim();
    return [question.id, [...(picked[question.id] ?? []), ...(own ? [own] : [])]];
  }));
  const complete = questions.every((question) => answers[question.id].length > 0);
  const toggle = (question: Question, label: string) => {
    const now = picked[question.id] ?? [];
    const next = question.multi ? (now.includes(label) ? now.filter((entry) => entry !== label) : [...now, label]) : [label];
    setPicked({ ...picked, [question.id]: next });
    if (!question.multi) setOther({ ...other, [question.id]: '' });
  };
  return (
    <section className="prompt" aria-label="Question">
      {questions.map((question) => (
        <div key={question.id} className="question">
          {question.header && <span className="tag">{question.header}</span>}
          <h3>{question.question}</h3>
          {question.options.map((option) => {
            const on = picked[question.id]?.includes(option.label) ?? false;
            return (
              <button key={option.label} className={`option ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => toggle(question, option.label)}>
                <i className={question.multi ? 'box' : ''} />
                <span>{option.label}{option.description && <small>{option.description}</small>}</span>
              </button>
            );
          })}
          {question.allowOther && (
            <input
              type={question.secret ? 'password' : 'text'} value={other[question.id] ?? ''} aria-label={`Your own answer to: ${question.question}`}
              placeholder={question.options.length ? 'Something else…' : 'Your answer'}
              onChange={(event) => {
                setOther({ ...other, [question.id]: event.target.value });
                if (!question.multi) setPicked({ ...picked, [question.id]: [] });
              }}
            />
          )}
        </div>
      ))}
      <div className="prompt-actions">
        <span className="spacer" />
        <button onClick={() => onAnswer({ kind: 'question', answers: null })}>Skip</button>
        <button className="primary" disabled={!complete} onClick={() => onAnswer({ kind: 'question', answers })}>Send answers</button>
      </div>
    </section>
  );
}

function PlanDecision({ onAnswer }: { onAnswer(answer: PromptAnswer): void }) {
  const [note, setNote] = useState('');
  const approve = (mode: PermissionMode) => onAnswer({ kind: 'plan', approve: true, mode });
  const name = (mode: PermissionMode) => PERMISSION_MODES.find((entry) => entry.id === mode)!.name.toLowerCase();
  return (
    <section className="prompt" aria-label="Plan approval">
      <h3>Go ahead with this plan?</h3>
      <div className="prompt-actions">
        <input
          value={note} placeholder="Or say what to change" aria-label="What to change in the plan" onChange={(event) => setNote(event.target.value)}
          onKeyDown={(event) => event.key === 'Enter' && note.trim() && onAnswer({ kind: 'plan', approve: false, note: note.trim() })}
        />
        <button onClick={() => onAnswer({ kind: 'plan', approve: false, note: note.trim() || undefined })}>Keep planning</button>
        <button title={`Continue with “${name('ask')}”`} onClick={() => approve('ask')}>Approve, ask for edits</button>
        <button className="primary" title={`Continue with “${name('acceptEdits')}”`} onClick={() => approve('acceptEdits')}>Approve and accept edits</button>
      </div>
    </section>
  );
}
