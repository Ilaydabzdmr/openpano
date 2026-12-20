import { useState } from 'react';
import { Link } from 'react-router-dom';

import { loginUrl, ROLE_LABEL, withdrawJoin, type JoinStatus } from './api';
import { JoinRequestDialog } from './JoinRequestDialog';
import styles from './Project.module.css';

type Props = { projectId: string; loggedIn: boolean; myRole: string | null; joinStatus: JoinStatus; onChanged: (s: JoinStatus) => void; onNotice: (t: string) => void };

/** Status table: signed out, not a member, pending, declined, member. Fork will be added here later. */
export const JoinAction = ({ projectId, loggedIn, myRole, joinStatus, onChanged, onNotice }: Props) => {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');

  if (myRole) return <span className={styles.statusTag}>{ROLE_LABEL[myRole] ?? myRole}</span>;
  if (!loggedIn)
    return (
      <Link to={loginUrl(`/p/${projectId}`)} className={styles.primary}>
        Log in to request to join
      </Link>
    );
  const withdraw = () =>
    withdrawJoin(projectId).then(
      () => onChanged('none'),
      () => setError('The request could not be withdrawn. Try again.'),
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
          <span className={styles.statusTag}>Request pending</span>
          <button type="button" className={styles.secondary} onClick={() => void withdraw()}>
            Withdraw request
          </button>
        </>
      ) : joinStatus === 'rejected' ? (
        <>
          <span className={styles.statusTag}>Request declined</span>
          {ask('Ask again')}
        </>
      ) : joinStatus === 'blocked' ? (
        <span className={styles.statusTag}>You cannot send another request</span>
      ) : (
        ask('Request to join')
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
            onNotice('Your request was sent.');
          }}
        />
      ) : null}
    </>
  );
};
