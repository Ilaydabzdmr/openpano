// The merge rules, a line-by-line port of server/internal/doc/state.go.
// Both sides are checked against protocol/testdata/merge-vectors.json.
import type { Commit, Op, Stamp, State } from './types';

export const emptyState = (): State => ({ seq: 0, cards: {}, edges: {}, clients: {} });

export const cloneState = (s: State): State => structuredClone(s);

/** Total order: wall, then counter, then client id. */
export const compareStamp = (a: Stamp, b: Stamp): number => {
  if (a.w !== b.w) return a.w < b.w ? -1 : 1;
  if (a.c !== b.c) return a.c < b.c ? -1 : 1;
  if (a.n !== b.n) return a.n < b.n ? -1 : 1;
  return 0;
};

const mergeFields = (dst: Record<string, { v: unknown; s: Stamp }> | undefined, src: Record<string, unknown> | undefined, s: Stamp) => {
  const out = dst ?? {};
  for (const [name, v] of Object.entries(src ?? {})) {
    const cur = out[name];
    if (!cur || compareStamp(cur.s, s) < 0) out[name] = { v, s };
  }
  return out;
};

/** Applies one op in place. Idempotent; a deleted card or edge comes back only through the server's restore ops. */
export const applyOp = (st: State, op: Op): void => {
  switch (op.type) {
    case 'card.create':
      if (st.cards[op.id]) return;
      st.cards[op.id] = { id: op.id, kind: op.kind ?? '', created: op.stamp, fields: mergeFields(undefined, op.fields, op.stamp) };
      return;
    case 'card.set': {
      const c = st.cards[op.id];
      if (c && !c.deleted) c.fields = mergeFields(c.fields, op.fields, op.stamp);
      return;
    }
    case 'card.yupdate': {
      // The text itself lives in a Yjs doc (see BoardClient.yDoc); the state keeps the update list for snapshots.
      const c = st.cards[op.id];
      if (c && !c.deleted) {
        for (const [name, u] of Object.entries(op.fields ?? {})) {
          if (typeof u === 'string') ((c.y ??= {})[name] ??= []).push(u);
        }
      }
      return;
    }
    case 'card.yreset': {
      // Revert and merge replace the whole update list of a field (server-only op).
      const c = st.cards[op.id];
      if (c && !c.deleted) {
        for (const [name, l] of Object.entries(op.fields ?? {})) {
          if (!Array.isArray(l)) continue;
          if (l.length === 0) {
            if (c.y) delete c.y[name];
          } else (c.y ??= {})[name] = l.filter((u): u is string => typeof u === 'string');
        }
      }
      return;
    }
    case 'card.delete': {
      const c = st.cards[op.id];
      if (c && (!c.deleted || compareStamp(c.deleted, op.stamp) < 0) && !(c.revived && compareStamp(op.stamp, c.revived) < 0)) {
        c.deleted = op.stamp;
        delete c.fields;
      }
      return;
    }
    case 'card.restore': {
      const c = st.cards[op.id];
      if (c && c.deleted && compareStamp(c.deleted, op.stamp) < 0) {
        delete c.deleted;
        c.revived = op.stamp;
        c.fields = mergeFields(undefined, op.fields, op.stamp);
      }
      return;
    }
    case 'edge.restore': {
      const e = st.edges[op.id];
      if (e && e.deleted && compareStamp(e.deleted, op.stamp) < 0) {
        delete e.deleted;
        e.revived = op.stamp;
        e.fields = mergeFields(undefined, op.fields, op.stamp);
      }
      return;
    }
    case 'edge.create':
      if (st.edges[op.id]) return;
      st.edges[op.id] = { id: op.id, from: op.from ?? '', to: op.to ?? '', created: op.stamp, fields: mergeFields(undefined, op.fields, op.stamp) };
      return;
    case 'edge.set': {
      const e = st.edges[op.id];
      if (e && !e.deleted) e.fields = mergeFields(e.fields, op.fields, op.stamp);
      return;
    }
    case 'edge.delete': {
      const e = st.edges[op.id];
      if (e && (!e.deleted || compareStamp(e.deleted, op.stamp) < 0) && !(e.revived && compareStamp(op.stamp, e.revived) < 0)) {
        e.deleted = op.stamp;
        delete e.fields;
      }
      return;
    }
  }
};

export const applyCommit = (st: State, c: Commit): void => {
  for (const op of c.ops) applyOp(st, op);
  st.seq = c.seq;
  if (c.client) st.clients[c.client] = { cs: c.cs, seq: c.seq, at: c.at };
};

export const cardAlive = (st: State, id: string): boolean => {
  const c = st.cards[id];
  return !!c && !c.deleted;
};

/** Plain, comparable picture of what the user sees. */
export type View = {
  cards: Record<string, { kind: string; fields: Record<string, unknown> }>;
  edges: Record<string, { from: string; to: string; fields: Record<string, unknown> }>;
};

// null is the server's "unset" value (revert drops fields that did not exist yet).
const values = (f: Record<string, { v: unknown }> | undefined) => Object.fromEntries(Object.entries(f ?? {}).filter(([, x]) => x.v !== null).map(([k, x]) => [k, x.v]));

export const viewOf = (st: State): View => {
  const v: View = { cards: {}, edges: {} };
  for (const c of Object.values(st.cards)) if (!c.deleted) v.cards[c.id] = { kind: c.kind, fields: values(c.fields) };
  for (const e of Object.values(st.edges)) if (!e.deleted && cardAlive(st, e.from) && cardAlive(st, e.to)) v.edges[e.id] = { from: e.from, to: e.to, fields: values(e.fields) };
  return v;
};
