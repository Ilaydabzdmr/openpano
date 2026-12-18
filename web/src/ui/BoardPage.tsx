import { useEffect, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { useSyncExternalStore } from 'react';
import { BoardClient, randomId } from '../sync/client';
import { wsUrl } from '../config';
import { Board } from './Board';
import { Door } from './Door';
import { KnockInbox } from './KnockInbox';
import { BoardIdContext, ClientContext, useClient } from './context';

/** Owns the connection for one board and gives it to the tree below. */
export const BoardPage = ({ board, name, onSignOut }: { board: string; name: string; onSignOut: () => void }) => {
  const [client, setClient] = useState<BoardClient | null>(null);
  const [branch, setBranch] = useState(() => new URLSearchParams(location.search).get('branch') || 'main');

  /** Each branch is its own live board, so switching means connecting to another one. */
  const switchBranch = (next: string) => {
    const q = new URLSearchParams(location.search);
    if (next === 'main') q.delete('branch');
    else q.set('branch', next);
    history.replaceState(null, '', `?${q}`);
    setBranch(next);
  };

  useEffect(() => {
    const c = new BoardClient({ url: wsUrl(board, branch), clientId: randomId('u'), name });
    c.connect();
    // Test hook (dev builds only): lets the browser tests cut and restore the connection.
    if (import.meta.env.DEV) (window as unknown as { __pano: unknown }).__pano = { client: c, offline: () => c.close(), online: () => c.connect() };
    setClient(c);
    return () => c.close();
  }, [board, name, branch]);

  if (!client) return null;
  return (
    <ClientContext.Provider value={client}>
      <Gate board={board} branch={branch} onBranch={switchBranch} onSignOut={onSignOut} />
    </ClientContext.Provider>
  );
};

/** Shows the door until the server lets us in, then the board. */
const Gate = ({ board, branch, onBranch, onSignOut }: { board: string; branch: string; onBranch: (b: string) => void; onSignOut: () => void }) => {
  const client = useClient();
  useSyncExternalStore(client.subscribeEphemeral, client.getEphVersion);
  if (client.door !== 'open' && !(client.door === 'connecting' && client.everSynced)) return <Door board={board} onSignOut={onSignOut} />;
  return (
    <ClientContext.Provider value={client}>
      <BoardIdContext.Provider value={board}>
      <ReactFlowProvider>
        <Board board={board} branch={branch} onBranch={onBranch} onSignOut={onSignOut} />
        <KnockInbox />
      </ReactFlowProvider>
      </BoardIdContext.Provider>
    </ClientContext.Provider>
  );
};
