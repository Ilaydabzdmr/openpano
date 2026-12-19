// Arayüzün düğüm/kenar nesneleri (React Flow) ile ortak belge (shared/doc.ts) arasındaki çeviri.
// Kart bir alan kümesidir: `pos`, `size` ve verinin her anahtarı için `d.<anahtar>`. Her alan kendi LWW kaydıdır.

import type { Edge, Node } from '@xyflow/react';

import { Doc, cardLive, visibleFields, type CardState, type EdgeState, type Json, type Op } from '../../../shared/doc';
import type { Clock } from '../../../shared/stamp';
import type { BoardEdge, BoardNode, CardData } from '../board/types';

/** Anahtar sırasından bağımsız karşılaştırma için. */
export const stableKey = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableKey).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableKey((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
};

const round = (n: number) => Math.round(n * 10) / 10;

/** Yükleme durumu gibi geçici alanlar kaydedilmez. */
export const stripTransient = (data: CardData): CardData => {
  if (data.kind === 'image' || data.kind === 'audio' || data.kind === 'video' || data.kind === 'file') {
    const { uploading: _u, error: _e, ...rest } = data;
    return rest as CardData;
  }
  if (data.kind === 'column') {
    return { ...data, items: data.items.map((item) => ({ ...item, data: stripTransient(item.data) as typeof item.data })) };
  }
  return data;
};

/** Düğümün alanları. undefined ve null "yok" demektir (belgede de görünmez). */
export const nodeFields = (node: BoardNode): Record<string, Json> => {
  const out: Record<string, Json> = { pos: { x: round(node.position.x), y: round(node.position.y) } };
  if (node.width != null) out.size = node.height != null ? { w: round(node.width), h: round(node.height) } : { w: round(node.width) };
  for (const [k, v] of Object.entries(stripTransient(node.data))) {
    if (k !== 'kind' && v !== undefined && v !== null) out[`d.${k}`] = v;
  }
  return out;
};

export const edgeFields = (edge: BoardEdge): Record<string, Json> => {
  const out: Record<string, Json> = {};
  if (edge.sourceHandle) out.sourceHandle = edge.sourceHandle;
  if (edge.targetHandle) out.targetHandle = edge.targetHandle;
  if (typeof edge.label === 'string' && edge.label) out.label = edge.label;
  const style = edge.data?.style;
  if (style && Object.keys(style).length) out.style = style;
  return out;
};

export const cardToNode = (card: CardState): BoardNode => {
  const f = visibleFields(card);
  const pos = (f.pos as { x: number; y: number } | undefined) ?? { x: 0, y: 0 };
  const size = f.size as { w: number; h?: number } | undefined;
  const data: Record<string, unknown> = { kind: card.kind };
  for (const [k, v] of Object.entries(f)) if (k.startsWith('d.')) data[k.slice(2)] = v;
  return {
    id: card.id,
    type: 'card',
    position: { x: pos.x, y: pos.y },
    ...(size ? { width: size.w, ...(size.h != null ? { height: size.h } : {}) } : {}),
    data: data as CardData,
  } as Node<CardData, 'card'>;
};

export const edgeToEdge = (e: EdgeState): BoardEdge => {
  const f = visibleFields(e);
  return {
    id: e.id,
    source: e.from,
    target: e.to,
    sourceHandle: (f.sourceHandle as string | undefined) ?? null,
    targetHandle: (f.targetHandle as string | undefined) ?? null,
    ...(typeof f.label === 'string' && f.label ? { label: f.label } : {}),
    data: { style: (f.style as object | undefined) ?? {} },
  } as Edge<{ style?: object }> as BoardEdge;
};

export const docNodes = (doc: Doc): BoardNode[] => doc.liveCards().map(cardToNode);
export const docEdges = (doc: Doc): BoardEdge[] => doc.liveEdges().map(edgeToEdge);

const edgeAlive = (e: EdgeState) => e.deleted === null || e.created > e.deleted;

/** Belgenin şu hâli ile ekrandaki hâl arasındaki farkı op listesine çevirir. Sırası: önce yaratmalar, en son silmeler. */
export const diffOps = (doc: Doc, nodes: BoardNode[], edges: BoardEdge[], clock: Clock): Op[] => {
  const creates: Op[] = [];
  const sets: Op[] = [];
  const deletes: Op[] = [];
  const wantNodes = new Set(nodes.map((n) => n.id));

  for (const n of nodes) {
    const want = nodeFields(n);
    const card = doc.cards.get(n.id);
    if (!cardLive(card)) {
      creates.push({ type: 'card.create', id: n.id, kind: n.data.kind, fields: want, stamp: clock.tick() });
      continue;
    }
    const fields = changes(want, visibleFields(card));
    if (fields) sets.push({ type: 'card.set', id: n.id, fields, stamp: clock.tick() });
  }
  for (const card of doc.liveCards()) if (!wantNodes.has(card.id)) deletes.push({ type: 'card.delete', id: card.id, stamp: clock.tick() });

  const wantEdges = new Set<string>();
  for (const e of edges) {
    if (!wantNodes.has(e.source) || !wantNodes.has(e.target)) continue; // ucu olmayan kenar yazılmaz
    wantEdges.add(e.id);
    const want = edgeFields(e);
    const cur = doc.edges.get(e.id);
    if (!cur || !edgeAlive(cur)) {
      creates.push({ type: 'edge.create', id: e.id, from: e.source, to: e.target, fields: want, stamp: clock.tick() });
      continue;
    }
    const fields = changes(want, visibleFields(cur));
    if (fields) sets.push({ type: 'edge.set', id: e.id, fields, stamp: clock.tick() });
  }
  for (const e of doc.edges.values()) {
    if (edgeAlive(e) && !wantEdges.has(e.id)) deletes.unshift({ type: 'edge.delete', id: e.id, stamp: clock.tick() });
  }
  return [...creates, ...sets, ...deletes];
};

/** İstenen alanlarla belgedeki görünen alanların farkı (kalkan alan null); fark yoksa null. */
const changes = (want: Record<string, Json>, have: Record<string, Json>): Record<string, Json> | null => {
  const out: Record<string, Json> = {};
  for (const [k, v] of Object.entries(want)) if (!(k in have) || stableKey(v) !== stableKey(have[k])) out[k] = v;
  for (const k of Object.keys(have)) if (!(k in want)) out[k] = null;
  return Object.keys(out).length ? out : null;
};
