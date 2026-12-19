// Kart alanı beyaz listesi (cardSpecs). Sunucu, listede olmayan alanı ya da türü yanlış değeri reddeder.
// Alan adları: `pos`, `size` ve kartın veri nesnesinin her anahtarı için `d.<anahtar>`.
// Her alan kendi LWW kaydıdır; sütun içindeki maddeler (`d.items`) tek alan olarak birleşir.

export type Rule = 'str' | 'bool' | 'num' | 'json' | 'url' | 'id' | 'strokes';

export const COMMON: Record<string, Rule> = {
  color: 'str',
  strip: 'str',
  labels: 'json',
  reactions: 'json',
  comments: 'json',
  locked: 'bool',
  z: 'num',
  caption: 'str',
  showCaption: 'bool',
  createdBy: 'str',
  createdAt: 'str',
};

export const cardSpecs: Record<string, Record<string, Rule>> = {
  note: { text: 'str', doc: 'json' },
  heading: { text: 'str', doc: 'json' },
  todo: { title: 'str', showTitle: 'bool', items: 'json' },
  link: { url: 'url', title: 'str', preview: 'json', showPreview: 'bool', showInfo: 'bool' },
  image: { url: 'url', caption: 'str' },
  column: { title: 'str', items: 'json', collapsed: 'bool' },
  board: { title: 'str', boardId: 'id', icon: 'str', cover: 'url' },
  comment: { thread: 'json' },
  table: { title: 'str', showTitle: 'bool', cells: 'json', formats: 'json' },
  line: { x1: 'num', y1: 'num', x2: 'num', y2: 'num', bend: 'num', startArrow: 'bool', endArrow: 'bool', dashed: 'bool', weight: 'num', label: 'str' },
  sketch: { strokes: 'strokes' },
  drawing: { strokes: 'strokes' },
  swatch: { hex: 'str', name: 'str', display: 'str' },
  document: { title: 'str', doc: 'json', text: 'str' },
  audio: { url: 'url', name: 'str', size: 'num', contentType: 'str' },
  video: { url: 'url', name: 'str', size: 'num', contentType: 'str' },
  file: { url: 'url', name: 'str', size: 'num', contentType: 'str' },
  map: { query: 'str', lat: 'num', lon: 'num', zoom: 'num', place: 'str' },
};

export const edgeSpec: Record<string, Rule> = { sourceHandle: 'str', targetHandle: 'str', label: 'str', style: 'json' };

export const ID = /^[A-Za-z0-9_-]{1,64}$/;

export const LIMITS = {
  opsPerTxn: 500,
  strField: 100_000,
  jsonField: 1_000_000,
  strokesField: 1_500_000,
  urlField: 2048,
  cards: 5000,
  edges: 10_000,
  frame: 4 * 1024 * 1024,
  /** Tek Yjs güncellemesi (base64 karakter) ve bir kartın Yjs listesinin toplamı: DO satır sınırı 2 MB. */
  yUpdate: 1_400_000,
  yCard: 6_000_000,
  yCardCount: 20_000,
  /** Damga duvar saati sunucudan bu kadar ileride olamaz (aksi halde bir istemci her alanı sonsuza dek kilitler). */
  clockSkewMs: 5 * 60 * 1000,
};

/** Karta konabilecek adresler: boş, http(s) ya da bu uygulamanın kendi dosya yolu. Başka şema (javascript:, data:) yok. */
export const isSafeUrl = (v: string) => {
  if (v === '') return true;
  if (v.length > LIMITS.urlField) return false;
  if (v.startsWith('/api/files/') && !v.includes('..')) return true;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
};

const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e7;
const jsonSize = (v: unknown) => JSON.stringify(v)?.length ?? 0;

/** null her alanda "kaldırıldı" demektir. Dönüş: hata iletisi ya da null. */
export const checkValue = (name: string, rule: Rule, v: unknown): string | null => {
  if (v === null) return null;
  switch (rule) {
    case 'str':
      return typeof v === 'string' && v.length <= LIMITS.strField ? null : `field "${name}" must be a string up to ${LIMITS.strField}`;
    case 'bool':
      return typeof v === 'boolean' ? null : `field "${name}" must be a boolean`;
    case 'num':
      return isNum(v) ? null : `field "${name}" must be a finite number`;
    case 'id':
      return typeof v === 'string' && ID.test(v) ? null : `field "${name}" must be an id`;
    case 'url':
      return typeof v === 'string' && isSafeUrl(v) ? null : `field "${name}" must be empty, http(s) or /api/files/...`;
    case 'json':
      return jsonSize(v) <= LIMITS.jsonField ? null : `field "${name}" is too large`;
    case 'strokes':
      return Array.isArray(v) && jsonSize(v) <= LIMITS.strokesField ? null : `field "${name}" must be a list up to ${LIMITS.strokesField} bytes`;
  }
};

/** Bir kart türü için alanın kuralı; beyaz listede yoksa undefined. */
export const cardFieldRule = (kind: string, field: string): Rule | undefined => {
  const spec = cardSpecs[kind];
  if (!spec) return undefined;
  if (field === 'pos' || field === 'size') return 'json';
  if (!field.startsWith('d.')) return undefined;
  const key = field.slice(2);
  if (Object.hasOwn(spec, key)) return spec[key];
  if (Object.hasOwn(COMMON, key)) return COMMON[key];
  return undefined;
};
