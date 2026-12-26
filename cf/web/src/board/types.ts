import type { JSONContent } from '@tiptap/react';
import type { Edge, Node } from '@xyflow/react';

import type { Doc } from '../../../shared/doc';
import type { CursorKind } from '../../../shared/protocol';

// Kart türleri. Ekrandaki adlar kindLabels'tadır (AGENTS.md: kod değeri ile etiket ayrı).
export type CardKind =
  | 'note'
  | 'heading'
  | 'todo'
  | 'link'
  | 'image'
  | 'column'
  | 'board'
  | 'comment'
  | 'table'
  | 'line'
  | 'sketch'
  | 'drawing'
  | 'swatch'
  | 'document'
  | 'audio'
  | 'map'
  | 'video'
  | 'file';

/** Eski kayıtlar: 'plain' | 'blue' | 'red' | 'yellow' | 'green'. Yeniler: '' (varsayılan) ya da #RRGGBB. */
export type CardColor = string;

export type Label = { id: string; name: string; color: string };
export type CommentEntry = {
  id: string;
  authorKey: string;
  authorName: string;
  text: string;
  at: string;
  /** @ ile etiketlenen kişiler (anahtar + o anki adı; metindeki "@Ad" bu adla eşleşir). */
  mentions?: { key: string; name: string }[];
};

/** Her kartta olabilen ortak alanlar (Milanote: Color, Labels, Reactions, Comment, ... menüsü). */
export type CommonData = {
  color: CardColor;
  /** Üst şerit rengi. */
  strip?: string;
  labels?: Label[];
  /** emoji → tepki verenlerin anahtarları. */
  reactions?: Record<string, { key: string; name: string }[]>;
  comments?: CommentEntry[];
  locked?: boolean;
  z?: number;
  caption?: string;
  showCaption?: boolean;
  createdBy?: string;
  createdAt?: string;
};

export type TodoItem = {
  id: string;
  text: string;
  done: boolean;
  due?: string; // YYYY-MM-DD
  dueTime?: string; // HH:MM
  assignee?: { key: string; name: string };
  level?: number;
};

export type NoteData = CommonData & { kind: 'note'; text: string; doc?: JSONContent };
export type HeadingData = CommonData & { kind: 'heading'; text: string; doc?: JSONContent };
export type TodoData = CommonData & { kind: 'todo'; title: string; showTitle?: boolean; items: TodoItem[] };
export type LinkPreview = { title?: string; image?: string; icon?: string; site?: string; description?: string };
export type LinkData = CommonData & {
  kind: 'link';
  url: string;
  title: string;
  preview?: LinkPreview;
  showPreview?: boolean;
  showInfo?: boolean;
};
export type ImageData = CommonData & { kind: 'image'; url: string; caption: string; uploading?: boolean; error?: string };
export type CommentData = CommonData & { kind: 'comment'; thread: CommentEntry[] };

export type CellType = 'auto' | 'number' | 'currency' | 'percent' | 'text' | 'date' | 'checkbox';
export type CellFormat = { type?: CellType; align?: 'left' | 'center' | 'right'; color?: string; bold?: boolean };
export type TableData = CommonData & {
  kind: 'table';
  title?: string;
  showTitle?: boolean;
  cells: string[][];
  formats?: Record<string, CellFormat>;
};

/** `colors`: renkleri karıştırılmış çizgide her noktanın rengi (yoksa tamamı `color`). */
export type Stroke = { color: string; size: number; points: number[]; colors?: string[]; fill?: number[] };
export type SketchData = CommonData & { kind: 'sketch'; strokes: Stroke[] };
export type DrawingData = CommonData & { kind: 'drawing'; strokes: Stroke[] };

export type SwatchData = CommonData & { kind: 'swatch'; hex: string; name: string; display?: 'hex' | 'rgb' };
export type DocumentData = CommonData & { kind: 'document'; title: string; doc?: JSONContent; text?: string };
export type MediaData = { url: string; name: string; uploading?: boolean; error?: string; size?: number; contentType?: string };
export type AudioData = CommonData & MediaData & { kind: 'audio' };
export type VideoData = CommonData & MediaData & { kind: 'video' };
export type FileData = CommonData & MediaData & { kind: 'file' };
export type MapData = CommonData & { kind: 'map'; query: string; lat?: number; lon?: number; zoom?: number; place?: string };

export type LineData = CommonData & {
  kind: 'line';
  /** Uç noktalar, kartın sol üstüne göre. */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Ortadan sapma (eğri). */
  bend: number;
  startArrow?: boolean;
  endArrow?: boolean;
  dashed?: boolean;
  weight?: number;
  label?: string;
};

/** Sütuna girebilen kartlar. */
export type StackableData =
  | NoteData
  | HeadingData
  | TodoData
  | LinkData
  | ImageData
  | CommentData
  | TableData
  | SketchData
  | SwatchData
  | DocumentData
  | AudioData
  | VideoData
  | FileData
  | MapData;
export type ColumnItem = { id: string; data: StackableData };

export type ColumnData = CommonData & { kind: 'column'; title: string; items: ColumnItem[]; collapsed?: boolean };
export type BoardLinkData = CommonData & {
  kind: 'board';
  title: string;
  boardId: string;
  /** Kapak simgesi: "i:<ikon>", "t:<harf>" ya da "e:<emoji>" (boardIcons.ts). */
  icon?: string;
  /** Kapak görseli adresi; varsa simgenin yerine geçer. */
  cover?: string;
};

export type CardData = StackableData | ColumnData | BoardLinkData | LineData | DrawingData;

export type BoardNode = Node<CardData, 'card'>;

export type EdgeStyle = { color?: string; startArrow?: boolean; endArrow?: boolean; dashed?: boolean; weight?: number };
export type BoardEdge = Edge<{ style?: EdgeStyle }>;

export type BoardMeta = { id: string; title: string; parentId: string | null; ownerId?: string | null };

/** `doc` ve `seq`: sunucudan alınan durum; eşitleme bu durumdan devam eder (sync/client.ts). */
export type BoardContent = { meta: BoardMeta; nodes: BoardNode[]; edges: BoardEdge[]; doc: Doc; seq: number };

/** Panoda o an bulunan kişi (Realtime presence). */
export type BoardPeer = { key: string; name: string; avatarUrl?: string };

/** Başka birinin imleci, tuval koordinatında. x/y null: imleç tuvalden çıktı. */
export type BoardCursor = { key: string; name: string; x: number | null; y: number | null; k?: CursorKind };

export const kindLabels: Record<CardKind, string> = {
  note: 'Note',
  heading: 'Heading',
  todo: 'To-do',
  link: 'Link',
  image: 'Image',
  column: 'Column',
  board: 'Board',
  comment: 'Comment',
  table: 'Table',
  line: 'Line',
  sketch: 'Sketch',
  drawing: 'Drawing',
  swatch: 'Color',
  document: 'Document',
  audio: 'Audio',
  map: 'Map',
  video: 'Video',
  file: 'File',
};

const NOT_STACKABLE = new Set<CardKind>(['column', 'board', 'line', 'drawing']);

export const isStackable = (data: CardData): data is StackableData => !NOT_STACKABLE.has(data.kind);
