import { describe, expect, it } from 'vitest';

import { Doc } from '../shared/doc';
import { cardSpecs } from '../shared/specs';
import { Clock } from '../shared/stamp';
import { validateTxn } from '../shared/validate';
import { defaultData, defaultSize } from '../web/src/board/defaults';
import type { BoardEdge, BoardNode } from '../web/src/board/types';
import { cardToNode, diffOps, docEdges, docNodes } from '../web/src/sync/mapping';

const kinds = Object.keys(cardSpecs).filter((k) => k !== 'board');

describe('her kart turu', () => {
  it.each(kinds)('%s varsayilani sunucu dogrulamasindan gecer ve gidip gelir', (kind) => {
    const data = defaultData(kind as never);
    const node: BoardNode = { id: `n-${kind}`, type: 'card', position: { x: 10.04, y: 20 }, width: defaultSize[kind as never].width, data } as BoardNode;
    const doc = new Doc();
    const clock = new Clock('t');
    const ops = diffOps(doc, [node], [], clock);
    expect(validateTxn(doc, ops, { client: 't', now: Date.now() })).toBeNull();
    ops.forEach((o) => doc.apply(o));
    const back = cardToNode(doc.cards.get(node.id)!);
    expect(back.data).toEqual(data);
    expect(back.position).toEqual({ x: 10, y: 20 });
    expect(diffOps(doc, docNodes(doc), [], clock)).toEqual([]);
  });
});

describe('diffOps', () => {
  const note = (id: string, text: string) => ({ id, type: 'card', position: { x: 0, y: 0 }, width: 260, data: { kind: 'note', color: '', text } }) as BoardNode;
  it('yalniz degisen alani gonderir, silineni siler', () => {
    const doc = new Doc();
    const clock = new Clock('t');
    diffOps(doc, [note('a', 'x'), note('b', 'y')], [], clock).forEach((o) => doc.apply(o));
    const ops = diffOps(doc, [note('a', 'x2')], [], clock);
    expect(ops.map((o) => o.type)).toEqual(['card.set', 'card.delete']);
    expect(ops[0]).toMatchObject({ fields: { 'd.text': 'x2' } });
  });
  it('baglanti yazar, ucu yoksa yazmaz', () => {
    const doc = new Doc();
    const clock = new Clock('t');
    const e = { id: 'e1', source: 'a', target: 'b' } as BoardEdge;
    const ops = diffOps(doc, [note('a', ''), note('b', '')], [e, { id: 'e2', source: 'a', target: 'zz' } as BoardEdge], clock);
    ops.forEach((o) => doc.apply(o));
    expect(docEdges(doc).map((x) => x.id)).toEqual(['e1']);
  });
});
