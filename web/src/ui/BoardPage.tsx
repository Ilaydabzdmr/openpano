import { useEffect, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { BoardClient, randomId } from '../sync/client';
import { wsUrl } from '../config';
import { Board } from './Board';
import { ClientContext } from './context';

/** Owns the connection for one board and gives it to the tree below. */
export const BoardPage = ({ board, name }: { board: string; name: string }) => {
  const [client, setClient] = useState<BoardClient | null>(null);

  useEffect(() => {
    const c = new BoardClient({ url: wsUrl(board), clientId: randomId('u'), name });
    c.connect();
    // Test hook (dev builds only): lets the browser tests cut and restore the connection.
    if (import.meta.env.DEV) (window as unknown as { __pano: unknown }).__pano = { client: c, offline: () => c.close(), online: () => c.connect() };
    setClient(c);
    return () => c.close();
  }, [board, name]);

  if (!client) return null;
  return (
    <ClientContext.Provider value={client}>
      <ReactFlowProvider>
        <Board board={board} />
      </ReactFlowProvider>
    </ClientContext.Provider>
  );
};
