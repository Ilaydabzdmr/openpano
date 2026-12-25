import type { CursorKind } from '../../../shared/protocol';

// Okunaklı, birbirinden ayrışan imleç renkleri (beyaz tuvalde koyu yazıyla da, beyaz yazıyla da okunur).
const CURSOR_COLORS = ['#1a73e8', '#d93025', '#188038', '#e37400', '#9334e6', '#c5221f', '#007b83', '#b06000'];

/** Aynı kişi her zaman aynı rengi alır. */
export const cursorColor = (key: string) => {
  let hash = 0;
  for (const ch of key) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return CURSOR_COLORS[Math.abs(hash) % CURSOR_COLORS.length];
};

/** Uzak imleçte de, kendi imlecimizde de aynı ok (ucu 1,1 noktasında). */
export const ARROW_PATH = 'M1 1l6.5 17 2.6-7.1L17 8.3z';

/** Şekil -> SVG iç gövdesi (20x20 kutu, renkli dolgu + beyaz kenar). */
export const shapeBody = (kind: CursorKind, color: string): string => {
  const edge = 'stroke="#fff" stroke-width="1.5" stroke-linejoin="round"';
  switch (kind) {
    case 'hand':
      return `<path d="M5.5 10V4.5a1.5 1.5 0 013 0V9m0-5.5a1.5 1.5 0 013 0V9m0-4.5a1.5 1.5 0 013 0V10m0-3a1.5 1.5 0 013 0v5c0 3.5-2 6-5.5 6S7 16 5.5 13.5L3.2 10.2a1.4 1.4 0 012.3-1.4z" fill="${color}" ${edge}/>`;
    case 'grabbing':
      return `<path d="M4 9.5a1.5 1.5 0 013 0V8.5a1.5 1.5 0 013 0V8a1.5 1.5 0 013 0v.5a1.5 1.5 0 013 0V14c0 2.5-1.8 4.5-5 4.5S4 16.5 4 14z" fill="${color}" ${edge}/>`;
    case 'text':
      return `<path d="M6 2h8M6 18h8M10 2v16" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/><path d="M6 2h8M6 18h8M10 2v16" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round"/>`;
    case 'pen':
      return `<path d="M2 18l1.2-4.6L13.8 2.8a1.6 1.6 0 012.2 0l1.2 1.2a1.6 1.6 0 010 2.2L6.6 16.8z" fill="${color}" ${edge}/>`;
    default:
      return `<path d="${ARROW_PATH}" fill="${color}" ${edge}/>`;
  }
};

/** CSS cursor değeri: renkli ok, ucu hotspot; yedek `default`. */
export const arrowCursorCss = (color: string) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="20" viewBox="0 0 18 20">${shapeBody('arrow', color)}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 1 1, default`;
};

/** Fare tuşu basılı değilken imlecin şekli; event.target'tan ucuz hesaplanır. */
export const cursorKindAt = (target: EventTarget | null, opts: { drawMode: boolean; pressed: boolean }): CursorKind => {
  if (opts.drawMode) return 'pen';
  const el = target instanceof Element ? target : null;
  if (!el) return 'arrow';
  if (el.closest('textarea, input, [contenteditable="true"]')) return 'text';
  if (el.closest('.react-flow__handle, .nodrag, button, a, select')) return 'arrow';
  if (el.closest('.react-flow__node')) return opts.pressed ? 'grabbing' : 'hand';
  if (el.closest('.react-flow__pane')) return opts.pressed ? 'grabbing' : 'arrow';
  return 'arrow';
};
