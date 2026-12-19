import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { explore, loginUrl, type Project, type Sort } from './api';
import { Problem, Skeletons } from './Bits';
import styles from './Home.module.css';
import { ProjectCard } from './ProjectCard';

const SORTS: [Sort, string][] = [
  ['updated', 'Son güncellenen'],
  ['boards', 'En çok pano'],
  ['name', 'Ada göre'],
];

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
    <section id="kesfet" aria-labelledby="explore-h" className={styles.section}>
      <h2 id="explore-h" className={styles.h2}>
        Keşfet
      </h2>
      <div className={styles.searchRow}>
        <input type="search" className={styles.search} aria-label="Açık projelerde ara" placeholder="Açık projelerde ara..." value={input} onChange={(e) => setInput(e.target.value)} />
        <label className={styles.sortLabel}>
          Sırala:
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
        {list ? `${list.length} açık proje listelendi` : ''}
      </p>
      {failed ? (
        <Problem text="Açık projeler yüklenemedi." action="Tekrar dene" onAction={load} />
      ) : list === null ? (
        <Skeletons n={6} />
      ) : list.length === 0 ? (
        q.trim() ? (
          <div className={styles.state}>
            <p>'{q.trim()}' için açık proje bulunamadı.</p>
            <button type="button" className={styles.secondary} onClick={() => setInput('')}>
              Aramayı temizle
            </button>
          </div>
        ) : (
          <div className={styles.state}>
            <p>Henüz açık proje yok. İlkini sen aç.</p>
            <Link to={loggedIn ? '/yeni' : loginUrl('/yeni')} className={styles.primary}>
              {loggedIn ? 'Açık proje oluştur' : 'Kayıt ol'}
            </Link>
          </div>
        )
      ) : (
        <>
          <div className={styles.grid}>
            {list.map((p) => (
              <ProjectCard key={p.id} project={p} variant="explore" />
            ))}
          </div>
          {moreFailed ? <Problem text="Daha fazlası yüklenemedi." action="Tekrar dene" onAction={more} /> : null}
          {cursor && !moreFailed ? (
            <div className={styles.center}>
              <button type="button" className={styles.secondary} onClick={more} disabled={busy}>
                {busy ? 'Yükleniyor...' : 'Daha fazla göster'}
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
};
