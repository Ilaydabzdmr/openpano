// Pano durumu ve birleştirme kuralları. Sunucu (Durable Object) ve tarayıcı AYNI kodu çalıştırır;
// bu yüzden iki taraf aynı op'ları aynı sırada ya da başka sırada görse de aynı duruma varır.
//
// Kurallar:
//  - Her alan ayrı birleşir (LWW, last-writer-wins): damgası büyük olan kazanır.
//  - Kart silme bir mezar taşıdır (tombstone, `deleted` damgası). Kart ancak `created > deleted` ise canlıdır;
//    yani aynı id ile daha yeni damgalı bir `card.create` kartı diriltir (geri al/yinele böyle çalışır).
//  - Bir alan, kartın son `created` damgasından eskiyse görünmez (dirilen kart eski alanları geri getirmez).
//  - Kenar, kendisi canlı ve iki ucu canlıysa görünür (uç silinince kenar türetilmiş olarak kaybolur).

import { cmp, type Stamp } from './stamp';

export type Json = unknown;
export type FieldValue = { v: Json; s: Stamp };
export type Fields = Record<string, FieldValue>;

/** `y`: not metni gibi Yjs ile tutulan alanların güncelleme listesi (base64). Sunucu bunları birleştirmez, yalnız sıralar. */
export type YLists = Record<string, string[]>;
export type CardState = { id: string; kind: string; created: Stamp; deleted: Stamp | null; fields: Fields; y?: YLists };
export type EdgeState = { id: string; from: string; to: string; created: Stamp; deleted: Stamp | null; fields: Fields };

export type Op =
  | { type: 'card.create'; id: string; kind: string; fields: Record<string, Json>; stamp: Stamp }
  | { type: 'card.set'; id: string; fields: Record<string, Json>; stamp: Stamp }
  | { type: 'card.delete'; id: string; stamp: Stamp }
  | { type: 'edge.create'; id: string; from: string; to: string; fields: Record<string, Json>; stamp: Stamp }
  | { type: 'edge.set'; id: string; fields: Record<string, Json>; stamp: Stamp }
  | { type: 'edge.delete'; id: string; stamp: Stamp }
  /** Yjs güncellemesi ekler (liste sonuna). Aynı güncelleme ikinci kez gelirse yok sayılır. */
  | { type: 'card.yupdate'; id: string; fields: Record<string, string>; stamp: Stamp }
  /** Yalnız sunucu üretir (revert/merge): listeyi olduğu gibi değiştirir. İstemci gönderemez. */
  | { type: 'card.yreset'; id: string; fields: Record<string, string[]>; stamp: Stamp };

export type Commit = { seq: number; client: string; user?: string; cs: number; at: number; ops: Op[] };

/** Bir op'un dokunduğu satırlar: depolama katmanı yalnız bunları yazar. */
export type Touch = {
  obj: 'c' | 'e';
  id: string;
  fields: string[];
  row: boolean;
  /** Yjs: `add` listeye eklenen tek güncelleme, `reset` listenin tamamı. */
  y?: { field: string; add?: string; reset?: string[] };
};

export type DocJSON = { cards: Record<string, CardState>; edges: Record<string, EdgeState> };

const newer = (a: Stamp, than: Stamp | null) => than === null || cmp(a, than) > 0;

const mergeFields = (target: Fields, incoming: Record<string, Json>, stamp: Stamp, touched: string[]) => {
  for (const [name, v] of Object.entries(incoming)) {
    const cur = Object.hasOwn(target, name) ? target[name] : undefined;
    if (cur && cmp(stamp, cur.s) <= 0) continue;
    target[name] = { v, s: stamp };
    touched.push(name);
  }
};

export const cardLive = (c: CardState | undefined): c is CardState => !!c && (c.deleted === null || cmp(c.created, c.deleted) > 0);

/** Görünen alanlar: kartın son create'inden eski olanlar ve `null` (kaldırılmış) olanlar sayılmaz. */
export const visibleFields = (obj: { created: Stamp; fields: Fields }): Record<string, Json> => {
  const out: Record<string, Json> = {};
  for (const [name, f] of Object.entries(obj.fields)) {
    if (cmp(f.s, obj.created) >= 0 && f.v !== null && f.v !== undefined) out[name] = f.v;
  }
  return out;
};

export class Doc {
  cards = new Map<string, CardState>();
  edges = new Map<string, EdgeState>();

