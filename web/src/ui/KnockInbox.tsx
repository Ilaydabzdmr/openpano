import { useClient } from './context';

/** For the owner and administrators: people waiting at the door, with a live list. */
export const KnockInbox = () => {
  const client = useClient();
  if (!client.canManage || client.knocks.length === 0) return null;
  return (
    <aside className="knock-inbox" data-testid="knock-inbox" aria-label="People at the door">
      <strong>At the door</strong>
      <ul>
        {client.knocks.map((k) => (
          <li key={k.id} data-testid="knock-item">
            <span className="knock-name">{k.name}</span>
            <button type="button" data-testid="knock-admit" onClick={() => client.admit(k.id)}>İçeri al</button>
            <button type="button" className="danger" data-testid="knock-deny" onClick={() => client.deny(k.id)}>Reddet</button>
          </li>
        ))}
      </ul>
    </aside>
  );
};
