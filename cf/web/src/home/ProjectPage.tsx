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
            <p>This project was not found.</p>
            <Link to="/" className={homeStyles.primary}>
              Back to home
            </Link>
          </div>
        ) : state === 'error' || !data ? (
          <div className={homeStyles.state} role="alert">
            <p>The project could not be loaded.</p>
            <button type="button" className={homeStyles.secondary} onClick={load}>
              Try again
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
                Owner: {data.owner.name} · {data.boardCount} {data.boardCount === 1 ? 'board' : 'boards'} · updated {ago(data.updatedAt)}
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
                    Open board
                  </Link>
                ) : null}
              </div>
              <p role="status" className={styles.notice}>
                {notice}
              </p>
            </header>
            {!data.myRole ? <p className={styles.readOnly}>You are viewing this project read-only.</p> : null}
            <section aria-labelledby="boards-h" className={homeStyles.section}>
              <h2 id="boards-h" className={homeStyles.h2}>
                Boards
              </h2>
              {data.boards.length === 0 ? (
                <p className={homeStyles.meta}>This project has no boards yet.</p>
              ) : (
                <div className={homeStyles.grid}>
                  {data.boards.map((b) => (
                    <Link key={b.id} to={`/pano/${b.id}`} className={homeStyles.card} data-testid="board-card">
                      <h3 className={homeStyles.cardTitle}>{b.title}</h3>
                      <p className={homeStyles.meta}>updated {ago(b.updatedAt)}</p>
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
