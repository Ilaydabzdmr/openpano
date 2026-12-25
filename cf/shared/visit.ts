// Ziyaret özeti: bir kişinin bir panodaki tek ziyaretinde yaptıkları commit satırlarından çıkarılır, tek cümle olur.
// Saf fonksiyonlar: Durable Object satırları verir, zamanlama (ziyaretin ne zaman kapandığı) orada.

import type { Op } from './doc';
import { classify } from './cardHistory';

/** Son WebSocket kapandıktan sonra kişi bu süre dönmezse ziyaret biter (yenileme ve kısa kopmalar sayılmaz). */
export const LEAVE_GRACE_MS = 2 * 60 * 1000;
/** Bağlı kalsa bile bu kadar süre yazmayan kişinin ziyareti biter. */
export const IDLE_MS = 30 * 60 * 1000;

const FILE_KINDS = new Set(['file', 'image', 'audio', 'video']);
const DRAW_KINDS = new Set(['drawing', 'sketch']);
const NAMES: Record<string, [string, string]> = {
  note: ['note', 'notes'],
  heading: ['heading', 'headings'],
  todo: ['to-do list', 'to-do lists'],
  link: ['link', 'links'],
  column: ['column', 'columns'],
  board: ['board', 'boards'],
  comment: ['comment', 'comments'],
  table: ['table', 'tables'],
  swatch: ['swatch', 'swatches'],
  document: ['document', 'documents'],
  map: ['map', 'maps'],
};

export type VisitCounts = {
  /** Eklenen kartlar, tür adına göre (çizim ve dosya hariç). */
  added: Record<string, number>;
  /** Çizim yaptı mı (kaç kalem çizgisi olduğu önemsiz: hepsi tek madde). */
  drew: boolean;
  /** Dosya ve görsel yüklemeleri (dosya kartı + proje dosyası). */
  uploaded: number;
  edited: number;
  commented: number;
  deleted: number;
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Op'ları kartlara göre sayar. `kindOf` kartın türünü söyler (op'ta yoksa, örneğin düzenlemede). Kartı sayar, op'u değil. */
export const countVisit = (opLists: Op[][], kindOf: (id: string) => string | undefined, uploadedFiles = 0): VisitCounts => {
  const created = new Map<string, string>(); // bu ziyarette eklenen kart -> tür
  const gone = new Set<string>();
  const edited = new Set<string>();
  const commented = new Set<string>();
  const deleted = new Set<string>();
  let drew = false;
  for (const ops of opLists) {
    for (const op of ops) {
      if (!op || typeof op !== 'object' || typeof op.type !== 'string' || !op.type.startsWith('card.')) continue;
      const id = (op as { id: string }).id;
      if (op.type === 'card.create') {
        created.set(id, op.kind);
        gone.delete(id);
        if (DRAW_KINDS.has(op.kind)) drew = true;
        continue;
      }
      const kind = created.get(id) ?? kindOf(id) ?? '';
      const k = classify(op);
      if (k === 'deleted') {
        if (created.has(id)) gone.add(id);
        else deleted.add(id);
      } else if (DRAW_KINDS.has(kind) && (k === 'edited' || k === 'moved')) {
        if (k === 'edited') drew = true;
      } else if (k === 'edited') edited.add(id);
      else if (k === 'commented') commented.add(id);
    }
  }
  const added: Record<string, number> = {};
  let uploaded = uploadedFiles;
  for (const [id, kind] of created) {
    if (gone.has(id) || DRAW_KINDS.has(kind)) continue;
    if (FILE_KINDS.has(kind)) uploaded++;
    else added[kind] = (added[kind] ?? 0) + 1;
  }
  for (const id of created.keys()) {
    edited.delete(id);
    commented.delete(id);
  }
  return { added, drew, uploaded, edited: edited.size, commented: commented.size, deleted: deleted.size };
};

export const isEmpty = (c: VisitCounts) => !c.drew && c.uploaded === 0 && c.edited === 0 && c.commented === 0 && c.deleted === 0 && Object.keys(c.added).length === 0;

/** "Ali added 3 notes, drew 1 drawing, uploaded 2 files, edited 4 cards on 'Plan'". Boşsa null. */
export const sentence = (who: string, boardTitle: string, c: VisitCounts): string | null => {
  if (isEmpty(c)) return null;
  const parts: string[] = [];
  const added = Object.entries(c.added).map(([kind, n]) => {
    const [one, many] = NAMES[kind] ?? ['card', 'cards'];
    return plural(n, one, many);
  });
  if (added.length) parts.push(`added ${added.join(', ')}`);
  if (c.drew) parts.push('drew 1 drawing');
  if (c.uploaded) parts.push(`uploaded ${plural(c.uploaded, 'file', 'files')}`);
  if (c.edited) parts.push(`edited ${plural(c.edited, 'card', 'cards')}`);
  if (c.commented) parts.push(`commented on ${plural(c.commented, 'card', 'cards')}`);
  if (c.deleted) parts.push(`deleted ${plural(c.deleted, 'card', 'cards')}`);
  return `${who} ${parts.join(', ')} on '${boardTitle}'`;
};

/** Ziyaretin kapanma anı: çıkış varsa çıkıştan 2 dk sonra, yoksa son yazıdan 30 dk sonra. */
export const dueAt = (v: { lastWrite: number; leftAt: number | null }) => (v.leftAt !== null ? v.leftAt + LEAVE_GRACE_MS : v.lastWrite + IDLE_MS);
