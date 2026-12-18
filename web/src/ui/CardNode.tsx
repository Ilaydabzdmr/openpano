import { memo, useEffect, useRef, useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { randomId } from '../sync/client';
import { useClient } from './context';
import { YNote } from './YNote';

export type CardData = { kind: string; fields: Record<string, unknown> };
type Item = { id: string; text: string; done: boolean };

const SIDES = [Position.Top, Position.Right, Position.Bottom, Position.Left];

/**
 * A text control that keeps what you are typing while you are focused, so a
 * remote change to the same field cannot yank the caret away. The whole field
 * is one last-writer-wins value (rich-text merging is a later milestone).
 */
const TextField = ({ value, onChange, onBlur, multiline, label, className }: { value: string; onChange: (v: string) => void; onBlur: () => void; multiline?: boolean; label: string; className?: string }) => {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? value;
  const props = {
    value: shown,
    'aria-label': label,
    className: `nodrag nowheel ${className ?? ''}`,
    onFocus: () => setDraft(value),
    onChange: (e: { target: { value: string } }) => {
      setDraft(e.target.value);
      onChange(e.target.value);
    },
    onBlur: () => {
      setDraft(null);
      onBlur();
    },
  };
  return multiline ? <textarea {...props} rows={4} /> : <input {...props} />;
};

const Todo = ({ id, fields }: { id: string; fields: Record<string, unknown> }) => {
  const client = useClient();
  const items = (Array.isArray(fields.items) ? fields.items : []) as Item[];
  const [draft, setDraft] = useState('');
  const save = (next: Item[]) => client.setFields(id, { items: next });
  return (
    <div className="todo">
      <TextField
        label="To-do title"
        className="title"
        value={typeof fields.title === 'string' ? fields.title : ''}
        onChange={(v) => client.update(id, { title: v })}
        onBlur={() => client.flush()}
      />
      <ul>
        {items.map((it) => (
          <li key={it.id}>
            <input type="checkbox" className="nodrag" aria-label={`Done: ${it.text}`} checked={it.done} onChange={() => save(items.map((x) => (x.id === it.id ? { ...x, done: !x.done } : x)))} />
            <span className={it.done ? 'done' : ''}>{it.text}</span>
            <button className="nodrag x" aria-label={`Remove ${it.text}`} onClick={() => save(items.filter((x) => x.id !== it.id))}>×</button>
          </li>
        ))}
      </ul>
      <input
        className="nodrag add-item"
        aria-label="New to-do item"
        placeholder="Add item, Enter"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && draft.trim()) {
            save([...items, { id: randomId('i'), text: draft.trim(), done: false }]);
            setDraft('');
          }
        }}
      />
    </div>
  );
};

export const CardNode = memo(({ id, data, selected }: NodeProps) => {
  const client = useClient();
  const { kind, fields } = data as CardData;
  const text = typeof fields.text === 'string' ? fields.text : '';
  const ref = useRef<HTMLDivElement>(null);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    // brief highlight when the card first shows up
    setFresh(true);
    const t = setTimeout(() => setFresh(false), 600);
    return () => clearTimeout(t);
  }, []);

  return (
    <div ref={ref} className={`card ${kind} ${selected ? 'selected' : ''} ${fresh ? 'fresh' : ''}`} data-testid={`card-${id}`} data-kind={kind}>
      {SIDES.map((s) => (
        <Handle key={s} id={s} type="source" position={s} className="handle" />
      ))}
      <div className="card-head">{kind}</div>
      {kind === 'note' && client.canYText && <YNote id={id} legacy={text} />}
      {kind === 'note' && !client.canYText && <TextField multiline label="Note text" value={text} onChange={(v) => client.update(id, { text: v })} onBlur={() => client.flush()} />}
      {kind === 'heading' && <TextField label="Heading text" className="heading-input" value={text} onChange={(v) => client.update(id, { text: v })} onBlur={() => client.flush()} />}
      {kind === 'todo' && <Todo id={id} fields={fields} />}
    </div>
  );
});
CardNode.displayName = 'CardNode';
