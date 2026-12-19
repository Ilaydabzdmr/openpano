// Bir işlemin (txn) tamamı ya hep kabul edilir ya hiç. Burada hiçbir şey değişmez; yalnız sorulur.

import { Doc, cardLive } from './doc';
import type { Op } from './doc';
import { ID, LIMITS, cardFieldRule, cardSpecs, checkValue, edgeSpec } from './specs';
import { parseStamp } from './stamp';

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e7;

const checkFields = (fields: unknown, rule: (name: string) => ReturnType<typeof cardFieldRule>, forbidNull: string[]): string | null => {
  if (!isObj(fields)) return 'fields must be an object';
  const names = Object.keys(fields);
  if (names.length > 80) return 'too many fields';
  for (const name of names) {
    const r = rule(name);
    if (!r) return `field "${name}" not allowed`;
    const v = fields[name];
    if (name === 'pos') {
      if (!isObj(v) || !isNum(v.x) || !isNum(v.y)) return 'pos must be {x,y} numbers';
    } else if (name === 'size') {
      // h yoksa kartın yüksekliği içeriğe göre (not, başlık gibi).
      if (!isObj(v) || !isNum(v.w) || (v.w as number) <= 0 || (v.h !== undefined && (!isNum(v.h) || (v.h as number) <= 0))) return 'size must be {w, h?} positive numbers';
    } else {
      if (forbidNull.includes(name) && v === null) return `field "${name}" cannot be removed`;
      const err = checkValue(name, r, v);
      if (err) return err;
    }
  }
  return null;
};

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

export type TxnContext = { client: string; now: number };

/** Hata iletisi (op sırası dahil) ya da null. */
export const validateTxn = (doc: Doc, ops: unknown, ctx: TxnContext): string | null => {
  if (!Array.isArray(ops) || ops.length === 0) return 'ops must be a non-empty list';
  if (ops.length > LIMITS.opsPerTxn) return `at most ${LIMITS.opsPerTxn} ops per txn`;

  // Işlem içinde olanlar: henüz uygulanmamış op'ların etkisi.
  const cardKinds = new Map<string, string>();
  const deletedHere = new Set<string>();
  const edgeIds = new Set<string>();
  let newCards = 0;
  let newEdges = 0;

  const liveCard = (id: string) => (deletedHere.has(id) ? false : cardKinds.has(id) || doc.isCardLive(id));
  const kindOf = (id: string) => cardKinds.get(id) ?? doc.cards.get(id)?.kind;

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i] as Op;
    const at = (msg: string) => `op ${i} (${isObj(op) ? String(op.type) : '?'}): ${msg}`;
    if (!isObj(op) || typeof op.type !== 'string') return at('not an op');
    if (typeof op.id !== 'string' || !ID.test(op.id)) return at('bad id');
    const stamp = parseStamp(typeof op.stamp === 'string' ? op.stamp : '');
    if (!stamp) return at('bad stamp');
    if (stamp.node !== ctx.client) return at('stamp node must be the connection client id');
    if (stamp.wall > ctx.now + LIMITS.clockSkewMs) return at('stamp is too far in the future');

    switch (op.type) {
      case 'card.create': {
        if (typeof op.kind !== 'string' || !Object.hasOwn(cardSpecs, op.kind)) return at('unknown kind');
        if (liveCard(op.id)) return at('card already exists');
        const existing = doc.cards.get(op.id);
        if (existing && existing.kind !== op.kind) return at('id was used by another kind');
        const err = checkFields(op.fields, (n) => cardFieldRule(op.kind, n), ['pos', 'size']);
        if (err) return at(err);
        if (!existing) newCards++;
        cardKinds.set(op.id, op.kind);
        deletedHere.delete(op.id);
        break;
      }
      case 'card.set': {
        if (!liveCard(op.id)) return at('card is missing or deleted');
        const kind = kindOf(op.id)!;
        const err = checkFields(op.fields, (n) => cardFieldRule(kind, n), ['pos', 'size']);
        if (err) return at(err);
        break;
      }
      case 'card.delete':
        if (!doc.cards.has(op.id) && !cardKinds.has(op.id)) return at('card is missing');
        deletedHere.add(op.id);
        cardKinds.delete(op.id);
        break;
      case 'edge.create': {
        if (typeof op.from !== 'string' || typeof op.to !== 'string' || !ID.test(op.from) || !ID.test(op.to)) return at('bad endpoint id');
        if (op.from === op.to) return at('edge cannot join a card to itself');
        if (!liveCard(op.from) || !liveCard(op.to)) return at('edge end is missing or deleted');
        const existing = doc.edges.get(op.id);
        if (edgeIds.has(op.id) || (existing && doc.edgeLive(existing))) return at('edge already exists');
        if (existing && (existing.from !== op.from || existing.to !== op.to)) return at('id was used by another edge');
        const err = checkFields(op.fields, (n) => (Object.hasOwn(edgeSpec, n) ? edgeSpec[n] : undefined), []);
        if (err) return at(err);
        if (!existing) newEdges++;
        edgeIds.add(op.id);
        break;
      }
      case 'edge.set': {
        const existing = doc.edges.get(op.id);
        if (!edgeIds.has(op.id) && !(existing && doc.edgeLive(existing))) return at('edge is missing or deleted');
        const err = checkFields(op.fields, (n) => (Object.hasOwn(edgeSpec, n) ? edgeSpec[n] : undefined), []);
        if (err) return at(err);
        break;
      }
      case 'edge.delete':
        if (!doc.edges.has(op.id) && !edgeIds.has(op.id)) return at('edge is missing');
        break;
      case 'card.yupdate': {
        if (!liveCard(op.id) || kindOf(op.id) !== 'note') return at('card is missing or not a note');
        if (!isObj(op.fields)) return at('fields must be an object');
        const entries = Object.entries(op.fields);
        if (entries.length !== 1 || entries[0][0] !== 'text') return at('only the "text" field can be collaborative');
        const upd = entries[0][1];
        if (typeof upd !== 'string' || upd.length === 0 || upd.length > LIMITS.yUpdate || !B64.test(upd)) return at('bad update');
        const cur = doc.cards.get(op.id)?.y?.text ?? [];
        if (cur.length + 1 > LIMITS.yCardCount || cur.reduce((n, u) => n + u.length, 0) + upd.length > LIMITS.yCard) return at('note history is too large');
        break;
      }
      default:
        return at('unknown op type');
    }
  }
  if (doc.cards.size + newCards > LIMITS.cards) return 'board has too many cards';
  if (doc.edges.size + newEdges > LIMITS.edges) return 'board has too many edges';
  return null;
};

export { cardLive };
