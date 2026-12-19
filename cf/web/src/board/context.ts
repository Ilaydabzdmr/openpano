import { createContext, useContext } from 'react';
import type { Editor } from '@tiptap/react';
import type { BoardPeer, CardData, Label } from './types';

/** Bir kart ya da bir sütunun içindeki kart. */
export type Target = { nodeId: string; itemId?: string };
export const targetKey = (t: Target) => (t.itemId ? `${t.nodeId}:${t.itemId}` : t.nodeId);

export type BoardActions = {
  /** Not metni için ortak (Yjs) belge; ortak düzenlenmeyen kartlarda null. */
  getYDoc: (nodeId: string) => import('yjs').Doc | null;
  /** Eski bir notun düz metni Yjs'e tohum olabilir mi. */
  canSeedY: (nodeId: string) => boolean;
  /** Sunucu bir kartın Yjs durumunu sıfırlayınca artar; editörler yeniden kurulur. */
  yEpoch: number;
  me: BoardPeer;
  members: BoardPeer[];
  /** Pano kartına girer. */
  openBoard: (boardId: string) => void;
  /** Sütundaki bir kartı tuvale geri çıkarır. */
  popOutOfColumn: (columnNodeId: string, itemId: string) => void;
  /** Kartı (ve pano kartıysa alt panoyu) siler. */
  removeCard: (nodeId: string) => void;
  /** Görsel/ses/video/dosyayı yükleyip karta bağlar. */
  uploadInto: (target: Target, file: File) => void;
  /** Kartın (ya da sütundaki kartın) verisini değiştirir. */
  patch: (target: Target, patch: Partial<CardData> | ((data: CardData) => Partial<CardData>)) => void;
  getData: (target: Target) => CardData | null;
  /** Alt panolardaki kart sayıları (pano kartının altında "3 kart" yazısı için). */
  boardCounts: Record<string, number>;
  /** Sürüklenen kartın üstünde durduğu sütun. */
  dropTargetId: string | null;
  /** Düzenlenen kart (çift tıklama). */
  editing: string | null;
  setEditing: (key: string | null) => void;
  /** Odaktaki rich text editörü; sol panel buna komut verir. */
  activeEditor: Editor | null;
  setActiveEditor: (editor: Editor | null) => void;
  /** Sütun içinde seçili kart. */
  focusedItem: Target | null;
  setFocusedItem: (target: Target | null) => void;
  /** Yapılacaklar kartında imlecin olduğu madde (Due date / Assign için). */
  todoFocus: { key: string; itemId: string } | null;
  setTodoFocus: (focus: { key: string; itemId: string } | null) => void;
  /** Tabloda seçili hücre. */
  cellFocus: { key: string; r: number; c: number } | null;
  setCellFocus: (focus: { key: string; r: number; c: number } | null) => void;
  /** Panoda kullanılan etiketler. */
  boardLabels: Label[];
  /** Alt panoların sahipleri (null: herkese açık). */
  boardOwners: Record<string, string | null>;
  /** Bu alt panonun sahibini atayabilir miyim (şu anki sahip). */
  canManageBoard: (boardId: string) => boolean;
  setBoardOwner: (boardId: string, ownerId: string | null) => void;
  /** Bu panodaki alt panolar ("Link to board"). */
  childBoards: { id: string; title: string }[];
  openDocument: (target: Target) => void;
  /** Sol panelde bir menüyü açar (ör. kart altındaki yorum rozeti → Comment). */
  openPanel: (name: string) => void;
};

export const BoardActionsContext = createContext<BoardActions | null>(null);

export const useBoardActions = () => {
  const value = useContext(BoardActionsContext);
  if (!value) throw new Error('useBoardActions BoardActionsContext içinde kullanılmalı');
  return value;
};