  static fromJSON(json: DocJSON): Doc {
    const d = new Doc();
    for (const [id, c] of Object.entries(json.cards)) d.cards.set(id, c);
    for (const [id, e] of Object.entries(json.edges)) d.edges.set(id, e);
    return d;
  }

  toJSON(): DocJSON {
    return { cards: Object.fromEntries(this.cards), edges: Object.fromEntries(this.edges) };
  }

  clone(): Doc {
    return Doc.fromJSON(structuredClone(this.toJSON()));
  }

  isCardLive(id: string) {
    return cardLive(this.cards.get(id));
  }

  edgeLive(e: EdgeState) {
    return (e.deleted === null || cmp(e.created, e.deleted) > 0) && this.isCardLive(e.from) && this.isCardLive(e.to);
  }

  liveCards(): CardState[] {
    return [...this.cards.values()].filter(cardLive);
  }

  liveEdges(): EdgeState[] {
    return [...this.edges.values()].filter((e) => this.edgeLive(e));
  }

  /** Op'u uygular. Geçerliliği (yetki, beyaz liste) burada bakılmaz; o sunucunun işidir (validate.ts). */
  apply(op: Op): Touch[] {
    switch (op.type) {
      case 'card.create': {
        let c = this.cards.get(op.id);
        const touched: string[] = [];
        let row = false;
        if (!c) {
          c = { id: op.id, kind: op.kind, created: op.stamp, deleted: null, fields: {} };
          this.cards.set(op.id, c);
          row = true;
        } else if (newer(op.stamp, c.created)) {
          c.created = op.stamp;
          row = true;
        }
        mergeFields(c.fields, op.fields, op.stamp, touched);
        return [{ obj: 'c', id: op.id, fields: touched, row }];
      }
      case 'card.set': {
        const c = this.cards.get(op.id);
        if (!c) return [];
        const touched: string[] = [];
        mergeFields(c.fields, op.fields, op.stamp, touched);
        return touched.length ? [{ obj: 'c', id: op.id, fields: touched, row: false }] : [];
      }
      case 'card.delete': {
        const c = this.cards.get(op.id);
        if (!c || !newer(op.stamp, c.deleted)) return [];
        c.deleted = op.stamp;
        return [{ obj: 'c', id: op.id, fields: [], row: true }];
      }
      case 'card.yupdate': {
        const c = this.cards.get(op.id);
        if (!c || !cardLive(c)) return [];
        const out: Touch[] = [];
        for (const [field, upd] of Object.entries(op.fields)) {
          const y = (c.y ??= {});
          const list = (y[field] ??= []);
          if (list.includes(upd)) continue;
          list.push(upd);
          out.push({ obj: 'c', id: op.id, fields: [], row: false, y: { field, add: upd } });
        }
        return out;
      }
      case 'card.yreset': {
        const c = this.cards.get(op.id);
        if (!c) return [];
        const out: Touch[] = [];
        for (const [field, list] of Object.entries(op.fields)) {
          const y = (c.y ??= {});
          if (list.length) y[field] = [...list];
          else delete y[field];
          out.push({ obj: 'c', id: op.id, fields: [], row: false, y: { field, reset: [...list] } });
        }
        if (c.y && !Object.keys(c.y).length) delete c.y;
        return out;
      }
      case 'edge.create': {
        let e = this.edges.get(op.id);
        const touched: string[] = [];
        let row = false;
        if (!e) {
          e = { id: op.id, from: op.from, to: op.to, created: op.stamp, deleted: null, fields: {} };
          this.edges.set(op.id, e);
          row = true;
        } else if (newer(op.stamp, e.created)) {
          e.created = op.stamp;
          row = true;
        }
        mergeFields(e.fields, op.fields, op.stamp, touched);
        return [{ obj: 'e', id: op.id, fields: touched, row }];
      }
      case 'edge.set': {
        const e = this.edges.get(op.id);
        if (!e) return [];
        const touched: string[] = [];
        mergeFields(e.fields, op.fields, op.stamp, touched);
        return touched.length ? [{ obj: 'e', id: op.id, fields: touched, row: false }] : [];
      }
      case 'edge.delete': {
        const e = this.edges.get(op.id);
        if (!e || !newer(op.stamp, e.deleted)) return [];
        e.deleted = op.stamp;
        return [{ obj: 'e', id: op.id, fields: [], row: true }];
      }
    }
  }
}
