import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import { stableKey } from '../api';
import type { BoardEdge, BoardNode } from '../types';

type Snapshot = { nodes: Map<string, BoardNode>; edges: Map<string, BoardEdge> };
/** Bir adımda değişen kartlar ve bağlantılar: önceki ve sonraki hâlleri (yoksa undefined). */
type Step = {
  nodes: { id: string; before?: BoardNode; after?: BoardNode }[];
  edges: { id: string; before?: BoardEdge; after?: BoardEdge }[];
};

const LIMIT = 100;

const cleanNode = ({ id, type, position, width, height, data }: BoardNode) => ({ id, type, position, width, height, data }) as BoardNode;
const cleanEdge = ({ id, source, target, sourceHandle, targetHandle, label, data }: BoardEdge): BoardEdge => ({
  id,
  source,
  target,
  sourceHandle,
  targetHandle,
  label,
  data,
});

const snapshotOf = (nodes: BoardNode[], edges: BoardEdge[]): Snapshot => ({
  nodes: new Map(nodes.map((n) => [n.id, cleanNode(n)])),
  edges: new Map(edges.map((e) => [e.id, cleanEdge(e)])),
});

const diff = <T,>(before: Map<string, T>, after: Map<string, T>) => {
  const ids = new Set([...before.keys(), ...after.keys()]);
  return [...ids]
    .filter((id) => stableKey(before.get(id)) !== stableKey(after.get(id)))
    .map((id) => ({ id, before: before.get(id), after: after.get(id) }));
};

/** Değişen öğeleri hedef hâline getirir; listedeki diğer öğelere (başkalarının işine) dokunmaz. */
const applyChanges = <T extends { id: string }>(current: T[], changes: { id: string; target?: T }[], merge: (cur: T, next: T) => T) => {
  const byId = new Map(changes.map((c) => [c.id, c.target]));
  const kept = current
    .filter((item) => !byId.has(item.id) || byId.get(item.id) !== undefined)
    .map((item) => (byId.has(item.id) ? merge(item, byId.get(item.id)!) : item));
  const present = new Set(kept.map((item) => item.id));
  const added = changes.filter((c) => c.target && !present.has(c.id)).map((c) => c.target!);
  return [...kept, ...added];
};

/**
 * Geri al / yinele. Tuval yarım saniye durulunca senin yaptığın değişiklik bir adım olur.
 * Geri alma yalnız o adımda değişen kartlara dokunur: başkasının aynı anda yaptığı iş silinmez.
 */
export const useHistory = (
  nodes: BoardNode[],
  edges: BoardEdge[],
  setNodes: Dispatch<SetStateAction<BoardNode[]>>,
  setEdges: Dispatch<SetStateAction<BoardEdge[]>>,
) => {
  const past = useRef<Step[]>([]);
  const future = useRef<Step[]>([]);
  const settled = useRef<Snapshot | null>(null);
  const skipNext = useRef(false);
  const [counts, setCounts] = useState({ past: 0, future: 0 });

  const updateCounts = useCallback(() => setCounts({ past: past.current.length, future: future.current.length }), []);

  useEffect(() => {
    if (nodes.some((n) => n.dragging)) return;
    const timer = window.setTimeout(() => {
      const snap = snapshotOf(nodes, edges);
      const previous = settled.current;
      settled.current = snap;
      const skip = skipNext.current;
      skipNext.current = false;
      if (!previous || skip) return;
      const step: Step = { nodes: diff(previous.nodes, snap.nodes), edges: diff(previous.edges, snap.edges) };
      if (!step.nodes.length && !step.edges.length) return;
      past.current.push(step);
      if (past.current.length > LIMIT) past.current.shift();
      future.current = [];
      updateCounts();
    }, 500);
    return () => window.clearTimeout(timer);
  }, [nodes, edges, updateCounts]);

  /** Başkasının değişikliği geldi: bir sonraki durulma adım sayılmasın. */
  const markRemote = useCallback(() => {
    skipNext.current = true;
  }, []);

  const apply = useCallback(
    (step: Step, direction: 'before' | 'after') => {
      skipNext.current = true;
      setNodes((current) =>
        applyChanges(
          current,
          step.nodes.map((c) => ({ id: c.id, target: c[direction] })),
          (cur, next) => ({ ...next, measured: cur.measured, selected: false }),
        ),
      );
      setEdges((current) =>
        applyChanges(
          current,
          step.edges.map((c) => ({ id: c.id, target: c[direction] })),
          (_cur, next) => next,
        ),
      );
    },
    [setEdges, setNodes],
  );

  const undo = useCallback(() => {
    const step = past.current.pop();
    if (!step) return;
    future.current.push(step);
    apply(step, 'before');
    updateCounts();
  }, [apply, updateCounts]);

  const redo = useCallback(() => {
    const step = future.current.pop();
    if (!step) return;
    past.current.push(step);
    apply(step, 'after');
    updateCounts();
  }, [apply, updateCounts]);

  return { undo, redo, canUndo: counts.past > 0, canRedo: counts.future > 0, markRemote };
};
