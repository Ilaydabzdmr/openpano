import { Link } from 'react-router-dom';

import styles from './Home.module.css';
import { loginUrl } from './api';

export const Welcome = () => (
  <section className={styles.welcome}>
    <h1 className={styles.h1}>Fikirleri tuvale dök, geçmişiyle birlikte paylaş.</h1>
    <p className={styles.lead}>Açık kaynak panolar; her değişiklik sürüm olarak saklanır.</p>
    <div className={styles.actions}>
      <Link to={loginUrl('/')} className={styles.primary}>
        Kayıt ol, ücretsiz
      </Link>
      <a href="#kesfet" className={styles.secondary}>
        Açık projelere göz at
      </a>
    </div>
  </section>
);
