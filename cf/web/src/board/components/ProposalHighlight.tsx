import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import type { DiffEntry } from '../../../../shared/content';
import { proposalDiff } from '../../home/proposalsApi';

const SAFE = /^[A-Za-z0-9_-]{1,100}$/;

/** `?oneri=N` ile açılan panoda önerinin eklediği/değiştirdiği kartları boyar, silinenleri listeler. Yalnız kök pano. */
export const ProposalHighlight = ({ projectId }: { projectId: string }) => {
  const [query] = useSearchParams();
  const n = Number(query.get('oneri'));
  const [entries, setEntries] = useState<DiffEntry[]>([]);
  useEffect(() => {
    setEntries([]);
    if (!Number.isInteger(n) || n < 1) return;
    let live = true;
    void proposalDiff(projectId, n).then((r) => {
      const f = r.ok ? r.data.files.find((x) => x.path === '@board') : undefined;
      if (live && f && f.result.kind === 'board') setEntries((f.result as { entries: DiffEntry[] }).entries.filter((e) => e.kind === 'card' && SAFE.test(e.id)));
    });
    return () => {
      live = false;
    };
  }, [projectId, n]);
  if (!Number.isInteger(n) || n < 1) return null;
  const sel = (t: DiffEntry['type']) => entries.filter((e) => e.type === t).map((e) => `.react-flow__node[data-id="${e.id}"]`).join(',');
  const added = sel('added');
  const changed = sel('changed');
  const removed = entries.filter((e) => e.type === 'removed');
  return (
    <div role="status" data-testid="proposal-highlight" style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', padding: '6px 16px', background: 'var(--tint-info)', fontSize: 13 }}>
      <style>{`${added ? `${added}{outline:3px solid var(--mint);outline-offset:3px;border-radius:8px}` : ''}${changed ? `${changed}{outline:3px solid var(--amber);outline-offset:3px;border-radius:8px}` : ''}`}</style>
      <strong>Proposal #{n}</strong>
      <span>
        <span style={{ color: 'var(--mint)' }}>green</span>: added ({entries.filter((e) => e.type === 'added').length}) · <span style={{ color: 'var(--amber)' }}>yellow</span>: changed ({entries.filter((e) => e.type === 'changed').length})
        {removed.length ? ` · removed: ${removed.map((e) => e.id).join(', ')}` : ''}
      </span>
      <Link to={`/p/${projectId}/oneri/${n}`}>Back to proposal</Link>
    </div>
  );
};
