import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import type { CursorKind, InkStroke, VcEvent } from '../../../../shared/protocol';
import type { Op } from '../../../../shared/doc';
import { getToken } from '../../auth';
import { BoardClient } from '../../sync/client';
import { cardToNode, diffOps, docEdges, docNodes, stableKey } from '../../sync/mapping';
import type { BoardContent, BoardCursor, BoardEdge, BoardMeta, BoardNode, BoardPeer } from '../types';

/** İmleç en fazla bu aralıkla gönderilir (~8/sn). */
const CURSOR_INTERVAL_MS = 120;
/** Bu kadar süre kıpırdamayan imleç gizlenir. */
const CURSOR_IDLE_MS = 30_000;

type RemoteCursor = BoardCursor & { x: number; y: number; at: number };
/** Canlı çizgi en fazla bu aralıkla gönderilir (~20/sn). */
const INK_INTERVAL_MS = 50;
/** Başkasının çizilmekte olan çizgileri: kişi + yer (pano ya da eskiz kartı). */
export type RemoteInk = { key: string; name: string; scope: string; strokes: InkStroke[]; at: number };

export type SaveState = 'saved' | 'saving' | 'error';

type Options = {
  initial: BoardContent;
  nodes: BoardNode[];
  edges: BoardEdge[];
  setNodes: Dispatch<SetStateAction<BoardNode[]>>;
  setEdges: Dispatch<SetStateAction<BoardEdge[]>>;
  me: BoardPeer;
  /** Başkasının değişikliği uygulandığında (geri alma geçmişine yazılmasın diye). */
  onRemoteApplied: () => void;
  onBoardChange: (meta: BoardMeta | null) => void;
  branch: string;
  onVc: (event: VcEvent) => void;
};

/**
 * Tuvaldeki kartları ve bağlantıları Durable Object ile eşitler (sync/client.ts).
 * Yerel değişiklik → 350 ms bekleme → belge ile ekranın farkı op olarak gönderilir.
 * Uzak op → yalnız dokunduğu kart/bağlantı ekrana işlenir (sürüklenen kart hariç).
 */
