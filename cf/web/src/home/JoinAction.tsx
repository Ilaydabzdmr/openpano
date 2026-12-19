import { useState } from 'react';
import { Link } from 'react-router-dom';

import { loginUrl, ROLE_LABEL, withdrawJoin, type JoinStatus } from './api';
import { JoinRequestDialog } from './JoinRequestDialog';
import styles from './Project.module.css';

type Props = { projectId: string; loggedIn: boolean; myRole: string | null; joinStatus: JoinStatus; onChanged: (s: JoinStatus) => void; onNotice: (t: string) => void };

/** Durum tablosu (tasarım §4): girişsiz, üye değil, beklemede, reddedildi, üye. Fork 8d'de bu satıra eklenecek. */
export const JoinAction = ({ projectId, loggedIn, myRole, joinStatus, onChanged, onNotice }: Props) => {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');

  if (myRole) return <span className={styles.statusTag}>{ROLE_LABEL[myRole] ?? myRole}</span>;
  if (!loggedIn)
    return (
      <Link to={loginUrl(`/p/${projectId}`)} className={styles.primary}>
        Katılmak için giriş yap
      </Link>
    );
  const withdraw = () =>
    withdrawJoin(projectId).then(
      () => onChanged('none'),
      () => setError('İstek geri çekilemedi. Tekrar dene.'),
    );
  const ask = (label: string) => (
    <button type="button" className={styles.primary} onClick={() => setOpen(true)}>
      {label}
    </button>
  );
  return (
    <>
      {joinStatus === 'pending' ? (
        <>
          <span className={styles.statusTag}>İstek beklemede</span>
          <button type="button" className={styles.secondary} onClick={() => void withdraw()}>
            İsteği geri çek
          </button>
        </>
      ) : joinStatus === 'rejected' ? (
        <>
          <span className={styles.statusTag}>İsteğin reddedildi</span>
          {ask('Yeniden iste')}
        </>
      ) : joinStatus === 'blocked' ? (
        <span className={styles.statusTag}>Tekrar istek gönderemezsin</span>
      ) : (
        ask('Katılma isteği gönder')
      )}
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      {open ? (
        <JoinRequestDialog
          projectId={projectId}
          onClose={() => setOpen(false)}
          onDone={(s) => {
            setOpen(false);
            onChanged(s);
            onNotice('İsteğin gönderildi.');
          }}
        />
      ) : null}
    </>
  );
};
