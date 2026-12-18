import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  Background,
  ConnectionMode,
  Controls,
  ReactFlow,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeChangeset,
} from '@xyflow/react';
import { viewOf } from '../sync/doc';
import { parentOf } from '../sync/nest';
import { CardNode, type CardData } from './CardNode';
import { moveIntoColumn, slotAt } from './CardContent';
import { Cursors } from './Cursors';
import { useClient } from './context';
import { Toolbar } from './Toolbar';

const nodeTypes = { card: CardNode };

type CardNodeT = Node<CardData, 'card'>;

export const Board = ({ board, branch, onBranch, onSignOut }: { board: string; branch: string; onBranch: (name: string) => void; onSignOut: () => void }) => {
  const client = useClient();
  const version = useSyncExternalStore(client.subscribeDoc, client.getDocVersion);
  const { screenToFlowPosition, getIntersectingNodes } = useReactFlow();
  const [rfNodes, setRfNodes] = useState<CardNodeT[]>([]);

  // The document is the source of truth. React Flow keeps its own bookkeeping
  // (measured size, selection, dragging) on each node, so carry that over.
  useEffect(() => {
    const view = viewOf(client.getView());
    setRfNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]));
      // a card inside a column is drawn by the column, not on the canvas
      return Object.entries(view.cards).filter(([id]) => !parentOf(view.cards, id)).map(([id, c]) => {
        const f = c.fields as { pos?: { x: number; y: number } };
        return {
          ...old.get(id),
          id,
          type: 'card' as const,
          position: f.pos ?? { x: 0, y: 0 },
          data: { kind: c.kind, fields: c.fields },
        };
      });
    });
  }, [client, version]);

  const edges: Edge[] = useMemo(
    () => {
      const view = viewOf(client.getView());
      const onCanvas = (id: string) => !parentOf(view.cards, id);
      return Object.entries(view.edges).filter(([, e]) => onCanvas(e.from) && onCanvas(e.to)).map(([id, e]) => ({
        id,
        source: e.from,
        target: e.to,
        label: typeof e.fields.label === 'string' ? e.fields.label : undefined,
      }));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, version],
  );

  const onNodesChange = useCallback(
    (changes: NodeChangeset<CardNodeT>) => {
      setRfNodes((cur) => changes.applyTo(cur));
      for (const ch of changes.getByType('position')) {
        if (ch.position) {
          client.update(ch.id, { pos: { x: Math.round(ch.position.x), y: Math.round(ch.position.y) } });
          if (ch.dragging === false) client.flush(); // released: send the exact final value now
        }
      }
    },
    [client],
  );

  /** A card dropped on a column goes into it, at the slot under the pointer. */
  const onNodeDragStop = useCallback(
    (e: React.MouseEvent | MouseEvent | TouchEvent, node: Node) => {
      const cards = viewOf(client.getView()).cards;
      if (cards[node.id]?.kind === 'column') return;
      const col = getIntersectingNodes(node).find((n) => n.id !== node.id && cards[n.id]?.kind === 'column');
      if (!col) return;
      const list = document.querySelector(`[data-testid="column-items-${col.id}"]`);
      const y = 'clientY' in e ? e.clientY : (e.changedTouches[0]?.clientY ?? 0);
      moveIntoColumn(client, col.id, node.id, list ? slotAt(list, y, node.id) : Number.MAX_SAFE_INTEGER);
      client.flush();
    },
    [client, getIntersectingNodes],
  );

  const onConnect = useCallback(
    (c: Connection) => {
      if (c.source && c.target && c.source !== c.target) client.createEdge(c.source, c.target);
    },
    [client],
  );

  return (
    <div
      className="board"
      data-board={board}
      onPointerMove={(e) => client.sendCursor(screenToFlowPosition({ x: e.clientX, y: e.clientY }))}
      onPointerLeave={() => client.sendCursor(null)}
    >
      <ReactFlow
        nodes={rfNodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onConnect={onConnect}
        onNodeDragStop={onNodeDragStop}
        onNodesDelete={(ns) => client.submit(ns.map((n) => ({ type: 'card.delete' as const, id: n.id })))}
        onEdgesDelete={(es) => client.submit(es.map((e) => ({ type: 'edge.delete' as const, id: e.id })))}
        connectionMode={ConnectionMode.Loose}
        deleteKeyCode={['Backspace', 'Delete']}
        fitView
      >
        <Background gap={24} />
        <Controls showInteractive={false} />
        <Cursors />
      </ReactFlow>
      <Toolbar board={board} branch={branch} onBranch={onBranch} onSignOut={onSignOut} />
    </div>
  );
};
