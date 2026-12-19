import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { myProjects, type Project } from './api';
import { Problem, Skeletons } from './Bits';
import styles from './Home.module.css';
import { ProjectCard } from './ProjectCard';

type Filter = 'all' | 'owner' | 'member';
const FILTERS: [Filter, string][] = [
  ['all', 'Hepsi'],
  ['owner', 'Sahibi olduğum'],
  ['member', 'Üyesi olduğum'],
];

export const MyProjects = () => {
  const [list, setList] = useState<Project[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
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
          Projelerim
        </h2>
        <div className={styles.segment} role="group" aria-label="Proje filtresi">
          {FILTERS.map(([key, label]) => (
            <button key={key} type="button" className={styles.segBtn} aria-pressed={filter === key} onClick={() => setFilter(key)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {failed ? (
        <Problem text="Projelerin yüklenemedi." action="Tekrar dene" onAction={load} />
      ) : list === null ? (
        <Skeletons n={3} />
      ) : list.length === 0 ? (
        <div className={styles.state}>
          <p>Henüz projen yok.</p>
          <Link to="/yeni" className={styles.primary}>
            İlk projeni oluştur
          </Link>
          <p className={styles.meta}>Aşağıdan açık projelere de göz atabilirsin.</p>
        </div>
      ) : shown.length === 0 ? (
        <div className={styles.state}>
          <p>Bu filtrede proje yok.</p>
          <button type="button" className={styles.secondary} onClick={() => setFilter('all')}>
            Hepsini göster
          </button>
        </div>
      ) : (
        <div className={styles.grid}>
          {shown.map((p) => (
            <ProjectCard key={p.id} project={p} variant="mine" />
          ))}
          <Link to="/yeni" className={styles.newCard}>
            + Yeni proje
          </Link>
        </div>
      )}
    </section>
  );
};
