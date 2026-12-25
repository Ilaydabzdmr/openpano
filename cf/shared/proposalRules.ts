// Öneri (proposal) yetki kuralları: saf işlevler. Sunucu uygular, arayüz yalnız düğmeleri gizlemek için okur.
// Kaynak: İlayda'nın onayladığı 8c1 kararları (docs/yol-haritasi.md).
//   öneri açmak editor+, yorum commenter+, review editor+ (yazar kendi önerisine veremez), birleştirme editor+.
//   editor kendi önerisini yalnız editorSelfMerge açıksa birleştirir (maintainer/owner bu kısıtın dışında).
//   açık bir changes_requested birleştirmeyi engeller; protectMain açıksa güncel kafaya (head) onay şart.

import { canEdit, rank, type ProjectRole } from './roles';

export type ReviewState = 'approved' | 'changes_requested';
export type ReviewRec = { reviewerId: string; state: ReviewState; head: string };

export const canOpenProposal = (r: ProjectRole | null | undefined) => canEdit(r);
export const canCommentProposal = (r: ProjectRole | null | undefined) => !!r && rank(r) >= rank('commenter');
export const canReviewProposal = (r: ProjectRole | null | undefined, isAuthor: boolean) => canEdit(r) && !isAuthor;

/** Her gözden geçirenin son kararı (kayıtlar eskiden yeniye sıralı gelir). */
export const latestByReviewer = <T extends { reviewerId: string }>(reviews: T[]): T[] => {
  const m = new Map<string, T>();
  for (const r of reviews) m.set(r.reviewerId, r);
  return [...m.values()];
};

export type Verdict = { ok: true } | { ok: false; status: number; code: string; error: string };

export type MergeCtx = {
  role: ProjectRole | null | undefined;
  isAuthor: boolean;
  editorSelfMerge: boolean;
  protectMain: boolean;
  /** Önerinin şimdiki kafası (commit hash). */
  head: string;
  reviews: ReviewRec[];
};

export const mergeVerdict = (c: MergeCtx): Verdict => {
  if (!canEdit(c.role)) return { ok: false, status: 403, code: 'read_only', error: 'merging needs editor access' };
  if (c.role === 'editor' && c.isAuthor && !c.editorSelfMerge) return { ok: false, status: 403, code: 'self_merge', error: 'you cannot merge your own proposal; the project setting is off' };
  const latest = latestByReviewer(c.reviews);
  if (latest.some((r) => r.state === 'changes_requested' && r.head === c.head)) return { ok: false, status: 409, code: 'changes_requested', error: 'there is an open request for changes' };
  if (c.protectMain && !latest.some((r) => r.state === 'approved' && r.head === c.head)) return { ok: false, status: 409, code: 'needs_approval', error: 'Main is protected: the latest version needs an approval' };
  return { ok: true };
};

/**
 * Eski sürüm kontrolü uçları (vc/commit, vc/revert, vc/merge) öneri kurallarını atlamasın diye:
 * proje korumalıysa ve hedef dal projenin ana dalıysa bu üç uç 409 `use_proposal` döner; öneri açılır.
 * Diğer dallarda ve diğer uçlarda (log, branches, diff, branch) davranış aynen kalır.
 */
export const VC_GUARDED_OPS = ['commit', 'revert', 'merge'] as const;
export const vcMainVerdict = (op: string, target: string, p: { protectMain: boolean; defaultBranch: string }): Verdict =>
  p.protectMain && (VC_GUARDED_OPS as readonly string[]).includes(op) && target === p.defaultBranch
    ? { ok: false, status: 409, code: 'use_proposal', error: 'Main is protected. Open a proposal instead.' }
    : { ok: true };
