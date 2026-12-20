import { Link } from 'react-router-dom';

import styles from './Privacy.module.css';

/** Public privacy page (/privacy): visible without logging in. */
export const Privacy = () => (
  <main className={styles.page}>
    <article className={styles.card}>
      <Link className={styles.back} to="/">
        ← Home
      </Link>
      <h1>Privacy</h1>
      <p className={styles.date}>Last updated: December 19, 2026</p>

      <h2>What data we keep</h2>
      <ul>
        <li>Your email address.</li>
        <li>If you sign in with Google, your name, email and profile picture.</li>
        <li>The content and version history of the boards you create.</li>
      </ul>

      <h2>Where it is stored</h2>
      <ul>
        <li>Account and sign-in details are stored in Supabase Auth (eu-central-1, Frankfurt).</li>
        <li>Boards and version history are stored on Cloudflare Durable Objects.</li>
      </ul>

      <h2>What we use it for</h2>
      <p>Only to let you sign in and to make your boards work. It is not used for anything else.</p>

      <h2>Sharing</h2>
      <p>Your data is not shared with anyone and is never sold. There are no ads and no tracking.</p>

      <h2>Cookies</h2>
      <p>Only the information that keeps you signed in is stored. No other cookies or trackers are used.</p>

      <h2>Deletion requests</h2>
      <p>
        To have your account and data deleted, write to us through the <Link to="/contact?subject=silme">contact page</Link>.
      </p>

      <h2>Contact messages</h2>
      <p>
        The name, email and message you write in the contact form are stored only to reply to you. If you want them deleted, write through the{' '}
        <Link to="/contact?subject=silme">contact page</Link> and the message will be removed.
      </p>
    </article>
  </main>
);
