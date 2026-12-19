// Sürüm kontrolünün saf (depolamasız) çekirdeği: bir panonun içeriği (Content), iki içerik arası fark (diff),
// bir içeriğe dönmek için gereken op'lar (reconcile) ve üç yönlü birleştirme (merge3).
// Sunucu (Durable Object) ve testler aynı kodu kullanır; hiçbir yerde saat, rastgelelik ya da G/Ç yok.

import { Doc, cardLive, visibleFields } from './doc';
import type { Fields, Json, Op, YLists } from './doc';
import { cmp, makeStamp, parseStamp, type Stamp } from './stamp';

export type CardC = { kind: string; fields: Fields; y?: YLists };
export type EdgeC = { from: string; to: string; fields: Fields };
/** Bir commit'in gösterdiği pano: yalnız canlı nesneler + mezar taşı damgaları (lww "silme mi değişiklik mi" kararı için). */
export type Content = {
  cards: Record<string, CardC>;
  edges: Record<string, EdgeC>;
  dead: { cards: Record<string, Stamp>; edges: Record<string, Stamp> };
};

export const emptyContent = (): Content => ({ cards: {}, edges: {}, dead: { cards: {}, edges: {} } });

/** Anahtarları sıralı JSON: aynı içerik her zaman aynı bayt dizisi, dolayısıyla aynı hash. */
export const canon = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
};

const same = (a: unknown, b: unknown) => canon(a) === canon(b);

const liveFields = (o: { created: Stamp; fields: Fields }): Fields => {
  const vis = visibleFields(o);
  const out: Fields = {};
  for (const name of Object.keys(vis)) out[name] = o.fields[name];
  return out;
};

const ownLive = (o: { created: Stamp; deleted: Stamp | null }) => o.deleted === null || cmp(o.created, o.deleted) > 0;

export const contentOf = (doc: Doc): Content => {
  const c = emptyContent();
  for (const card of doc.cards.values()) {
    if (cardLive(card)) {
      const y = card.y && Object.keys(card.y).length ? structuredClone(card.y) : undefined;
      c.cards[card.id] = { kind: card.kind, fields: liveFields(card), ...(y ? { y } : {}) };
    } else {
      const d = (card as { deleted: Stamp | null }).deleted;
      if (d) c.dead.cards[(card as { id: string }).id] = d;
    }
  }
  for (const e of doc.edges.values()) {
    if (ownLive(e)) {
      if (doc.edgeLive(e)) c.edges[e.id] = { from: e.from, to: e.to, fields: liveFields(e) };
    } else if (e.deleted) c.dead.edges[e.id] = e.deleted;
  }
  return c;
};

/** Sunucunun kendi op'larının damgası: belgedeki her damgadan büyük, saatten geri kalmaz. */
export const SERVER_NODE = 'srv';
export const nextServerStamp = (doc: Doc, now: number): Stamp => {
  let max: Stamp = makeStamp(0, 0, SERVER_NODE);
  const see = (s: Stamp | null) => {
    if (s && s > max) max = s;
  };
  for (const o of [...doc.cards.values(), ...doc.edges.values()]) {
    see(o.created);
    see(o.deleted);
    for (const f of Object.values(o.fields)) see(f.s);
  }
  const p = parseStamp(max);
  const wall = Math.max(now, p?.wall ?? 0);
  return makeStamp(wall, p && wall === p.wall ? p.counter + 1 : 0, SERVER_NODE);
};

/** Yjs güncelleme listelerinin birleşimi: önce `a`, sonra `b`'de olup `a`'da olmayanlar. */
export const unionUpdates = (a: string[] = [], b: string[] = []): string[] => {
  const seen = new Set(a);
  const out = [...a];
  for (const u of b) if (!seen.has(u)) (seen.add(u), out.push(u));
  return out;
};

const values = (f: Fields) => Object.fromEntries(Object.entries(f).map(([k, x]) => [k, x.v]));

// ---------------------------------------------------------------- diff

export type FieldDiff = { field: string; from: Json; to: Json };
export type DiffEntry = {
  type: 'added' | 'removed' | 'changed';
  kind: 'card' | 'edge';
  id: string;
  cardKind?: string;
  fields: FieldDiff[];
};

const fieldDiffs = (a: Fields, b: Fields, ay?: YLists, by?: YLists): FieldDiff[] => {
  const out: FieldDiff[] = [];
  for (const name of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    const x = a[name]?.v ?? null;
    const y = b[name]?.v ?? null;
    if (!same(x, y)) out.push({ field: name, from: x, to: y });
  }
  for (const name of [...new Set([...Object.keys(ay ?? {}), ...Object.keys(by ?? {})])].sort()) {
    const x = ay?.[name] ?? [];
    const y = by?.[name] ?? [];
    if (!same(x, y)) out.push({ field: `y.${name}`, from: `${x.length} güncelleme`, to: `${y.length} güncelleme` });
  }
  return out;
};

