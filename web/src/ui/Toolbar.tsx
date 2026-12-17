import { useState, useSyncExternalStore } from 'react';
import { useReactFlow } from '@xyflow/react';
import { useClient, colorFor } from './context';
import { HistoryPanel } from './HistoryPanel';

const initials = (name: string) => name.trim().slice(0, 2).toUpperCase();

export const Toolbar = ({ board, branch, onBranch }: { board: string; branch: string; onBranch: (name: string) => void }) => {
  const [historyOpen, setHistoryOpen] = useState(false);
  const client = useClient();
  useSyncExternalStore(client.subscribeEphemeral, client.getEphVersion);
  useSyncExternalStore(client.subscribeDoc, client.getDocVersion);
  const { screenToFlowPosition, getNodes } = useReactFlow();

  /** New cards appear near the middle of what the user is looking at. */
  const add = (kind: 'note' | 'heading' | 'todo') => {
    const jitter = () => Math.round((Math.random() - 0.5) * 320);
    const c = screenToFlowPosition({ x: window.innerWidth / 2 - 100, y: window.innerHeight / 2 - 60 });
    const pos = { x: Math.round(c.x) + jitter(), y: Math.round(c.y) + jitter() };
    if (kind === 'note') client.createCard('note', { pos, text: '' });
    if (kind === 'heading') client.createCard('heading', { pos, text: '' });
    if (kind === 'todo') client.createCard('todo', { pos, title: 'To-do', items: [] });
  };

  const waiting = client.pendingCount;
  return (
    <>
    <div className="toolbar">
      <strong>{board}</strong>
      {branch !== 'main' && <span className="branch-tag" data-testid="branch-tag" title="You are on a branch">{branch}</span>}
      <button data-testid="add-note" onClick={() => add('note')}>+ Note</button>
      <button data-testid="add-heading" onClick={() => add('heading')}>+ Heading</button>
      <button data-testid="add-linked" title="New note connected to the selected card (one atomic transaction)" onClick={() => {
        const from = getNodes().find((n) => n.selected);
        if (!from) return;
        client.createCardLinked('note', { pos: { x: Math.round(from.position.x) + 260, y: Math.round(from.position.y) }, text: '' }, from.id);
      }}>+ Linked note</button>
      <button data-testid="add-todo" onClick={() => add('todo')}>+ To-do</button>
      {client.canVersion && (
        <button data-testid="history-toggle" aria-pressed={historyOpen} onClick={() => setHistoryOpen((o) => !o)}>
          Geçmiş
        </button>
      )}
      <span className={`status ${client.status}`} data-testid="status" data-status={client.status}>
        {client.status}
        {waiting > 0 ? ` · ${waiting} unsent` : ''}
      </span>
      <span className="peers">
        {client.peers.map((p) => (
          <span key={p.id} className="peer" title={p.name} style={{ background: colorFor(p.id) }}>
            {initials(p.name)}
          </span>
        ))}
      </span>
    </div>
    {historyOpen && client.canVersion && <HistoryPanel branch={branch} onBranch={onBranch} onClose={() => setHistoryOpen(false)} />}
    </>
  );
};
