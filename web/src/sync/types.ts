// Wire and state types. They mirror server/internal/doc and protocol/PROTOCOL.md.

export type Stamp = { w: number; c: number; n: string };

export type OpType = 'card.create' | 'card.set' | 'card.delete' | 'edge.create' | 'edge.set' | 'edge.delete' | 'card.restore' | 'edge.restore';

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
export type Card = { id: string; kind: string; created: Stamp; fields?: Record<string, Field>; deleted?: Stamp; revived?: Stamp };
export type Edge = { id: string; from: string; to: string; created: Stamp; fields?: Record<string, Field>; deleted?: Stamp; revived?: Stamp };
export type Mark = { cs: number; seq: number; at: number };

export type State = {
  seq: number;
  cards: Record<string, Card>;
  edges: Record<string, Edge>;
  clients: Record<string, Mark>;
};

export type Peer = { id: string; name: string };

export type ServerMsg =
  | { t: 'sync'; v: number; mode: 'snapshot'; seq: number; you: string; state: State }
  | { t: 'sync'; v: number; mode: 'delta'; seq: number; you: string; commits: Commit[] | null }
  | { t: 'commit'; commit: Commit }
  | { t: 'reject'; cs: number; reason: string }
  | { t: 'ack'; cs: number; dup: boolean }
  | { t: 'presence'; peers: Peer[] }
  | { t: 'cursor'; id: string; x: number | null; y: number | null };