export const diffContent = (a: Content, b: Content, cap = 500): { entries: DiffEntry[]; truncated: boolean } => {
  const entries: DiffEntry[] = [];
  const walk = <T extends CardC | EdgeC>(kind: 'card' | 'edge', x: Record<string, T>, y: Record<string, T>) => {
    for (const id of [...new Set([...Object.keys(x), ...Object.keys(y)])].sort()) {
      const p = x[id];
      const q = y[id];
      const ck = kind === 'card' ? ((q ?? p) as CardC).kind : undefined;
      if (!p) entries.push({ type: 'added', kind, id, cardKind: ck, fields: fieldDiffs({}, q.fields, undefined, (q as CardC).y) });
      else if (!q) entries.push({ type: 'removed', kind, id, cardKind: ck, fields: fieldDiffs(p.fields, {}, (p as CardC).y) });
      else {
        const f = fieldDiffs(p.fields, q.fields, (p as CardC).y, (q as CardC).y);
        if (f.length) entries.push({ type: 'changed', kind, id, cardKind: ck, fields: f });
      }
    }
  };
  walk('card', a.cards, b.cards);
  walk('edge', a.edges, b.edges);
  return { entries: entries.slice(0, cap), truncated: entries.length > cap };
};

// ---------------------------------------------------------------- reconcile

/** `doc`'u `target` içeriğine getirecek op'lar; hepsi tek `stamp` taşır. Revert ve merge bunu kullanır. */
export const reconcile = (doc: Doc, target: Content, stamp: Stamp): Op[] => {
  const ops: Op[] = [];
  const yops: Op[] = [];
  const later: Op[] = [];

  for (const [id, t] of Object.entries(target.cards)) {
    const cur = doc.cards.get(id);
    const tv = values(t.fields);
    if (!cardLive(cur)) {
      ops.push({ type: 'card.create', id, kind: t.kind, fields: tv, stamp });
    } else {
      const have = visibleFields(cur);
      const set: Record<string, Json> = {};
      for (const [k, v] of Object.entries(tv)) if (!same(have[k], v)) set[k] = v;
      for (const k of Object.keys(have)) if (!(k in tv)) set[k] = null;
      if (Object.keys(set).length) ops.push({ type: 'card.set', id, fields: set, stamp });
    }
    const curY = cur?.y ?? {};
    const reset: Record<string, string[]> = {};
    for (const name of new Set([...Object.keys(curY), ...Object.keys(t.y ?? {})])) {
      const want = t.y?.[name] ?? [];
      if (!same(curY[name] ?? [], want)) reset[name] = want;
    }
    if (Object.keys(reset).length) yops.push({ type: 'card.yreset', id, fields: reset, stamp });
  }
  for (const card of doc.cards.values()) {
    if (cardLive(card) && !(card.id in target.cards)) later.push({ type: 'card.delete', id: card.id, stamp });
  }

  for (const [id, t] of Object.entries(target.edges)) {
    const cur = doc.edges.get(id);
    const tv = values(t.fields);
    if (!cur || !ownLive(cur)) {
      ops.push({ type: 'edge.create', id, from: t.from, to: t.to, fields: tv, stamp });
    } else {
      const have = visibleFields(cur);
      const set: Record<string, Json> = {};
      for (const [k, v] of Object.entries(tv)) if (!same(have[k], v)) set[k] = v;
      for (const k of Object.keys(have)) if (!(k in tv)) set[k] = null;
      if (Object.keys(set).length) ops.push({ type: 'edge.set', id, fields: set, stamp });
    }
  }
  for (const e of doc.edges.values()) {
    if (ownLive(e) && doc.edgeLive(e) && !(e.id in target.edges)) later.push({ type: 'edge.delete', id: e.id, stamp });
  }
  return [...ops, ...yops, ...later];
};

// ---------------------------------------------------------------- merge3

export type Strategy = 'ours' | 'theirs' | 'lww';
export type Pick = { kind: 'card' | 'edge'; id: string; field?: string; side: 'ours' | 'theirs' };
export type Conflict = {
  kind: 'card' | 'edge';
  id: string;
  cardKind?: string;
  /** Boş: biri sildi, öteki değiştirdi. */
  field: string;
  ours: Json;
  theirs: Json;
};

type Obj = { kind?: string; from?: string; to?: string; fields: Fields; y?: YLists };

const MIRROR = ['d.doc', 'd.text'];

