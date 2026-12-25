import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';

import { useAuth } from '../auth';
import { ago, ApiError, projectDetail, type JoinStatus, type ProjectDetail } from './api';
import { VisibilityBadge } from './Bits';
import homeStyles from './Home.module.css';
import { FileExplorer } from './FileExplorer';
import { JoinAction } from './JoinAction';
import { renameBoard, deleteBoard } from '../board/api';
import { People } from './ProjectMenu';
import { ProposalsSection } from './ProposalsSection';
import styles from './Project.module.css';
import { Skeletons } from './Bits';
import { TopBar } from './TopBar';

type BoardRow = { id: string; title: string; updatedAt: number };

/* Pano kartına sağ tık: sahip ve üyeler görünür; Rename/Delete yalnız projenin sahibine. */
const BoardMenu = ({ board, project, x, y, onClose, onChanged }: { board: BoardRow; project: ProjectDetail; x: number; y: number; onClose: () => void; onChanged: () => void }) => {
  const box = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const [pos, setPos] = useState({ left: x, top: y });
  const isOwner = project.myRole === 'owner';
  const isRoot = board.id === project.id;
  useLayoutEffect(() => {
    const r = box.current?.getBoundingClientRect();
    if (r) setPos({ left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) });
  }, [x, y]);
  useEffect(() => {
    const away = (e: Event) => !box.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', key);
    window.addEventListener('resize', onClose);
    window.addEventListener('scroll', onClose, true);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', key);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('scroll', onClose, true);
    };
  }, [onClose]);
  const item = (label: string, run: () => void, danger = false) => (
    <button type="button" role="menuitem" className={homeStyles.menuItem} data-danger={danger || undefined} onClick={run}>
      {label}
    </button>
  );
  const rename = async () => {
    const t = window.prompt('Board name', board.title)?.trim();
    onClose();
    if (t && t !== board.title) await renameBoard(board.id, t).then(onChanged, () => undefined);
  };
  const remove = async () => {
    const ok = window.confirm(isRoot ? `Delete the whole project "${project.name}"?` : `Delete board "${board.title}"?`);
    onClose();
    if (ok) await deleteBoard(board.id).then(() => (isRoot ? navigate('/') : onChanged()), () => undefined);
  };
  return (
    <div ref={box} className={homeStyles.menu} role="menu" aria-label={`${board.title} actions`} style={pos} onContextMenu={(e) => e.preventDefault()} data-testid="board-menu">
      {item('Open', () => navigate(`/pano/${board.id}`))}
      {isOwner ? item('Rename', () => void rename()) : null}
      <div className={homeStyles.menuSep} role="separator" />
      <People projectId={project.id} owner={project.owner?.name} />
      {isOwner ? (
        <>
          <div className={homeStyles.menuSep} role="separator" />
          {item(isRoot ? 'Delete project' : 'Delete board', () => void remove(), true)}
        </>
      ) : null}
    </div>
  );
};

export const ProjectPage = () => {
  const { id = '' } = useParams();
  const { user } = useAuth();
  const [data, setData] = useState<ProjectDetail | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'missing' | 'error'>('loading');
  const [notice, setNotice] = useState('');
  const [bmenu, setBmenu] = useState<{ board: BoardRow; x: number; y: number } | null>(null);
  const closeBmenu = useCallback(() => setBmenu(null), []);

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
                    <Link key={b.id} to={`/pano/${b.id}`} className={homeStyles.card}
                      data-testid="board-card"
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setBmenu({ board: b, x: e.clientX, y: e.clientY });
                      }}
                    >
                      <h3 className={homeStyles.cardTitle}>{b.title}</h3>
                      <p className={homeStyles.meta}>updated {ago(b.updatedAt)}</p>
                    </Link>
                  ))}
                </div>
              )}
            </section>
            {bmenu ? <BoardMenu board={bmenu.board} project={data} x={bmenu.x} y={bmenu.y} onClose={closeBmenu} onChanged={load} /> : null}
            {data.myRole ? <ProposalsSection projectId={data.id} canOpen={['owner', 'maintainer', 'editor'].includes(data.myRole)} /> : null}
            <FileExplorer projectId={data.id} canWrite={data.myRole === 'owner' || data.myRole === 'maintainer' || data.myRole === 'editor'} />
          </>
        )}
      </main>
    </div>
  );
};
