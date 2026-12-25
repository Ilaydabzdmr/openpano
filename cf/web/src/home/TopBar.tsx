import { Link, useLocation } from 'react-router-dom';

import { signOut, useAuth } from '../auth';
import { Logo } from '../ui/Logo';
import { NotificationBell } from '../ui/NotificationBell';
import { loginUrl } from './api';
import styles from './Home.module.css';

export const TopBar = () => {
  const { user } = useAuth();
  const here = useLocation();
  const next = here.pathname + here.search;
  return (
    <header className={styles.topbar}>
      <div className={styles.topInner}>
        <Link to="/" className={styles.logo}>
          <Logo size={28} />
          openpano
        </Link>
        <div className={styles.topActions}>
          {user ? (
            <>
              <NotificationBell />
              <Link to="/yeni" className={styles.primary} aria-label="New project">
                <span className={styles.plusOnly} aria-hidden="true">
                  +
                </span>
                <span className={styles.wide}>+ New project</span>
              </Link>
              <Link to="/profile" className={styles.userName} title="Profile and appearance">
                {user.name}
              </Link>
              <button type="button" className={styles.secondary} onClick={signOut}>
                Log out
              </button>
            </>
          ) : (
            <>
              <Link to={loginUrl(next)} className={`${styles.secondary} ${styles.signin}`}>
                Log in
              </Link>
              <Link to={loginUrl(next)} className={`${styles.primary} ${styles.signup}`}>
                Sign up
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
};
