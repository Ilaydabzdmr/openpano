import { useClient } from './context';

const DoorIcon = () => (
  <svg viewBox="0 0 48 48" width="56" height="56" aria-hidden="true">
    <rect x="11" y="5" width="26" height="38" rx="2.5" fill="#e8f0fe" stroke="#1a73e8" strokeWidth="2.5" />
    <circle cx="31" cy="25" r="2.2" fill="#1a73e8" />
    <path d="M6 43h36" stroke="#1a73e8" strokeWidth="2.5" strokeLinecap="round" />
  </svg>
);

/** What a visitor sees until the owner lets them in: knock, wait, or the answer "no". */
export const Door = ({ board, onSignOut }: { board: string; onSignOut: () => void }) => {
  const client = useClient();
  const waiting = client.door === 'waiting';
  const owner = client.doorOwner;
  return (
    <div className="door" role="region" aria-labelledby="door-title" data-testid="door" data-door={client.door}>
      <div className={`door-icon${waiting ? ' knocking' : ''}`}><DoorIcon /></div>
      <h2 id="door-title">{board}</h2>
      <p>
        {owner ? <>This board belongs to <strong>{owner}</strong>. </> : <>This board has no owner yet; an administrator can let you in. </>}
        Knock to ask to come in. Once let in you stay until you leave (a short drop is forgiven) or 8 hours pass.
      </p>
      {waiting ? (
        <div className="door-status" aria-live="polite" data-testid="door-waiting">
          Knocked, waiting for an answer…
          <button type="button" className="link" data-testid="door-cancel" onClick={() => client.cancelKnock()}>Take it back</button>
        </div>
      ) : (
        <>
          {client.door === 'rejected' && <p className="door-denied" role="status" data-testid="door-rejected">The owner turned you away. You can knock again later.</p>}
          {client.doorLimited > 0 && <p className="door-denied" role="status" data-testid="door-limited">Too many knocks. Try again in {client.doorLimited}s.</p>}
          {client.status !== 'online' && client.door === 'connecting' ? <p className="hint">Connecting…</p> : (
            <button type="button" data-testid="door-knock" disabled={client.door === 'connecting'} onClick={() => client.knock()}>
              {client.door === 'rejected' ? 'Knock again' : 'Knock'}
            </button>
          )}
        </>
      )}
      <button type="button" className="link" onClick={() => { history.replaceState(null, '', location.pathname); onSignOut(); }}>Sign out</button>
    </div>
  );
};
