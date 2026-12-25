// Bir kartın geçmişi: commits tablosundaki satırlardan "kim ekledi, kim en son değiştirdi" çıkarılır.
// Saf fonksiyon: Durable Object satırları verir, burada sınıflandırılır ve özetlenir.

import type { Op } from './doc';

export type HistoryKind = 'created' | 'restored' | 'edited' | 'moved' | 'commented' | 'reacted' | 'deleted';

/** commits satırının işe yarayan kısmı. `srv` satırlarında `user` kimlik değil addır (geri alma / birleştirme). */
export type HistoryRow = { client: string; user: string; at: number; ops: string };

export type HistoryEvent = { user: string; srv: boolean; kind: HistoryKind; at: number; first: number; count: number };

export type CardHistorySummary = {
  created: HistoryEvent | null;
  edited: HistoryEvent | null;
  moved: HistoryEvent | null;
  /** Yeniden eskiye, art arda aynı kişinin aynı türdeki işleri birleşik. */
  events: HistoryEvent[];
  /** Kartı değiştiren farklı kişi sayısı (taşıma dahil). */
  people: number;
  total: number;
};

const LAYOUT = new Set(['pos', 'size', 'd.z']);
/** Aynı kişinin aynı türdeki işleri bu süre içindeyse tek satır olur. */
export const MERGE_MS = 10 * 60 * 1000;

export const classify = (op: Op): HistoryKind | null => {
  switch (op.type) {
    case 'card.create':
      return 'created';
    case 'card.delete':
      return 'deleted';
    case 'card.yupdate':
    case 'card.yreset':
      return 'edited';
    case 'card.set': {
      const keys = Object.keys(op.fields);
      if (keys.length === 0) return null;
      if (keys.every((k) => LAYOUT.has(k))) return 'moved';
      if (keys.every((k) => k === 'd.reactions')) return 'reacted';
      if (keys.every((k) => k === 'd.comments')) return 'commented';
      return 'edited';
    }
    default:
      return null;
  }
};

export const summarize = (rows: HistoryRow[], cardId: string, limit = 30): CardHistorySummary => {
  const raw: HistoryEvent[] = [];
  let seen = false;
  for (const r of rows) {
    let ops: Op[];
    try {
      ops = JSON.parse(r.ops) as Op[];
    } catch {
      continue;
    }
    if (!Array.isArray(ops)) continue;
    // Bir commit kartı birkaç op'la değiştirebilir: en güçlü tür sayılır (oluşturma > düzenleme > taşıma).
    let kind: HistoryKind | null = null;
    for (const op of ops) {
      if (!op || typeof op !== 'object' || op.id !== cardId || !op.type.startsWith('card.')) continue;
      const k = classify(op);
      if (k && (kind === null || RANK[k] > RANK[kind])) kind = k;
    }
    if (!kind) continue;
    if (kind === 'created') kind = seen ? 'restored' : 'created';
    seen = true;
    raw.push({ user: r.user, srv: r.client === 'srv', kind, at: r.at, first: r.at, count: 1 });
  }

  const merged: HistoryEvent[] = [];
  for (const e of raw) {
    const last = merged[merged.length - 1];
    if (last && last.user === e.user && last.srv === e.srv && last.kind === e.kind && e.kind !== 'created' && e.at - last.at <= MERGE_MS) {
      last.at = e.at;
      last.count += 1;
    } else merged.push({ ...e });
  }

  const latest = (kinds: HistoryKind[]) => {
    for (let i = merged.length - 1; i >= 0; i--) if (kinds.includes(merged[i].kind)) return merged[i];
    return null;
  };
  return {
    created: merged.find((e) => e.kind === 'created') ?? null,
    edited: latest(['edited', 'restored']),
    moved: latest(['moved']),
    events: merged.slice(-limit).reverse(),
    people: new Set(raw.map((e) => `${e.srv ? 'n' : 'u'}:${e.user}`)).size,
    total: raw.length,
  };
};

const RANK: Record<HistoryKind, number> = { created: 6, restored: 5, deleted: 4, edited: 3, commented: 2, reacted: 1, moved: 0 };
