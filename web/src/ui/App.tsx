import { useEffect, useState } from 'react';
import { loadMe, login, logout, register, type Me } from '../auth';
import { BoardPage } from './BoardPage';
import { Login } from './Login';

const params = new URLSearchParams(location.search);

/** Sign-in first, then the board picker. ?board=... skips the picker (handy for opening several tabs). */
export const App = () => {
  const [me, setMe] = useState<Me | null>(null);
  const [failed, setFailed] = useState('');
  const [board, setBoard] = useState<string | null>(() => params.get('board'));
  const [pick, setPick] = useState('demo');

  useEffect(() => {
    loadMe().then(setMe, (e) => setFailed(e instanceof Error ? e.message : 'server unreachable'));
  }, []);

  if (failed) return <p className="join" role="alert">{failed}</p>;
  if (!me) return null;
  if (!me.user) return <Login me={me} onLogin={login} onRegister={register} onDone={setMe} />;

  const user = me.user;
  const signOut = async () => {
    await logout();
    history.replaceState(null, '', location.pathname);
    setBoard(null);
    setMe(await loadMe());
  };

  if (board) return <BoardPage board={board} name={user.username} onSignOut={signOut} />;
  return (
    <form
      className="join"
      onSubmit={(e) => {
        e.preventDefault();
        history.replaceState(null, '', `?${new URLSearchParams({ board: pick })}`);
        setBoard(pick);
      }}
    >
      <h1>pano-playground</h1>
      <p className="hint" data-testid="whoami">Signed in as <strong>{user.username}</strong>{user.admin ? ' (admin)' : ''}</p>
      <label>
        Board
        <input value={pick} onChange={(e) => setPick(e.target.value.replace(/[^A-Za-z0-9_-]/g, ''))} maxLength={64} required />
      </label>
      <button type="submit">Open</button>
      <button type="button" className="link" data-testid="signout" onClick={() => void signOut()}>Sign out</button>
      <p className="hint">A new board is yours. Someone else's board asks you to knock first.</p>
    </form>
  );
};
