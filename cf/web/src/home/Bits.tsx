import type { Visibility } from './api';
import { ROLE_LABEL } from './api';
import styles from './Home.module.css';

export const VisibilityBadge = ({ visibility }: { visibility: Visibility }) => (
  <span className={visibility === 'public' ? styles.badgePublic : styles.badgePrivate}>
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
      {visibility === 'public' ? <path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" /> : <path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3" />}
    </svg>
    {visibility === 'public' ? 'Public' : 'Private'}
  </span>
);

export const RoleTag = ({ role }: { role: string }) => <span className={styles.roleTag}>{ROLE_LABEL[role] ?? role}</span>;

export const Skeletons = ({ n }: { n: number }) => (
  <div className={styles.grid} aria-busy="true" aria-label="Loading">
    {Array.from({ length: n }, (_, i) => (
      <div key={i} className={styles.skeleton} />
    ))}
  </div>
);

export const Problem = ({ text, action, onAction }: { text: string; action: string; onAction: () => void }) => (
  <div className={styles.state} role="alert">
    <p>{text}</p>
    <button type="button" className={styles.secondary} onClick={onAction}>
      {action}
    </button>
  </div>
);
