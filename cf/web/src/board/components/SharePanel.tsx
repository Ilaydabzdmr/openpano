import { useCallback, useEffect, useState } from 'react';

import { authedFetch } from '../../auth';
import { JoinRequests } from '../../home/JoinRequests';
import styles from './Board.module.css';

/* Üyeler ve davet bağlantıları. Yetkiyi sunucu denetler; burada yalnız o kişinin yapabildiği düğmeler görünür. */

type Member = { userId: string; name: string; role: string };
type Invite = { id: string; role: string; expiresAt: number; maxUses: number | null; uses: number; revokedAt: number | null; state: string };

const LABEL: Record<string, string> = { owner: 'Owner', maintainer: 'Maintainer', editor: 'Editor', commenter: 'Commenter', viewer: 'Viewer' };
const INVITE_ROLES = ['viewer', 'commenter', 'editor'];
const STATE: Record<string, string> = { active: 'active', expired: 'expired', revoked: 'revoked', used: 'used up' };

const api = async <T,>(path: string, method = 'GET', body?: unknown): Promise<T> => {
  const res = await authedFetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(res.status === 403 ? 'You do not have permission for that.' : `Error ${res.status}`);
  return (await res.json()) as T;
};

export const SharePanel = ({ projectId, role, onClose }: { projectId: string; role: string; onClose: () => void }) => {
  const [members, setMembers] = useState<Member[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [inviteRole, setInviteRole] = useState('editor');
  const [days, setDays] = useState(7);
  const [maxUses, setMaxUses] = useState('');
  const [link, setLink] = useState('');
  const [note, setNote] = useState('');
  const manage = role === 'owner' || role === 'maintainer';
  const base = `/api/p/${encodeURIComponent(projectId)}`;

  const load = useCallback(async () => {
    try {
      setMembers((await api<{ members: Member[] }>(`${base}/members`)).members);
      if (manage) setInvites(await api<Invite[]>(`${base}/invites`));
    } catch (e) {
      setNote((e as Error).message);
    }
  }, [base, manage]);
  useEffect(() => void load(), [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setNote('');
    try {
      await fn();
      await load();
    } catch (e) {
      setNote((e as Error).message);
    }
  };
  const create = () =>
    run(async () => {
      const r = await api<{ url: string }>(`${base}/invites`, 'POST', { role: inviteRole, expiresInDays: days, maxUses: maxUses ? Number(maxUses) : undefined });
      setLink(r.url);
    });

  return (
    <aside className={styles.historyPanel} aria-label="Share">
      <header className={styles.historyHead}>
        <h2>Share</h2>
        <button type="button" className={styles.textButton} onClick={onClose}>
          Kapat
        </button>
      </header>
      {note ? (
        <p className={styles.historyNote} role="status">
          {note}
        </p>
      ) : null}

      {manage ? <JoinRequests base={base} onDecided={() => void load()} onNote={setNote} /> : null}

      <section className={styles.historySection}>
        <h3>Members</h3>
        <ul className={styles.historyList}>
          {members.map((m) => (
            <li key={m.userId} data-testid="member">
              <span>{m.name}</span>
              {manage && m.role !== 'owner' ? (
                <span>
                  <select aria-label={`${m.name} role`} value={m.role} onChange={(e) => void run(() => api(`${base}/members/${encodeURIComponent(m.userId)}`, 'PATCH', { role: e.target.value }))}>
                    {(role === 'owner' ? ['maintainer', ...INVITE_ROLES] : INVITE_ROLES).map((r) => (
                      <option key={r} value={r}>
                        {LABEL[r]}
                      </option>
                    ))}
                  </select>
                  <button type="button" className={styles.linkButton} onClick={() => void run(() => api(`${base}/members/${encodeURIComponent(m.userId)}`, 'DELETE'))} aria-label={`${m.name} üyeyi çıkar`}>
                    Remove
                  </button>
                </span>
              ) : (
                <span className={styles.historyMeta}>{LABEL[m.role] ?? m.role}</span>
              )}
            </li>
          ))}
        </ul>
      </section>

      {manage ? (
        <section className={styles.historySection}>
          <h3>Invite link</h3>
          <div className={styles.historyRow}>
            <select aria-label="Invite role" value={inviteRole} onChange={(e) => setInviteRole(e.target.value)}>
              {INVITE_ROLES.map((r) => (
                <option key={r} value={r}>
                  {LABEL[r]}
                </option>
              ))}
            </select>
            <input type="number" min={1} max={30} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Valid for (days)" style={{ width: 56 }} />
            <input type="number" min={1} value={maxUses} onChange={(e) => setMaxUses(e.target.value)} placeholder="Uses" aria-label="Use limit" style={{ width: 70 }} />
            <button type="button" className={styles.historyPrimary} onClick={() => void create()}>
              Create
            </button>
          </div>
          {link ? (
            <p className={styles.historyNote}>
              The link is shown only now:
              <input readOnly value={link} aria-label="Invite link" onFocus={(e) => e.target.select()} />
            </p>
          ) : null}
          <ul className={styles.historyList}>
            {invites.map((i) => (
              <li key={i.id}>
                <span className={styles.historyMeta}>
                  {LABEL[i.role]} · {STATE[i.state] ?? i.state} · {i.uses}/{i.maxUses ?? '∞'}
                </span>
                {i.state === 'active' ? (
                  <button type="button" className={styles.linkButton} onClick={() => void run(() => api(`${base}/invites/${i.id}`, 'DELETE'))}>
                    Revoke
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          <div className={styles.historyRow}>
            <input disabled placeholder="Invite by email (coming soon)" aria-label="Email invite" />
            <button type="button" className={styles.historyPrimary} disabled>
              Send
            </button>
          </div>
        </section>
      ) : null}
    </aside>
  );
};
