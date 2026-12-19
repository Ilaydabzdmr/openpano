import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';

import { useAuth } from '../auth';
import { ago, ApiError, projectDetail, type JoinStatus, type ProjectDetail } from './api';
import { VisibilityBadge } from './Bits';
import homeStyles from './Home.module.css';
import { FileExplorer } from './FileExplorer';
import { JoinAction } from './JoinAction';
import { ProposalsSection } from './ProposalsSection';
import styles from './Project.module.css';
import { Skeletons } from './Bits';
import { TopBar } from './TopBar';

export const ProjectPage = () => {
  const { id = '' } = useParams();
  const { user } = useAuth();
  const [data, setData] = useState<ProjectDetail | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'missing' | 'error'>('loading');
  const [notice, setNotice] = useState('');

  const load = useCallback(() => {
    setState('loading');
    projectDetail(id).then(
      (d) => {
        setData(d);
        setState('ok');
        document.title = `${d.name} · openpano`;
      },
      (e) => setState(e instanceof ApiError && e.status === 404 ? 'missing' : 'error'),
    );
  }, [id]);
  useEffect(load, [load, user?.id]);

  return (
    <div className={homeStyles.page}>
      <TopBar />
      <main className={homeStyles.content}>
        {state === 'loading' ? (
          <>
            <h1 className={homeStyles.h1}>&nbsp;</h1>
            <Skeletons n={3} />
          </>
        ) : state === 'missing' ? (
          <div className={homeStyles.state}>
            <p>Bu proje bulunamadı.</p>
            <Link to="/" className={homeStyles.primary}>
              Ana sayfaya dön
            </Link>
          </div>
        ) : state === 'error' || !data ? (
          <div className={homeStyles.state} role="alert">
            <p>Proje yüklenemedi.</p>
            <button type="button" className={homeStyles.secondary} onClick={load}>
              Tekrar dene
            </button>
          </div>
        ) : (
          <>
            <header className={styles.head}>
              <div className={styles.headRow}>
                <h1 className={homeStyles.h1}>{data.name}</h1>
                <VisibilityBadge visibility={data.visibility} />
              </div>
              {data.description ? <p className={homeStyles.lead}>{data.description}</p> : null}
              <p className={homeStyles.meta}>
                Sahip: {data.owner.name} · {data.boardCount} pano · güncellendi: {ago(data.updatedAt)}
              </p>
              <div className={styles.actionRow}>
                <JoinAction
                  projectId={data.id}
                  loggedIn={!!user}
                  myRole={data.myRole}
                  joinStatus={data.joinStatus}
                  onChanged={(s: JoinStatus) => setData({ ...data, joinStatus: s })}
                  onNotice={setNotice}
                />
                {data.myRole ? (
                  <Link to={`/pano/${data.id}`} className={homeStyles.secondary}>
                    Panoyu aç
                  </Link>
                ) : null}
              </div>
              <p role="status" className={styles.notice}>
                {notice}
              </p>
            </header>
            {!data.myRole ? <p className={styles.readOnly}>Bu projeyi salt okunur görüyorsun.</p> : null}
            <section aria-labelledby="boards-h" className={homeStyles.section}>
              <h2 id="boards-h" className={homeStyles.h2}>
                Panolar
              </h2>
              {data.boards.length === 0 ? (
                <p className={homeStyles.meta}>Bu projede henüz pano yok.</p>
              ) : (
                <div className={homeStyles.grid}>
                  {data.boards.map((b) => (
                    <Link key={b.id} to={`/pano/${b.id}`} className={homeStyles.card} data-testid="board-card">
                      <h3 className={homeStyles.cardTitle}>{b.title}</h3>
                      <p className={homeStyles.meta}>güncellendi: {ago(b.updatedAt)}</p>
                    </Link>
                  ))}
                </div>
              )}
            </section>
            {data.myRole ? <ProposalsSection projectId={data.id} canOpen={['owner', 'maintainer', 'editor'].includes(data.myRole)} /> : null}
            <FileExplorer projectId={data.id} canWrite={data.myRole === 'owner' || data.myRole === 'maintainer' || data.myRole === 'editor'} />
          </>
        )}
      </main>
    </div>
  );
};
