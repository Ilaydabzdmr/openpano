// WebSocket çerçeveleri (JSON metin). Ayrıntı: protocol/PROTOCOL-CF.md

import type { Commit, DocJSON, Op } from './doc';
import type { ProjectRole } from './roles';

/** İmlecin şekli (uzak imleçte çizilir). Eski istemci göndermezse ok sayılır. */
export type CursorKind = 'arrow' | 'hand' | 'grabbing' | 'text' | 'pen';
export const CURSOR_KINDS: readonly CursorKind[] = ['arrow', 'hand', 'grabbing', 'text', 'pen'];

export const PROTOCOL_VERSION = 1;
/** Alt protokol adı; jeton `bearer.<jwt>` alt protokolüyle gider (URL'ye ve günlüklere sızmasın diye). */
export const SUBPROTOCOL = 'pano.v1';

/** Bağlantının proje rolü (sunucu el sıkışmada okur; istemcinin söylediğine güvenilmez). */
export type Role = ProjectRole;

export type BoardMeta = { id: string; title: string; parentId: string | null; rootId: string; ownerId: string | null; ownerName: string | null };
export type Peer = { key: string; name: string; avatarUrl?: string };
export type Knock = { user: string; name: string; at: number };

/** Canlı çizgi: çizilirken başkalarına giden geçici kalem izi (kaydedilmez). */
export type InkStroke = { color: string; size: number; points: number[]; colors?: string[]; fill?: number[] };

export type ClientMsg =
  | { t: 'hello'; v: number; client: string; since: number | null }
  | { t: 'txn'; cs: number; ops: Op[] }
  | { t: 'cursor'; x: number | null; y: number | null; k?: CursorKind }
  | { t: 'ink'; scope: string; strokes: InkStroke[] }
  | { t: 'knock' }
  | { t: 'cancel' }
  | { t: 'admit'; user: string; role?: 'member' | 'guest' }
  | { t: 'deny'; user: string }
  | { t: 'leave' }
  | { t: 'rename'; title: string }
  | { t: 'owner'; user: string | null };

/** Sürüm olayı: biri commit/revert/merge yaptı ya da dal açtı/sildi. Panel kendini yeniler. */
export type VcEvent = { kind: 'commit' | 'revert' | 'merge' | 'branch' | 'delete'; branch: string; head: string | null; author: string; message: string; time: number };

export type DoorState = 'closed' | 'waiting' | 'rejected' | 'open';

export type ServerMsg =
  | { t: 'sync'; v: number; mode: 'snapshot'; seq: number; you: string; role: Role; board: BoardMeta; state: DocJSON }
  | { t: 'sync'; v: number; mode: 'delta'; seq: number; you: string; role: Role; board: BoardMeta; commits: Commit[] }
  | { t: 'commit'; commit: Commit }
  | { t: 'reject'; cs: number; reason: string }
  | { t: 'ack'; cs: number; dup: true }
  | { t: 'presence'; peers: Peer[] }
  | { t: 'cursor'; key: string; name: string; x: number | null; y: number | null; k?: CursorKind }
  | { t: 'ink'; key: string; name: string; scope: string; strokes: InkStroke[] }
  | { t: 'door'; state: DoorState; board: { id: string; title: string; ownerName: string | null }; limited?: number }
  | { t: 'knocks'; list: Knock[] }
  | { t: 'vc'; event: VcEvent }
  | { t: 'meta'; board: BoardMeta }
  | { t: 'deleted' }
  | { t: 'error'; reason: string };
