import { useState, useSyncExternalStore } from 'react';
import { randomId } from '../sync/client';
import { viewOf } from '../sync/doc';
import { keyBetween } from '../sync/frac';
import { childrenOf } from '../sync/nest';
import { useClient } from './context';
import { YNote } from './YNote';
import { TextField } from './TextField';
import { Link, Swatch, BoardLink, Comment, Media } from './kinds';
import { Table, Document, MapCard } from './structured';
import { Sketch, Drawing } from './draw';

export type CardData = { kind: string; fields: Record<string, unknown> };

type Item = { id: string; text: string; done: boolean };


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


const CHILD_MIME = 'application/x-pano-card';
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * Put card `child` into column `col` at `index` among the column's other cards: the card gets
 * `parent` and an `order` key between its new neighbours. One card is written, so two people
 * moving cards in the same column never overwrite each other's moves.
 */
export const moveIntoColumn = (client: ReturnType<typeof useClient>, col: string, child: string, index: number) => {
  const cards = viewOf(client.getView()).cards;
  const others = childrenOf(cards, col).filter((id) => id !== child);
  const key = (i: number) => (i >= 0 && i < others.length ? str(cards[others[i]].fields.order) : '');
  const lo = key(index - 1);
  const hi = key(index);
  const order = hi !== '' && lo >= hi ? keyBetween(lo, '') : keyBetween(lo, hi); // tied keys: go to the end of the tie
  client.setFields(child, { parent: col, order });
};

/** Which slot of a column a pointer at clientY points at. */
export const slotAt = (list: Element, clientY: number, skip?: string): number => {
  const items = [...list.querySelectorAll<HTMLElement>(':scope > [data-child]')].filter((el) => el.dataset.child !== skip);
  let i = 0;
  for (const el of items) {
    const r = el.getBoundingClientRect();
    if (clientY < r.top + r.height / 2) break;
    i++;
  }
  return i;
};

const Column = ({ id, fields }: { id: string; fields: Record<string, unknown> }) => {
  const client = useClient();
  useSyncExternalStore(client.subscribeDoc, client.getDocVersion);
  const cards = viewOf(client.getView()).cards;
  const kids = childrenOf(cards, id);
  const collapsed = fields.collapsed === true;
  const [over, setOver] = useState(false);
  const here = (cards[id]?.fields.pos ?? { x: 0, y: 0 }) as { x: number; y: number };
  return (
    <div className="kind column-body">
      <div className="column-head">
        <TextField label="Column title" className="title" value={str(fields.title)} onChange={(v) => client.update(id, { title: v })} onBlur={() => client.flush()} />
        <span className="count" data-testid="column-count">{kids.length}</span>
        <button className="nodrag collapse" aria-label={collapsed ? 'Expand column' : 'Collapse column'} onClick={() => client.setFields(id, { collapsed: !collapsed })}>
          {collapsed ? '+' : '\u2013'}
        </button>
      </div>
      {!collapsed && (
        <div
          className={`column-items nodrag ${over ? 'over' : ''}`}
          data-testid={`column-items-${id}`}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes(CHILD_MIME)) {
              e.preventDefault();
              setOver(true);
            }
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            setOver(false);
            const child = e.dataTransfer.getData(CHILD_MIME);
            if (!child || !cards[child] || child === id) return;
            e.preventDefault();
            e.stopPropagation();
            moveIntoColumn(client, id, child, slotAt(e.currentTarget, e.clientY, child));
          }}
        >
          {kids.length === 0 && <div className="column-empty">Drag cards here</div>}
          {kids.map((k) => (
            <div key={k} className={`stacked ${cards[k].kind}`} data-child={k} data-testid={`child-${k}`}>
              <div className="stacked-actions">
                <span
                  className="grip"
                  draggable
                  title="Drag to reorder or move to another column"
                  aria-label="Move card"
                  onDragStart={(e) => {
                    e.dataTransfer.setData(CHILD_MIME, k);
                    e.dataTransfer.effectAllowed = 'move';
                    const el = e.currentTarget.closest('[data-child]');
                    if (el) e.dataTransfer.setDragImage(el, 10, 10);
                  }}
                >
                  {'\u22ee\u22ee'}
                </span>
                <button className="nodrag" aria-label="Move out of column" title="Back to the board" onClick={() => client.setFields(k, { parent: '', pos: { x: Math.round(here.x) + 300, y: Math.round(here.y) } })}>
                  {'\u2197'}
                </button>
              </div>
              <CardContent id={k} kind={cards[k].kind} fields={cards[k].fields} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

/** What a card shows inside its frame; the same on the board and inside a column. */
export const CardContent = ({ id, kind, fields }: { id: string; kind: string; fields: Record<string, unknown> }) => {
  const client = useClient();
  const text = typeof fields.text === 'string' ? fields.text : '';
  return (
    <>
      {kind === 'note' && client.canYText && <YNote id={id} legacy={text} />}
      {kind === 'note' && !client.canYText && <TextField multiline label="Note text" value={text} onChange={(v) => client.update(id, { text: v })} onBlur={() => client.flush()} />}
      {kind === 'heading' && <TextField label="Heading text" className="heading-input" value={text} onChange={(v) => client.update(id, { text: v })} onBlur={() => client.flush()} />}
      {kind === 'todo' && <Todo id={id} fields={fields} />}
      {kind === 'link' && <Link id={id} fields={fields} />}
      {kind === 'swatch' && <Swatch id={id} fields={fields} />}
      {kind === 'boardlink' && <BoardLink id={id} fields={fields} />}
      {kind === 'comment' && <Comment id={id} fields={fields} />}
      {(kind === 'image' || kind === 'audio' || kind === 'video' || kind === 'file') && <Media id={id} kind={kind} fields={fields} />}
      {kind === 'column' && <Column id={id} fields={fields} />}
      {kind === 'table' && <Table id={id} fields={fields} />}
      {kind === 'document' && <Document id={id} fields={fields} />}
      {kind === 'map' && <MapCard id={id} fields={fields} />}
      {kind === 'sketch' && <Sketch id={id} fields={fields} />}
      {kind === 'drawing' && <Drawing id={id} fields={fields} />}
    </>
  );
};
