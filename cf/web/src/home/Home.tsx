import { useEffect } from 'react';
import { Link } from 'react-router-dom';

import { useAuth } from '../auth';
import { Explore } from './Explore';
import styles from './Home.module.css';
import { MyProjects } from './MyProjects';
import { TopBar } from './TopBar';
import { Welcome } from './Welcome';

export const Home = () => {
  const { user } = useAuth();
  useEffect(() => {
    document.title = 'openpano';
  }, []);
  return (
    <div className={styles.page}>
      <TopBar />
      <main className={styles.content}>
        {user ? <MyProjects /> : <Welcome />}
        <Explore loggedIn={!!user} />
      </main>
      <footer className={styles.footer}>
        <Link to="/gizlilik">Gizlilik</Link> · <Link to="/iletisim">İletişim</Link>
      </footer>
    </div>
  );
};
