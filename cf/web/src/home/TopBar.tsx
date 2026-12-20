import { Link, useLocation } from 'react-router-dom';

import { signOut, useAuth } from '../auth';
import { Logo } from '../ui/Logo';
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
              <Link to="/yeni" className={styles.primary} aria-label="Yeni proje">
                <span className={styles.plusOnly} aria-hidden="true">
                  +
                </span>
                <span className={styles.wide}>+ Yeni proje</span>
              </Link>
              <Link to="/profil" className={styles.userName} title="Profil ve görünüm">
                {user.name}
              </Link>
              <button type="button" className={styles.secondary} onClick={signOut}>
                Çıkış
              </button>
            </>
          ) : (
            <>
              <Link to={loginUrl(next)} className={`${styles.secondary} ${styles.signin}`}>
                Giriş yap
              </Link>
              <Link to={loginUrl(next)} className={`${styles.primary} ${styles.signup}`}>
                Kayıt ol
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
};
