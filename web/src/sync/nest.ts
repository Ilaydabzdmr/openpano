// Reading nesting and tables out of a View; the same rules as server/internal/doc/tree.go.
import type { View } from './doc';

type Cards = View['cards'];

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The live column that holds this card, or '' (a deleted column is not in the view, so its children are on the board). */
export const parentOf = (cards: Cards, id: string): string => {
  const c = cards[id];
  if (!c || c.kind === 'column') return '';
  const p = str(c.fields.parent);
  return p && cards[p]?.kind === 'column' ? p : '';
};

/** Card ids in a column, by `order` key; ties by id, so every client shows the same list. */
export const childrenOf = (cards: Cards, col: string): string[] =>
  Object.keys(cards)
    .filter((id) => parentOf(cards, id) === col)
    .sort((x, y) => {
      const a = str(cards[x].fields.order);
      const b = str(cards[y].fields.order);
      return a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0;
    });

/** Live row ("row") or column ("col") ids of a table in order. */
export const tableAxis = (fields: Record<string, unknown>, axis: 'row' | 'col'): string[] =>
  Object.entries(fields)
    .filter(([name, v]) => name.startsWith(`${axis}.`) && str(v) !== '')
    .map(([name, v]) => ({ id: name.slice(axis.length + 1), key: str(v) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.id < b.id ? -1 : 1))
    .map((x) => x.id);

export const cellText = (fields: Record<string, unknown>, row: string, col: string): string => str(fields[`cell.${row}.${col}`]);
export const cellField = (row: string, col: string): string => `cell.${row}.${col}`;
