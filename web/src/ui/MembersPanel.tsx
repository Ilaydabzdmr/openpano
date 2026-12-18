import { useEffect, useState } from 'react';
import { loadMembers, saveMembers } from '../auth';

/** Owner and administrators: who may enter without knocking. One name per line. */
export const MembersPanel = ({ board, onClose }: { board: string; onClose: () => void }) => {
  const [owner, setOwner] = useState('');
  const [text, setText] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    loadMembers(board).then((m) => { setOwner(m.owner); setText(m.members.join('\n')); }, (e) => setNote(e instanceof Error ? e.message : 'failed'));
  }, [board]);

  const save = async () => {
    setNote('');
    try {
      const names = text.split(/[\s,]+/).filter(Boolean);
      const m = await saveMembers(board, names);
      setText(m.members.join('\n'));
      setNote('Saved');
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'failed');
    }
  };

  return (
    <div className="members-panel" data-testid="members-panel">
      <div className="members-head"><strong>Members</strong><button type="button" onClick={onClose} aria-label="Close">x</button></div>
      <p className="hint">Owner: <strong>{owner || 'none yet'}</strong>. Members come in without knocking.</p>
      <textarea data-testid="members-text" value={text} onChange={(e) => setText(e.target.value)} rows={5} placeholder="usernames, one per line" />
      <button type="button" data-testid="members-save" onClick={() => void save()}>Save</button>
      {note && <span className="hint" data-testid="members-note">{note}</span>}
    </div>
  );
};
