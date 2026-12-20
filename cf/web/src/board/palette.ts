// Kart renkleri. Milanote'taki Color menüsü gibi: açık tonlar, canlı tonlar, saydam ve özel renk.

export const TRANSPARENT = 'transparent';

export const LIGHT_COLORS = [
  { hex: '#E9E9E9', name: 'Gray' },
  { hex: '#C9F1EA', name: 'Turquoise' },
  { hex: '#D4F5CC', name: 'Green' },
  { hex: '#F3DCCB', name: 'Brown' },
  { hex: '#FFF1B8', name: 'Yellow' },
  { hex: '#FFE0C2', name: 'Orange' },
  { hex: '#FFD6D6', name: 'Red' },
  { hex: '#FFD6EE', name: 'Pink' },
  { hex: '#E7D9FF', name: 'Purple' },
  { hex: '#CDEEFF', name: 'Light blue' },
  { hex: '#D6E2FF', name: 'Blue' },
];

export const STRONG_COLORS = [
  { hex: '#8A8A8A', name: 'Dark gray' },
  { hex: '#3CC7B4', name: 'Dark turquoise' },
  { hex: '#5CC94B', name: 'Dark green' },
  { hex: '#C9784E', name: 'Dark brown' },
  { hex: '#FFC93C', name: 'Dark yellow' },
  { hex: '#FF8A3D', name: 'Dark orange' },
  { hex: '#F0504F', name: 'Dark red' },
  { hex: '#F25CB8', name: 'Dark pink' },
  { hex: '#A06CF5', name: 'Dark purple' },
  { hex: '#3FB3F0', name: 'Dark light blue' },
  { hex: '#4C7CF5', name: 'Dark blue' },
  { hex: '#2B2B2B', name: 'Black' },
];

/** Yazı rengi paleti (not içinde). */
export const TEXT_COLORS = ['', '#2F6FE4', '#2E9B3E', '#E07B00', '#D93025', '#8E8E8E'];
export const HIGHLIGHTS = ['#FFF3A3', '#C7EBFF', '#D9F7A1', '#FFD9A3', '#FFD1EC', '#E6E6E6'];

/** Etiket renkleri, sırayla dağıtılır. */
export const LABEL_COLORS = ['#F25CB8', '#4C7CF5', '#5CC94B', '#FF8A3D', '#A06CF5', '#3CC7B4', '#F0504F', '#FFC93C'];

const LEGACY: Record<string, string> = {
  plain: '',
  blue: '#CDEEFF',
  red: '#FFD6D6',
  yellow: '#FFF1B8',
  green: '#D4F5CC',
};

/** Kayıttaki rengi CSS rengine çevirir. '' = varsayılan (beyaz). */
export const resolveColor = (color: string | undefined): string => {
  if (!color) return '';
  if (color in LEGACY) return LEGACY[color];
  return color;
};

const luminance = (hex: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 1;
  const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** Zemin koyuysa beyaz yazı. */
export const isDark = (color: string) => color !== '' && color !== TRANSPARENT && luminance(color) < 0.32;

export const hexToRgb = (hex: string) => {
  const n = parseInt(hex.replace('#', ''), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
};

const NAMED: [string, string][] = [
  ...LIGHT_COLORS.map((c) => [c.hex, c.name] as [string, string]),
  ...STRONG_COLORS.map((c) => [c.hex, c.name] as [string, string]),
  ['#FFFFFF', 'Beyaz'],
  ['#000000', 'Black'],
  ['#4285F4', 'Google mavisi'],
  ['#EA4335', 'Google red'],
  ['#FBBC04', 'Google yellow'],
  ['#34A853', 'Google green'],
  ['#F9AB00', 'Amber'],
];

/** En yakın adlandırılmış renk. */
export const nearestColorName = (hex: string) => {
  const parse = (h: string) => {
    const n = parseInt(h.replace('#', ''), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const [r, g, b] = parse(hex);
  let best = NAMED[0];
  let bestD = Infinity;
  for (const entry of NAMED) {
    const [r2, g2, b2] = parse(entry[0]);
    const d = (r - r2) ** 2 + (g - g2) ** 2 + (b - b2) ** 2;
    if (d < bestD) {
      bestD = d;
      best = entry;
    }
  }
  return best[1];
};
