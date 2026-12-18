import { useState, useSyncExternalStore } from 'react';
import { useReactFlow } from '@xyflow/react';
import { useClient, colorFor } from './context';
import { HistoryPanel } from './HistoryPanel';
import { httpBase } from '../config';
import { kindOfType, uploadBlob } from '../sync/blobs';
import { newTableFields } from './structured';
import { MembersPanel } from './MembersPanel';
import { DrawLayer, newLineFields } from './draw';

const initials = (name: string) => name.trim().slice(0, 2).toUpperCase();

export const Toolbar = ({ board, branch, onBranch, onSignOut }: { board: string; branch: string; onBranch: (name: string) => void; onSignOut: () => void }) => {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [drawing, setDrawing] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const client = useClient();
  useSyncExternalStore(client.subscribeEphemeral, client.getEphVersion);
  useSyncExternalStore(client.subscribeDoc, client.getDocVersion);
  const { screenToFlowPosition, getNodes } = useReactFlow();

  /** New cards appear near the middle of what the user is looking at. */
  const spot = () => {
    const jitter = () => Math.round((Math.random() - 0.5) * 320);
    const c = screenToFlowPosition({ x: window.innerWidth / 2 - 100, y: window.innerHeight / 2 - 60 });
    return { x: Math.round(c.x) + jitter(), y: Math.round(c.y) + jitter() };
  };

  /** Upload first, then make the card: the card only ever points at bytes the server has. */
  const addFile = async (file: File) => {
    setUploadError('');
    try {
      const up = await uploadBlob(httpBase(), board, file);
      client.createCard(kindOfType(file.type), { pos: spot(), hash: up.hash, name: file.name.slice(0, 255) });
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : 'upload failed');
    }
  };

  const add = (kind: 'note' | 'heading' | 'todo' | 'link' | 'swatch' | 'boardlink' | 'comment' | 'column' | 'table' | 'document' | 'map' | 'line' | 'sketch') => {
    const pos = spot();
    if (kind === 'link') client.createCard('link', { pos, url: '', title: '' });
    if (kind === 'swatch') client.createCard('swatch', { pos, value: '#1a73e8' });
    if (kind === 'boardlink') client.createCard('boardlink', { pos, board: '', title: '' });
    if (kind === 'comment') client.createCard('comment', { pos, text: '', author: client.name, resolved: false });
    if (kind === 'column') client.createCard('column', { pos, title: '' });
    if (kind === 'table') client.createCard('table', { pos, ...newTableFields() });
    if (kind === 'document') client.createCard('document', { pos, title: '', text: '' });
    if (kind === 'map') client.createCard('map', { pos, label: '' });
    if (kind === 'line') client.createCard('line', { pos, ...newLineFields() });
    if (kind === 'sketch') client.createCard('sketch', { pos, title: '' });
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
      <button data-testid="add-link" onClick={() => add('link')}>+ Link</button>
      <button data-testid="add-swatch" onClick={() => add('swatch')}>+ Color</button>
      <button data-testid="add-boardlink" onClick={() => add('boardlink')}>+ Board link</button>
      <button data-testid="add-comment" onClick={() => add('comment')}>+ Comment</button>
      <button data-testid="add-column" onClick={() => add('column')}>+ Column</button>
      <button data-testid="add-table" onClick={() => add('table')}>+ Table</button>
      <button data-testid="add-document" onClick={() => add('document')}>+ Document</button>
      <button data-testid="add-map" onClick={() => add('map')}>+ Map</button>
      <button data-testid="add-line" onClick={() => add('line')}>+ Line</button>
      <button data-testid="add-sketch" onClick={() => add('sketch')}>+ Sketch</button>
      <button data-testid="add-draw" aria-pressed={drawing} title="Draw freely over the board; Done makes one drawing card" onClick={() => setDrawing(true)}>+ Draw</button>
      <label className="file-button" title="Image, audio, video or any file (up to 25 MB)">
        + File
        <input data-testid="upload" type="file" hidden onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void addFile(f);
        }} />
      </label>
      {uploadError && <span className="upload-error" role="alert" data-testid="upload-error">{uploadError}</span>}
      {client.canVersion && (
        <button data-testid="history-toggle" aria-pressed={historyOpen} onClick={() => setHistoryOpen((o) => !o)}>
          Geçmiş
        </button>
      )}
      {client.canManage && <button data-testid="members-toggle" aria-pressed={membersOpen} onClick={() => setMembersOpen((o) => !o)}>Members</button>}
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
      <button data-testid="signout" className="signout" title={`Signed in as ${client.name}`} onClick={onSignOut}>Sign out</button>
    </div>
    {membersOpen && client.canManage && <MembersPanel board={board} onClose={() => setMembersOpen(false)} />}
    {drawing && <DrawLayer onClose={() => setDrawing(false)} />}
    {historyOpen && client.canVersion && <HistoryPanel branch={branch} onBranch={onBranch} onClose={() => setHistoryOpen(false)} />}
    </>
  );
};
