import type { Pick } from '../shared/content';

/** Birleştirme isteğindeki alan seçimleri; geçersizse null. */
export const parsePicks = (v: unknown): Pick[] | null => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 2000) return null;
  const out: Pick[] = [];
  for (const p of v) {
    if (!p || typeof p !== 'object') return null;
    const { kind, id, field, side } = p as Record<string, unknown>;
    if ((kind !== 'card' && kind !== 'edge') || typeof id !== 'string' || (side !== 'ours' && side !== 'theirs')) return null;
    out.push({ kind, id, ...(typeof field === 'string' && field ? { field } : {}), side });
  }
  return out;
};
