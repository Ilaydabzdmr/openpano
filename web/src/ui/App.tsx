import { useState } from 'react';
import { BoardPage } from './BoardPage';

const params = new URLSearchParams(location.search);

const randomName = () => `Guest ${Math.floor(Math.random() * 900 + 100)}`;

/** Join screen. ?board=...&name=... skips it (handy for opening several tabs). */
export const App = () => {
  const [session, setSession] = useState<{ board: string; name: string } | null>(() => {
    const board = params.get('board');
    return board ? { board, name: params.get('name') || randomName() } : null;
  });
  const [board, setBoard] = useState('demo');
  const [name, setName] = useState(localStorage.getItem('pano-name') ?? randomName());

  if (session) return <BoardPage board={session.board} name={session.name} />;
  return (
    <form
      className="join"
      onSubmit={(e) => {
        e.preventDefault();
        localStorage.setItem('pano-name', name);
        const q = new URLSearchParams({ board, name });
        history.replaceState(null, '', `?${q}`);
        setSession({ board, name });
      }}
    >
      <h1>pano-playground</h1>
      <label>
        Board
        <input value={board} onChange={(e) => setBoard(e.target.value.replace(/[^A-Za-z0-9_-]/g, ''))} maxLength={64} required />
      </label>
      <label>
        Your name
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} required />
      </label>
      <button type="submit">Join</button>
      <p className="hint">No accounts here. Open the same board in two tabs to try it.</p>
    </form>
  );
};
