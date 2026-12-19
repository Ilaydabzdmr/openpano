import { useCallback, useEffect, useState } from 'react';

import { authedFetch } from '../../auth';
import { JoinRequests } from '../../home/JoinRequests';
import styles from './Board.module.css';

/* Üyeler ve davet bağlantıları. Yetkiyi sunucu denetler; burada yalnız o kişinin yapabildiği düğmeler görünür. */

type Member = { userId: string; name: string; role: string };
type Invite = { id: string; role: string; expiresAt: number; maxUses: number | null; uses: number; revokedAt: number | null; state: string };

const LABEL: Record<string, string> = { owner: 'Sahip', maintainer: 'Yönetici', editor: 'Düzenleyen', commenter: 'Yorumcu', viewer: 'İzleyen' };
const INVITE_ROLES = ['viewer', 'commenter', 'editor'];
const STATE: Record<string, string> = { active: 'açık', expired: 'süresi doldu', revoked: 'iptal', used: 'hakkı bitti' };

const api = async <T,>(path: string, method = 'GET', body?: unknown): Promise<T> => {
  const res = await authedFetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(res.status === 403 ? 'Bunun için yetkin yok.' : `Hata ${res.status}`);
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
    <aside className={styles.historyPanel} aria-label="Paylaş">
      <header className={styles.historyHead}>
        <h2>Paylaş</h2>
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
        <h3>Üyeler</h3>
        <ul className={styles.historyList}>
          {members.map((m) => (
            <li key={m.userId} data-testid="member">
              <span>{m.name}</span>
              {manage && m.role !== 'owner' ? (
                <span>
                  <select aria-label={`${m.name} rolü`} value={m.role} onChange={(e) => void run(() => api(`${base}/members/${encodeURIComponent(m.userId)}`, 'PATCH', { role: e.target.value }))}>
                    {(role === 'owner' ? ['maintainer', ...INVITE_ROLES] : INVITE_ROLES).map((r) => (
                      <option key={r} value={r}>
                        {LABEL[r]}
                      </option>
                    ))}
                  </select>
                  <button type="button" className={styles.linkButton} onClick={() => void run(() => api(`${base}/members/${encodeURIComponent(m.userId)}`, 'DELETE'))} aria-label={`${m.name} üyeyi çıkar`}>
                    Çıkar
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
          <h3>Davet bağlantısı</h3>
          <div className={styles.historyRow}>
            <select aria-label="Davet rolü" value={inviteRole} onChange={(e) => setInviteRole(e.target.value)}>
              {INVITE_ROLES.map((r) => (
                <option key={r} value={r}>
                  {LABEL[r]}
                </option>
              ))}
            </select>
            <input type="number" min={1} max={30} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Geçerlilik (gün)" style={{ width: 56 }} />
            <input type="number" min={1} value={maxUses} onChange={(e) => setMaxUses(e.target.value)} placeholder="Kullanım" aria-label="Kullanım sınırı" style={{ width: 70 }} />
            <button type="button" className={styles.historyPrimary} onClick={() => void create()}>
              Oluştur
            </button>
          </div>
          {link ? (
            <p className={styles.historyNote}>
              Bağlantı yalnız şimdi görünür:
              <input readOnly value={link} aria-label="Davet bağlantısı" onFocus={(e) => e.target.select()} />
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
                    İptal
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          <div className={styles.historyRow}>
            <input disabled placeholder="E-posta ile davet (yakında)" aria-label="E-posta daveti" />
            <button type="button" className={styles.historyPrimary} disabled>
              Gönder
            </button>
          </div>
        </section>
      ) : null}
    </aside>
  );
};
