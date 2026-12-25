import { useEffect } from 'react';
import { Link } from 'react-router-dom';

import { useAuth } from '../auth';
import { ContactSection } from './ContactSection';
import { Explore } from './Explore';
import styles from './Home.module.css';
import { MyProjects } from './MyProjects';
import { TopBar } from './TopBar';
import { Welcome } from './Welcome';

export const Home = () => {
  const { user } = useAuth();
  useEffect(() => {
    document.title = user ? 'openpano' : 'openpano - Work together. Lose nothing.';
  }, [user]);
  return (
    <div className={styles.page}>
      <TopBar />
      {user ? (
        <main className={`${styles.content} ${styles.ambient}`}>
          <MyProjects />
          <Explore loggedIn />
        </main>
      ) : (
        <main className={styles.main}>
          <Welcome />
          <div className={styles.content}>
            <Explore loggedIn={false} />
          </div>
          <ContactSection />
        </main>
      )}
      <footer className={styles.footer}>
        <Link to="/privacy">Privacy</Link> · {user ? <Link to="/contact">Contact</Link> : <a href="#contact">Contact</a>}
      </footer>
    </div>
  );
};
