import { useCallback, useEffect, useState } from 'react';

import { authedFetch } from '../auth';
import styles from '../board/components/Board.module.css';

type Req = { id: string; userId: string; name: string; note: string };
const ROLES: [string, string][] = [
  ['viewer', 'Viewer'],
  ['commenter', 'Commenter'],
  ['editor', 'Editor'],
];

/** SharePanel içindeki "Gelen istekler": yalnız yönetenler görür, yalnız açık projede ve bekleyen varsa çıkar. */
export const JoinRequests = ({ base, onDecided, onNote }: { base: string; onDecided: () => void; onNote: (t: string) => void }) => {
  const [list, setList] = useState<Req[]>([]);
  const [roles, setRoles] = useState<Record<string, string>>({});
  const load = useCallback(async () => {
    const res = await authedFetch(`${base}/join-requests`).catch(() => null);
    setList(res?.ok ? ((await res.json()) as { requests: Req[] }).requests : []);
  }, [base]);
  useEffect(() => void load(), [load]);

  const decide = async (r: Req, kind: 'approve' | 'reject') => {
    const res = await authedFetch(`${base}/join-requests/${encodeURIComponent(r.id)}/${kind}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(kind === 'approve' ? { role: roles[r.id] ?? 'viewer' } : {}),
    });
    if (res.status === 404) onNote('This request no longer exists.');
    else if (!res.ok) onNote('The action could not be completed.');
    await load();
    onDecided();
  };

  if (list.length === 0) return null;
  return (
    <section className={styles.historySection}>
      <h3>Join requests ({list.length})</h3>
      <ul className={styles.historyList}>
        {list.map((r) => (
          <li key={r.id} data-testid="join-request">
            <span>
              {r.name}
              {r.note ? <span className={styles.historyMeta}> "{r.note}"</span> : null}
            </span>
            <span className={styles.historyRow}>
              <select aria-label={`Role for ${r.name}`} value={roles[r.id] ?? 'viewer'} onChange={(e) => setRoles({ ...roles, [r.id]: e.target.value })}>
                {ROLES.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
              <button type="button" className={styles.historyPrimary} onClick={() => void decide(r, 'approve')} aria-label={`Approve request from ${r.name}`}>
                Approve
              </button>
              <button type="button" className={styles.linkButton} onClick={() => void decide(r, 'reject')} aria-label={`Reject request from ${r.name}`}>
                Reject
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
};
