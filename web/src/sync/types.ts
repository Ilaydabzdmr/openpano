// Wire and state types. They mirror server/internal/doc and protocol/PROTOCOL.md.

export type Stamp = { w: number; c: number; n: string };

export type OpType = 'card.create' | 'card.set' | 'card.delete' | 'edge.create' | 'edge.set' | 'edge.delete' | 'card.restore' | 'edge.restore' | 'card.yupdate' | 'card.yreset';

export type Op = {
  type: OpType;
  id: string;
  stamp: Stamp;
  kind?: string;
  from?: string;
  to?: string;
  fields?: Record<string, unknown>;
};

export type Commit = { seq: number; client: string; cs: number; at: number; ops: Op[] };

export type Field = { v: unknown; s: Stamp };
/** `y`: rich-text fields as the Yjs updates in server order (base64). */
export type Card = { id: string; kind: string; created: Stamp; fields?: Record<string, Field>; deleted?: Stamp; revived?: Stamp; y?: Record<string, string[]> };
export type Edge = { id: string; from: string; to: string; created: Stamp; fields?: Record<string, Field>; deleted?: Stamp; revived?: Stamp };
export type Mark = { cs: number; seq: number; at: number };

export type State = {
  seq: number;
  cards: Record<string, Card>;
  edges: Record<string, Edge>;
  clients: Record<string, Mark>;
};

/** Where this connection stands at the board's door (see protocol/PROTOCOL.md). */
export type DoorState = 'closed' | 'waiting' | 'rejected' | 'open';
export type Role = 'guest' | 'member' | 'owner' | 'admin';
/** Someone waiting outside; `id` is the account id the owner answers with. */
export type Knock = { id: string; name: string; at: number };

export type Peer = { id: string; name: string };

export type ServerMsg =
  | { t: 'sync'; v: number; mode: 'snapshot'; seq: number; you: string; state: State; caps?: string[] }
  | { t: 'sync'; v: number; mode: 'delta'; seq: number; you: string; commits: Commit[] | null; caps?: string[] }
  | { t: 'commit'; commit: Commit }
  | { t: 'reject'; cs: number; reason: string }
  | { t: 'ack'; cs: number; dup: boolean }
  | { t: 'presence'; peers: Peer[] }
  | { t: 'cursor'; id: string; x: number | null; y: number | null }
  | { t: 'door'; state: DoorState; owner?: string; limited?: number }
  | { t: 'role'; role: Role; user: string }
  | { t: 'knocks'; list: Knock[] }
  | { t: 'vc.ok'; rid: string; data?: unknown }
  | { t: 'vc.err'; rid: string; code: string; reason: string }
  | ({ t: 'vc.event' } & VcEvent);

// ---- version control (see protocol/PROTOCOL.md) ----

export type VcCommit = { tree: string; parents: string[] | null; author: string; message: string; time: number; seq: number };
/** A commit with its hash; the commit fields sit next to `hash`. */
export type VcEntry = VcCommit & { hash: string };
export type VcFieldChange = { name: string; old?: unknown; new?: unknown };
export type VcChange = { kind: 'card' | 'edge'; id: string; type: 'added' | 'removed' | 'changed'; fields?: VcFieldChange[] };
export type VcBranch = { name: string; head: string };
/** One unresolved merge conflict; values are the field as each side has it (JSON). */
export type VcConflict = { kind: 'card' | 'edge'; id: string; field?: string; base?: unknown; ours?: unknown; theirs?: unknown };
/** The answer for one conflict: field is empty for delete-versus-change. */
export type VcPick = { kind: 'card' | 'edge'; id: string; field?: string; side: 'ours' | 'theirs' };
export type VcMerge = { merged: boolean; upToDate?: boolean; conflicts?: VcConflict[]; ops: number };
/** Pushed by the server when a commit, revert, merge or branch happens; 'resync' means events may have been missed. */
export type VcEvent = { board: string; kind: 'commit' | 'revert' | 'merge' | 'branch' | 'resync'; branch?: string; head?: string; author?: string; message?: string; time?: number };

/** A failed version command: `code` is one of the protocol error codes, or 'offline' / 'timeout'. */
export class VcError extends Error {
  constructor(readonly code: string, reason: string) {
    super(reason);
  }
}
