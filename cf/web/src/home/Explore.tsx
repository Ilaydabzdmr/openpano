import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { explore, loginUrl, type Project, type Sort } from './api';
import { Problem, Skeletons } from './Bits';
import styles from './Home.module.css';
import { ProjectCard } from './ProjectCard';
import { ProjectMenu, type MenuAt } from './ProjectMenu';

const SORTS: [Sort, string][] = [
  ['updated', 'Recently updated'],
  ['boards', 'Most boards'],
  ['name', 'Name'],
];

/* Az proje varken ızgara boş kalmasın: yeni proje daveti ve katılım adımları. */
const Invite = ({ loggedIn }: { loggedIn: boolean }) => (
  <>
    <Link to={loggedIn ? '/yeni' : loginUrl('/yeni')} className={styles.inviteCard} aria-label="Start a public project">
      <svg className={styles.inviteArt} viewBox="0 0 240 64" aria-hidden="true" focusable="false">
        <path d="M54 32C90 32 90 16 126 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray="4 4" className={styles.inviteLine} />
        <path d="M54 32C90 32 90 50 126 50" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray="4 4" className={styles.inviteLine} />
        <rect x="18" y="20" width="36" height="24" rx="4" fill="currentColor" fillOpacity="0.16" stroke="currentColor" />
        <rect x="126" y="6" width="36" height="20" rx="4" fill="none" stroke="currentColor" strokeDasharray="3 3" className={styles.artFloat} />
        <rect x="126" y="40" width="36" height="20" rx="4" fill="none" stroke="currentColor" strokeDasharray="3 3" className={styles.artFloat2} />
        <path d="M36 27v10M31 32h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
      <strong>Start a public project</strong>
      <span className={styles.meta}>Others can find it here and ask to join.</span>
    </Link>
    <ol className={styles.steps} aria-label="How joining works">
      <li>
        <b>Open</b> a project you like
      </li>
      <li>
        <b>Ask</b> to join with a short note
      </li>
      <li>
        <b>Work</b> together on its boards
      </li>
    </ol>
  </>
);

export const Explore = ({ loggedIn }: { loggedIn: boolean }) => {
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>('updated');
  const [list, setList] = useState<Project[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  useEffect(() => {
    const t = window.setTimeout(() => setQ(input), 300);
    return () => window.clearTimeout(t);
  }, [input]);

  const load = useCallback(() => {
    const mine = ++seq.current;
    setFailed(false);
    setMoreFailed(false);
    setList(null);
    explore(q, sort, null).then(
      (r) => {
        if (mine !== seq.current) return;
        setList(r.projects);
        setCursor(r.nextCursor);
      },
      () => mine === seq.current && setFailed(true),
    );
  }, [q, sort]);
  useEffect(load, [load]);

  const more = () => {
    if (!cursor) return;
    const mine = seq.current;
    setBusy(true);
    setMoreFailed(false);
    explore(q, sort, cursor)
      .then((r) => {
        if (mine !== seq.current) return;
        setList((l) => [...(l ?? []), ...r.projects]);
        setCursor(r.nextCursor);
      })
      .catch(() => setMoreFailed(true))
      .finally(() => setBusy(false));
  };

  return (
    <section id="explore" aria-labelledby="explore-h" className={`${styles.section} ${loggedIn ? styles.exStage : ''}`}>
      <div className={styles.exLabel}>Explore</div>
      <h2 id="explore-h" className={styles.h2}>
        Browse public projects
      </h2>
      <p className={styles.exText}>Projects anyone can see. Open one you like and ask to join.</p>
      <div className={styles.searchRow}>
        <input type="search" className={styles.search} aria-label="Search public projects" placeholder="Search public projects..." value={input} onChange={(e) => setInput(e.target.value)} />
        <label className={styles.sortLabel}>
          Sort by:
          <select className={styles.select} value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            {SORTS.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className={styles.srOnly} aria-live="polite">
        {list ? `${list.length} public projects listed` : ''}
      </p>
      {failed ? (
        <Problem text="Public projects could not be loaded." action="Try again" onAction={load} />
      ) : list === null ? (
        <Skeletons n={6} />
      ) : list.length === 0 && q.trim() ? (
        <div className={styles.state}>
          <p>No public project matches '{q.trim()}'.</p>
          <button type="button" className={styles.secondary} onClick={() => setInput('')}>
            Clear search
          </button>
        </div>
      ) : (
        <>
          <div className={styles.grid}>
            {list.map((p) => (
              <ProjectCard key={p.id} project={p} variant="explore" onMenu={(x, y) => setMenu({ project: p, x, y })} />
            ))}
            {!q.trim() && list.length < 3 ? <Invite loggedIn={loggedIn} /> : null}
          </div>
          {menu ? (
            <ProjectMenu
              at={menu}
              onClose={closeMenu}
              onChanged={(id, patch) => setList((l) => l && l.map((x) => (x.id === id ? { ...x, ...patch } : x)))}
              onDeleted={(id) => setList((l) => l && l.filter((x) => x.id !== id))}
            />
          ) : null}
          {moreFailed ? <Problem text="Could not load more." action="Try again" onAction={more} /> : null}
          {cursor && !moreFailed ? (
            <div className={styles.center}>
              <button type="button" className={styles.secondary} onClick={more} disabled={busy}>
                {busy ? 'Loading...' : 'Show more'}
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
};
