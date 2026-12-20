// Proje dosyalarının tür kuralları (sunucu doğrular, arayüz yalnız ön kontrol için kullanır).
// Sunucu istemcinin `Content-Type`'ına güvenmez: türü uzantıdan ve ilk baytlardan (magic) çıkarır; ikisi
// uyuşmazsa yükleme reddedilir. Tasarım: docs/m8-tasarim.md §6 ve docs/dosyalar.md.

/** Satır içi (ProjectDO/BoardDO SQLite) saklanan metin/kod dosyasının üst sınırı. Üstü R2 ister (8c). */
export const MAX_INLINE = 1024 * 1024;
/** Projedeki dosya gövdelerinin toplam kotası (tekilleştirilmiş, geçmiş sürümler dahil). */
export const PROJECT_QUOTA = 200 * 1024 * 1024;
/** Bir dalın çalışma ağacındaki (dolayısıyla tek commit'teki) en çok dosya. */
export const MAX_FILES = 500;
export const MAX_PATH = 200;
export const MAX_SEGMENT = 100;
export const MAX_DEPTH = 12;

const TEXT_EXT = new Set(
  (
    'txt md markdown rst log csv tsv json jsonc json5 yaml yml toml ini cfg conf env xml svg html htm css scss sass less ' +
    'js mjs cjs jsx ts mts cts tsx vue svelte astro py rb go rs java kt kts swift c h cc cpp hpp cs php lua pl r sql sh bash zsh fish ps1 bat ' +
    'dart scala clj ex exs erl hs ml tex bib gradle properties lock gitignore gitattributes editorconfig dockerignore prisma graphql gql proto tf'
  ).split(' '),
);
const TEXT_NAMES = new Set(['makefile', 'dockerfile', 'license', 'readme', 'changelog', 'authors', 'codeowners', 'procfile', 'gemfile', 'rakefile']);

/** Magic'i denetlenen ikili türler (8c'de R2 ile açılır; şimdilik yalnız tanınır ve reddedilir/503). */
const BINARY_EXT: Record<string, Magic> = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', webp: 'webp', pdf: 'pdf' };

export type Magic = 'png' | 'jpeg' | 'gif' | 'webp' | 'pdf' | 'zip' | 'gzip' | 'elf' | 'exe' | 'text' | 'binary';
export type FileKind = 'text' | 'binary';

const extOf = (path: string) => {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const dot = name.lastIndexOf('.');
  return { name, ext: dot > 0 ? name.slice(dot + 1) : dot === 0 ? name.slice(1) : '' };
};

/** Uzantıdan tür: 'text' | 'binary' | null (desteklenmiyor). */
export const kindByPath = (path: string): FileKind | null => {
  const { name, ext } = extOf(path);
  if (TEXT_NAMES.has(name) || TEXT_NAMES.has(name.replace(/\.[^.]*$/, ''))) return 'text';
  if (ext in BINARY_EXT) return 'binary';
  return TEXT_EXT.has(ext) ? 'text' : null;
};

/** Yol geçerli mi? Hata metni ya da null. Başta/sonda eğik çizgi, `..`, `.`, ters eğik çizgi, kontrol karakteri yok. */
export const pathError = (path: unknown): string | null => {
  if (typeof path !== 'string' || !path) return 'path required';
  if (path.length > MAX_PATH) return `path too long (max ${MAX_PATH})`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return 'bad characters in path';
  if (path.startsWith('/') || path.endsWith('/') || path.includes('//')) return 'bad path';
  const parts = path.split('/');
  if (parts.length > MAX_DEPTH) return `path too deep (max ${MAX_DEPTH})`;
  for (const p of parts) {
    if (p === '.' || p === '..' || p.length > MAX_SEGMENT) return 'bad path';
    if (p !== p.trim() || p.endsWith('.')) return 'bad path';
  }
  return null;
};

const starts = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);

/** İlk baytlardan tür. Bilinen ikili imza yoksa: NUL baytı ya da geçersiz UTF-8 ise 'binary', değilse 'text'. */
export const sniff = (b: Uint8Array): Magic => {
  if (starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (starts(b, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (starts(b, [0x47, 0x49, 0x46, 0x38])) return 'gif';
  if (starts(b, [0x52, 0x49, 0x46, 0x46]) && starts(b, [0x57, 0x45, 0x42, 0x50], 8)) return 'webp';
  if (starts(b, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf';
  if (starts(b, [0x50, 0x4b, 0x03, 0x04]) || starts(b, [0x50, 0x4b, 0x05, 0x06])) return 'zip';
  if (starts(b, [0x1f, 0x8b])) return 'gzip';
  if (starts(b, [0x7f, 0x45, 0x4c, 0x46])) return 'elf';
  if (starts(b, [0x4d, 0x5a])) return 'exe';
  return decodeText(b) === null ? 'binary' : 'text';
};

/** Geçerli UTF-8 ve NUL'suz ise metin, değilse null. */
export const decodeText = (b: Uint8Array): string | null => {
  if (b.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return null;
  }
};

export type Checked = { ok: true; kind: 'text'; text: string } | { ok: true; kind: 'binary'; magic: Magic } | { ok: false; status: number; error: string; code: string };
const bad = (status: number, code: string, error: string): Checked => ({ ok: false, status, code, error });

/** Yüklenen baytları yol/uzantıya karşı denetler. Metin dosyası için çözülmüş metni de döndürür. */
export const checkUpload = (path: string, bytes: Uint8Array): Checked => {
  const kind = kindByPath(path);
  if (!kind) return bad(415, 'unsupported_type', 'this file type is not supported');
  const magic = sniff(bytes);
  if (kind === 'binary') {
    const { ext } = extOf(path);
    return magic === BINARY_EXT[ext] ? { ok: true, kind: 'binary', magic } : bad(415, 'type_mismatch', 'file content does not match its extension');
  }
  if (magic !== 'text') return bad(415, 'type_mismatch', 'file content does not match its extension (not text)');
  if (bytes.length > MAX_INLINE) return bad(413, 'too_large', `text/code files can be at most ${MAX_INLINE / 1024 / 1024} MB`);
  return { ok: true, kind: 'text', text: decodeText(bytes) ?? '' };
};

/** Görüntüleyici için kısa tür etiketi (uzantı). */
export const langOf = (path: string) => extOf(path).ext || extOf(path).name;
export const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);