export const merge3 = (base: Content, ours: Content, theirs: Content, strategy?: Strategy, picks: Pick[] = []): { content: Content; conflicts: Conflict[] } => {
  const out = emptyContent();
  const conflicts: Conflict[] = [];
  out.dead.cards = { ...theirs.dead.cards, ...ours.dead.cards };
  out.dead.edges = { ...theirs.dead.edges, ...ours.dead.edges };

  const pickFor = (kind: 'card' | 'edge', id: string, field: string) => picks.find((p) => p.kind === kind && p.id === id && (p.field ?? '') === field)?.side;
  const maxStampOf = (o: Obj) => Object.values(o.fields).reduce<Stamp>((m, f) => (f.s > m ? f.s : m), '');

  const mergeKind = <T extends Obj>(kind: 'card' | 'edge', b: Record<string, T>, o: Record<string, T>, t: Record<string, T>, put: (id: string, v: T) => void) => {
    const deadO = kind === 'card' ? ours.dead.cards : ours.dead.edges;
    const deadT = kind === 'card' ? theirs.dead.cards : theirs.dead.edges;
    for (const id of new Set([...Object.keys(b), ...Object.keys(o), ...Object.keys(t)])) {
      const bb = b[id];
      const oo = o[id];
      const tt = t[id];
      const eq = (x?: T, y?: T) => (!x && !y) || (!!x && !!y && same([x.kind, x.from, x.to, values(x.fields), x.y], [y.kind, y.from, y.to, values(y.fields), y.y]));
      if (eq(oo, tt)) {
        if (oo) put(id, oo);
        continue;
      }
      if (eq(bb, oo)) {
        if (tt) put(id, tt);
        continue;
      }
      if (eq(bb, tt)) {
        if (oo) put(id, oo);
        continue;
      }
      const cardKind = kind === 'card' ? (oo ?? tt ?? bb)?.kind : undefined;
      if (!oo || !tt) {
        // Biri sildi, öteki değiştirdi.
        const keep = (oo ?? tt)!;
        const deleteStamp = (!oo ? deadO[id] : deadT[id]) ?? '';
        let side = pickFor(kind, id, '');
        if (!side && strategy) side = strategy === 'lww' ? (deleteStamp > maxStampOf(keep) ? (!oo ? 'ours' : 'theirs') : !oo ? 'theirs' : 'ours') : strategy;
        if (!side) {
          conflicts.push({ kind, id, cardKind, field: '', ours: oo ? 'değişti' : 'silindi', theirs: tt ? 'değişti' : 'silindi' });
          continue;
        }
        if ((side === 'ours' ? oo : tt)) put(id, keep);
        continue;
      }
      // İkisi de değiştirdi: alan alan.
      const res: Obj = { kind: oo.kind, from: oo.from, to: oo.to, fields: {} };
      const yOn = !!(oo.y || tt.y || bb?.y);
      const names = new Set([...Object.keys(oo.fields), ...Object.keys(tt.fields), ...Object.keys(bb?.fields ?? {})]);
      // Yjs'li notta d.doc / d.text yalnız aynadır; gerçek metin Yjs'tedir ve birleşimle korunur.
      const yOursChanged = !same(oo.y ?? {}, bb?.y ?? {});
      const yTheirsChanged = !same(tt.y ?? {}, bb?.y ?? {});
      for (const name of names) {
        const ov = oo.fields[name];
        const tv = tt.fields[name];
        const bv = bb?.fields[name];
        let take: 'o' | 't' | 'conflict';
        if (yOn && MIRROR.includes(name)) take = yTheirsChanged && !yOursChanged ? 't' : 'o';
        else if (same(ov?.v, tv?.v)) take = 'o';
        else if (same(bv?.v, ov?.v)) take = 't';
        else if (same(bv?.v, tv?.v)) take = 'o';
        else {
          const side = pickFor(kind, id, name) ?? (strategy === 'lww' ? ((tv?.s ?? '') > (ov?.s ?? '') ? 'theirs' : 'ours') : strategy);
          if (side) take = side === 'ours' ? 'o' : 't';
          else {
            conflicts.push({ kind, id, cardKind, field: name, ours: ov?.v ?? null, theirs: tv?.v ?? null });
            take = 'conflict';
          }
        }
        if (take === 'conflict') continue;
        const f = take === 'o' ? ov : tv;
        if (f) res.fields[name] = f;
      }
      if (yOn) {
        const ynames = new Set([...Object.keys(oo.y ?? {}), ...Object.keys(tt.y ?? {})]);
        const y: YLists = {};
        for (const n of ynames) y[n] = unionUpdates(oo.y?.[n], tt.y?.[n]);
        if (Object.keys(y).length) res.y = y;
      }
      put(id, res as T);
    }
  };

  mergeKind('card', base.cards, ours.cards, theirs.cards, (id, v) => {
    out.cards[id] = v as CardC;
  });
  mergeKind('edge', base.edges, ours.edges, theirs.edges, (id, v) => {
    out.edges[id] = v as EdgeC;
  });
  // Bir nesne canlıysa mezar taşı kaydı gereksiz.
  for (const id of Object.keys(out.cards)) delete out.dead.cards[id];
  for (const id of Object.keys(out.edges)) delete out.dead.edges[id];
  return { content: out, conflicts };
};