export const useBoardSync = ({ initial, nodes, edges, setNodes, setEdges, me, onRemoteApplied, onBoardChange, branch, onVc }: Options) => {
  const boardId = initial.meta.id;
  const latest = useRef({ nodes, edges });
  const client = useRef<BoardClient | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [peers, setPeers] = useState<BoardPeer[]>([]);
  const [connected, setConnected] = useState(false);
  const [role, setRole] = useState<string>(me.key === 'guest' ? 'viewer' : 'editor');
  const [revoked, setRevoked] = useState(false);
  const [cursors, setCursors] = useState<RemoteCursor[]>([]);
  const [inks, setInks] = useState<RemoteInk[]>([]);
  const inkPending = useRef(new Map<string, InkStroke[]>());
  const inkTimer = useRef<number | null>(null);
  const inkLast = useRef(0);
  const othersHere = useRef(false);
  const pending = useRef<{ x: number | null; y: number | null; k?: CursorKind } | null>(null);
  const lastSent = useRef<{ at: number; x: number | null; y: number | null; k?: CursorKind }>({ at: 0, x: null, y: null });
  const timer = useRef<number | null>(null);
  const cb = useRef({ onRemoteApplied, onBoardChange, onVc });
  const [yEpoch, setYEpoch] = useState(0);

  useEffect(() => {
    latest.current = { nodes, edges };
  }, [nodes, edges]);
  useEffect(() => {
    cb.current = { onRemoteApplied, onBoardChange, onVc };
  });

  const flush = useCallback(() => {
    const c = client.current;
    if (!c) return;
    const { nodes: currentNodes, edges: currentEdges } = latest.current;
    // Sürüklenen kart bırakılınca yazılır.
    if (currentNodes.some((n) => n.dragging)) return;
    const ops = diffOps(c.doc, currentNodes, currentEdges, c.clock);
    if (ops.length) c.write(ops);
  }, []);

  // Değişiklikten 350 ms sonra yaz.
  useEffect(() => {
    const t = window.setTimeout(flush, 350);
    return () => window.clearTimeout(t);
  }, [nodes, edges, flush]);

  /** Panoda başka biri var mı: yoksa imleç bilgisini hesaplamaya bile gerek yok. */
  const hasOthers = useCallback(() => othersHere.current, []);

  /** İmleci kısıtlı hızla yayınlar. Panoda başka kimse yoksa hiç göndermez. */
  const sendCursor = useCallback((x: number | null, y: number | null, k?: CursorKind) => {
    if (!othersHere.current || !client.current) return;
    pending.current = { x, y, k };
    if (timer.current !== null) return;
    const fire = () => {
      timer.current = null;
      const next = pending.current;
      pending.current = null;
      if (!next || !client.current) return;
      const last = lastSent.current;
      if (next.x === last.x && next.y === last.y && next.k === last.k) return;
      lastSent.current = { at: Date.now(), ...next };
      client.current.sendCursor(next.x, next.y, next.k);
    };
    const wait = Math.max(0, CURSOR_INTERVAL_MS - (Date.now() - lastSent.current.at));
    timer.current = window.setTimeout(fire, wait);
  }, []);

  /** Çizilmekte olan çizgileri kısıtlı hızla yayınlar; boş liste "bitti" demektir. Yerin son hâli gider. */
  const sendInk = useCallback((scope: string, strokes: InkStroke[]) => {
    if (!othersHere.current || !client.current) return;
    inkPending.current.set(scope, strokes);
    if (inkTimer.current !== null) return;
    const fire = () => {
      inkTimer.current = null;
      inkLast.current = Date.now();
      const all = [...inkPending.current];
      inkPending.current.clear();
      for (const [sc, st] of all) client.current?.sendInk(sc, st);
    };
    const wait = Math.max(0, INK_INTERVAL_MS - (Date.now() - inkLast.current));
    inkTimer.current = window.setTimeout(fire, wait);
  }, []);

  // Yarım kalan (kopan, takılan) canlı çizgileri bir süre sonra kaldır.
  useEffect(() => {
    if (!inks.length) return;
    const t = window.setInterval(() => {
      const now = Date.now();
      setInks((cur) => (cur.some((c) => now - c.at > CURSOR_IDLE_MS) ? cur.filter((c) => now - c.at <= CURSOR_IDLE_MS) : cur));
    }, 5000);
    return () => window.clearInterval(t);
  }, [inks.length]);

  // Uzun süre kıpırdamayan imleçleri gizle.
  useEffect(() => {
    if (!cursors.length) return;
    const t = window.setInterval(() => {
      const now = Date.now();
      setCursors((cur) => (cur.some((c) => now - c.at > CURSOR_IDLE_MS) ? cur.filter((c) => now - c.at <= CURSOR_IDLE_MS) : cur));
    }, 5000);
    return () => window.clearInterval(t);
  }, [cursors.length]);

  useEffect(() => {
    const touchedOf = (ops: Op[]) => {
      const cards = new Set<string>();
      let edgesTouched = false;
      for (const op of ops) {
        if (op.type.startsWith('card.')) cards.add(op.id);
        else edgesTouched = true;
      }
      return { cards, edgesTouched };
    };

    const c = new BoardClient(
      { boardId, doc: initial.doc, seq: initial.seq, token: getToken, branch },
      {
        onYReset: () => setYEpoch((n) => n + 1),
        onVc: (event) => cb.current.onVc(event),
        onStatus: setConnected,
        onPending: (n) => setSaveState(n > 0 ? 'saving' : 'saved'),
        onReject: () => setSaveState('error'),
        onRole: setRole,
        onRevoked: () => setRevoked(true),
        onMeta: (meta) => cb.current.onBoardChange(meta as BoardMeta | null),
        onCursor: (cur) => {
          setCursors((list) => {
            const rest = list.filter((x) => x.key !== cur.key);
            return cur.x === null || cur.y === null ? rest : [...rest, { ...cur, x: cur.x, y: cur.y, at: Date.now() }];
          });
        },
        onInk: (ink) => {
          setInks((list) => {
            const rest = list.filter((x) => x.key !== ink.key || x.scope !== ink.scope);
            return ink.strokes.length ? [...rest, { ...ink, at: Date.now() }] : rest;
          });
        },
        onPeers: (list) => {
          setPeers(list);
          const keys = new Set(list.map((p) => p.key));
          othersHere.current = list.some((p) => p.key !== me.key);
          setCursors((cur) => (cur.every((x) => keys.has(x.key)) ? cur : cur.filter((x) => keys.has(x.key))));
          setInks((cur) => (cur.every((x) => keys.has(x.key)) ? cur : cur.filter((x) => keys.has(x.key))));
        },
        onReset: () => {
          setNodes(docNodes(c.doc));
          setEdges(docEdges(c.doc));
          cb.current.onRemoteApplied();
        },
        onRemote: (ops) => {
          const { cards, edgesTouched } = touchedOf(ops);
          if (cards.size) {
            setNodes((current) => {
              const byId = new Map(current.map((n) => [n.id, n]));
              for (const id of cards) {
                const card = c.doc.cards.get(id);
                const live = c.doc.isCardLive(id);
                const existing = byId.get(id);
                if (!live || !card) {
                  byId.delete(id);
                  continue;
                }
                if (existing?.dragging) continue;
                const incoming = cardToNode(card);
                byId.set(id, existing ? { ...existing, position: incoming.position, width: incoming.width, height: incoming.height, data: incoming.data } : incoming);
              }
              // Sırayı koru: var olanlar yerinde, yeniler sonda.
              const order = current.filter((n) => byId.has(n.id)).map((n) => byId.get(n.id)!);
              const known = new Set(current.map((n) => n.id));
              for (const [id, n] of byId) if (!known.has(id)) order.push(n);
              return order;
            });
          }
          // Kart silinince/geri gelince bağlantılar da değişir; hepsini belgeden yeniden oku.
          if (edgesTouched || cards.size) {
            setEdges((current) => {
              const next = docEdges(c.doc);
              const old = new Map(current.map((e) => [e.id, e]));
              const merged = next.map((e) => {
                const prev = old.get(e.id);
                return prev && stableKey(edgeKey(prev)) === stableKey(edgeKey(e)) ? prev : { ...(prev ?? {}), ...e };
              });
              // Henüz belgeye yazılmamış (350 ms bekleyen) yerel oklar uzak bir op yüzünden silinmesin.
              // Uzaktan silinen ok belgede mezar taşıyla durur; belgede hiç olmayan ok yereldir.
              const here = new Set(latest.current.nodes.map((n) => n.id));
              for (const e of current) {
                if (!c.doc.edges.has(e.id) && here.has(e.source) && here.has(e.target) && (c.doc.isCardLive(e.source) || !c.doc.cards.has(e.source)) && (c.doc.isCardLive(e.target) || !c.doc.cards.has(e.target))) merged.push(e);
              }
              return merged;
            });
          }
          cb.current.onRemoteApplied();
        },
      },
    );
    client.current = c;
    setYEpoch((n) => n + 1); // not kartları ortak belgeye geçsin
    c.connect();
    return () => {
      flush();
      initial.seq = c.seq;
      c.close();
      client.current = null;
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
    };
    // Bağlantı pano başına bir kez açılır; me ve callback'ler değişince yeniden kurulmaz.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardId]);

  const getYDoc = useCallback((id: string) => client.current?.getYDoc(id) ?? null, []);

  const canSeedY = useCallback((id: string) => client.current?.canSeed(id) ?? false, []);

  return { role, revoked, saveState, peers, connected, cursors, sendCursor, hasOthers, inks, sendInk, getYDoc, canSeedY, yEpoch };
};

const edgeKey = (e: BoardEdge) => ({ s: e.source, t: e.target, sh: e.sourceHandle ?? null, th: e.targetHandle ?? null, l: e.label ?? null, st: e.data?.style ?? null });
