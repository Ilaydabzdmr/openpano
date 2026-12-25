import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { myProjects, type Project } from './api';
import { Problem, Skeletons } from './Bits';
import styles from './Home.module.css';
import { ProjectCard } from './ProjectCard';
import { ProjectMenu, type MenuAt } from './ProjectMenu';

type Filter = 'all' | 'owner' | 'member';
const FILTERS: [Filter, string][] = [
  ['all', 'All'],
  ['owner', 'Owned by me'],
  ['member', 'Member'],
];

export const MyProjects = () => {
  const [list, setList] = useState<Project[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const load = useCallback(() => {
    setFailed(false);
    setList(null);
    myProjects().then(setList, () => setFailed(true));
  }, []);
  useEffect(load, [load]);

  const shown = (list ?? []).filter((p) => filter === 'all' || (filter === 'owner' ? p.myRole === 'owner' : p.myRole !== 'owner'));
  return (
    <section aria-labelledby="mine-h" className={styles.section}>
      <div className={styles.sectionHead}>
        <h2 id="mine-h" className={styles.h2}>
          My projects
          {list && list.length > 0 ? <span className={styles.count}>{list.length}</span> : null}
        </h2>
        <div className={styles.segment} role="group" aria-label="Project filter">
          {FILTERS.map(([key, label]) => (
            <button key={key} type="button" className={styles.segBtn} aria-pressed={filter === key} onClick={() => setFilter(key)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {failed ? (
        <Problem text="Your projects could not be loaded." action="Try again" onAction={load} />
      ) : list === null ? (
        <Skeletons n={3} />
      ) : list.length === 0 ? (
        <div className={styles.state}>
          <p>You have no projects yet.</p>
          <Link to="/yeni" className={styles.primary}>
            Create your first project
          </Link>
          <p className={styles.meta}>You can also browse public projects below.</p>
        </div>
      ) : shown.length === 0 ? (
        <div className={styles.state}>
          <p>No projects match this filter.</p>
          <button type="button" className={styles.secondary} onClick={() => setFilter('all')}>
            Show all
          </button>
        </div>
      ) : (
        <div className={styles.grid}>
          {shown.map((p) => (
            <ProjectCard key={p.id} project={p} variant="mine" onMenu={p.myRole === 'owner' ? (x, y) => setMenu({ project: p, x, y }) : undefined} />
          ))}
          <Link to="/yeni" className={styles.newCard}>
            + New project
          </Link>
        </div>
      )}
      {menu ? (
        <ProjectMenu
          at={menu}
          onClose={closeMenu}
          onChanged={(id, patch) => setList((l) => l && l.map((x) => (x.id === id ? { ...x, ...patch } : x)))}
          onDeleted={(id) => setList((l) => l && l.filter((x) => x.id !== id))}
        />
      ) : null}
    </section>
  );
};
