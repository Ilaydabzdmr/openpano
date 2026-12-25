// Proje rolleri ve yetki kuralları (saf işlevler; hem sunucu hem arayüz kullanır).
// Sıra: owner > maintainer > editor > commenter > viewer. Tablo: docs/m8-tasarim.md §2.

export const ROLES = ['owner', 'maintainer', 'editor', 'commenter', 'viewer'] as const;
export type ProjectRole = (typeof ROLES)[number];

/** Davet linkiyle verilebilen roller (owner linkle verilmez; maintainer linki 8a'da yok). */
export const INVITE_ROLES = ['viewer', 'commenter', 'editor'] as const;
export type InviteRole = (typeof INVITE_ROLES)[number];

const RANK: Record<ProjectRole, number> = { viewer: 1, commenter: 2, editor: 3, maintainer: 4, owner: 5 };

export const isRole = (v: unknown): v is ProjectRole => typeof v === 'string' && v in RANK;
export const isInviteRole = (v: unknown): v is InviteRole => typeof v === 'string' && (INVITE_ROLES as readonly string[]).includes(v);
export const rank = (r: ProjectRole) => RANK[r];

/** Canlı panoyu ve sürüm kontrolünü yazabilir mi (editor ve üstü). */
export const canEdit = (r: ProjectRole | null | undefined) => !!r && RANK[r] >= RANK.editor;
/** Üye ve davet yönetimi (maintainer ve owner). */
export const canManage = (r: ProjectRole | null | undefined) => !!r && RANK[r] >= RANK.maintainer;

/**
 * `actor`, rolü `current` olan birinin rolünü `next` yapabilir mi? Owner'ın rolü değişmez, kimse owner yapılamaz
 * (devir 8a'da yok). Maintainer yalnız kendinden düşük rollüleri, yine kendinden düşük bir role çevirir.
 */
export const canSetRole = (actor: ProjectRole, current: ProjectRole, next: ProjectRole) => {
  if (current === 'owner' || next === 'owner') return false;
  if (actor === 'owner') return true;
  if (actor === 'maintainer') return RANK[current] < RANK.maintainer && RANK[next] < RANK.maintainer;
  return false;
};

/** `actor`, rolü `target` olan üyeyi çıkarabilir mi? Owner çıkarılamaz. */
export const canRemove = (actor: ProjectRole, target: ProjectRole) => {
  if (target === 'owner') return false;
  if (actor === 'owner') return true;
  return actor === 'maintainer' && RANK[target] < RANK.maintainer;
};

/**
 * Açık projede üye olmayanın öneri dalının adı: kişiye özel ve belli. Sunucu yalnız bu adı, yalnız onun
 * kendisine yazdırır; ana dala (main) üye olmayan hiçbir yoldan yazamaz. Dal adı kuralı: en çok 40 karakter.
 */
export const suggestBranch = (userId: string) => `s-${userId.replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 40);
/** Üyelik gerektirmeyen öneri dalı mı (ad biçimi). */
export const isSuggestBranch = (name: string) => /^s-[A-Za-z0-9_-]{1,38}$/.test(name);
