import { memo, useEffect, useRef, useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { randomId } from '../sync/client';
import { useClient } from './context';
import { YNote } from './YNote';
import { TextField } from './TextField';
import { Link, Swatch, BoardLink, Comment, Media } from './kinds';

export type CardData = { kind: string; fields: Record<string, unknown> };
type Item = { id: string; text: string; done: boolean };

const SIDES = [Position.Top, Position.Right, Position.Bottom, Position.Left];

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
      {kind === 'link' && <Link id={id} fields={fields} />}
      {kind === 'swatch' && <Swatch id={id} fields={fields} />}
      {kind === 'boardlink' && <BoardLink id={id} fields={fields} />}
      {kind === 'comment' && <Comment id={id} fields={fields} />}
      {(kind === 'image' || kind === 'audio' || kind === 'video' || kind === 'file') && <Media id={id} kind={kind} fields={fields} />}
    </div>
  );
});
CardNode.displayName = 'CardNode';
