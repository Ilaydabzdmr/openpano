import { useSyncExternalStore } from 'react';
import { ViewportPortal, useViewport } from '@xyflow/react';
import { colorFor, useClient } from './context';

/** Other people's pointers, drawn in board coordinates so they stay put while panning. */
export const Cursors = () => {
  const client = useClient();
  useSyncExternalStore(client.subscribeEphemeral, client.getEphVersion);
  const { zoom } = useViewport();
  return (
    <ViewportPortal>
      {[...client.cursors].map(([id, pos]) => {
        const peer = client.peers.find((p) => p.id === id);
        if (!peer || id === client.clientId) return null;
        const color = colorFor(id);
        return (
          <div key={id} className="cursor" data-testid={`cursor-${peer.name}`} style={{ transform: `translate(${pos.x}px, ${pos.y}px) scale(${1 / zoom})` }}>
            <svg width="16" height="18" viewBox="0 0 18 20" aria-hidden="true">
              <path d="M1 1l6.5 17 2.6-7.1L17 8.3z" fill={color} stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" />
            </svg>
            <span style={{ background: color }}>{peer.name}</span>
          </div>
        );
      })}
    </ViewportPortal>
  );
};
