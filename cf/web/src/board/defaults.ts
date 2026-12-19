import type { CardData, CardKind } from './types';

const newId = () => crypto.randomUUID();

export const defaultData = (kind: Exclude<CardKind, 'board'>): CardData => {
  const color = '';
  switch (kind) {
    case 'note':
      return { kind, color, text: '' };
    case 'heading':
      return { kind, color: 'transparent', text: '', doc: { type: 'doc', content: [{ type: 'heading', attrs: { level: 1, textAlign: 'center' } }] } };
    case 'todo':
      return { kind, color, title: 'Yapılacaklar', showTitle: false, items: [{ id: newId(), text: '', done: false }] };
    case 'link':
      return { kind, color, url: '', title: '', showPreview: true, showInfo: true };
    case 'image':
      return { kind, color, url: '', caption: '' };
    case 'column':
      return { kind, color, title: 'Yeni sütun', items: [] };
    case 'comment':
      return { kind, color, thread: [] };
    case 'table':
      return { kind, color, cells: [['', '', ''], ['', '', ''], ['', '', '']], formats: {} };
    case 'line':
      return { kind, color: '', x1: 10, y1: 130, x2: 210, y2: 10, bend: 0, endArrow: true, weight: 2 };
    case 'sketch':
      return { kind, color, strokes: [] };
    case 'drawing':
      return { kind, color: 'transparent', strokes: [] };
    case 'swatch': {
      const hex = '#F9AB00';
      return { kind, color, hex, name: 'Turuncu sarı', display: 'hex' };
    }
    case 'document':
      return { kind, color, title: 'Adsız belge', doc: { type: 'doc', content: [{ type: 'paragraph' }] } };
    case 'audio':
      return { kind, color, url: '', name: '' };
    case 'video':
      return { kind, color, url: '', name: '' };
    case 'file':
      return { kind, color, url: '', name: '' };
    case 'map':
      return { kind, color, query: '', zoom: 14 };
  }
};

export const defaultSize: Record<CardKind, { width: number; height?: number }> = {
  note: { width: 260 },
  heading: { width: 340 },
  todo: { width: 280 },
  link: { width: 300 },
  image: { width: 300 },
  column: { width: 300 },
  board: { width: 120 },
  comment: { width: 300 },
  table: { width: 360 },
  line: { width: 220, height: 140 },
  sketch: { width: 300, height: 220 },
  drawing: { width: 200, height: 200 },
  swatch: { width: 160 },
  document: { width: 260 },
  audio: { width: 300 },
  map: { width: 320 },
  video: { width: 360 },
  file: { width: 280 },
};
