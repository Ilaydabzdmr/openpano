import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { getProposal, listProposals, mergeProposal, reviewOn, setProposalState, type ProposalView } from '../../home/proposalsApi';
import styles from './Board.module.css';

type Props = { boardId: string; projectId: string; branch: string };

/**
 * Önerinin dalına giren yetkili kişiye (sahip/bakımcı) sağ üstte Merge ve Reject düğmeleri.
 * Dalın açık önerisi aranır; yetki sunucunun `can` alanından gelir, yetkisi yoksa hiçbir şey çizilmez.
 */
export const BranchDecision = ({ boardId, projectId, branch }: Props) => {
  const navigate = useNavigate();
  const [view, setView] = useState<ProposalView | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [reworking, setReworking] = useState(false);
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');

  useEffect(() => {
    let live = true;
    setView(null);
    void (async () => {
      const l = await listProposals(projectId, 'open');
      const row = l.ok ? l.data.proposals.find((p) => p.branch === branch) : undefined;
      if (!row) return;
      const v = await getProposal(projectId, row.id);
      if (live && v.ok) setView(v.data);
    })();
    return () => {
      live = false;
    };
  }, [projectId, branch]);

  if (!view || (!view.can.merge.ok && !view.can.close && !view.can.review)) return null;
  const n = view.proposal.id;
  const done = (text: string) => {
    navigate(`/pano/${boardId}`, { state: { notice: text } });
  };

  const merge = async () => {
    if (!view.head) return;
    setBusy(true);
    const r = await mergeProposal(projectId, n, view.head);
    setBusy(false);
    if (r.ok) done('Merged into Main.');
    else setMsg(r.code === 'conflicts' || r.conflicts?.length ? 'Conflicts: resolve them on the proposal page.' : r.error);
  };
  const reject = async () => {
    setBusy(true);
    const r = await setProposalState(projectId, n, 'close', reason.trim());
    setBusy(false);
    if (r.ok) done('Suggestion rejected.');
    else setMsg(r.error);
  };

  const rework = async () => {
    if (!view.head) return;
    setBusy(true);
    const r = await reviewOn(projectId, n, 'changes_requested', view.head, note.trim() || 'Please rework this.');
    setBusy(false);
    if (r.ok) done('Sent back for rework.');
    else setMsg(r.error);
  };

  return (
    <span style={{ display: 'flex', gap: 8, alignItems: 'center' }} data-testid="branch-decision">
      {msg ? <span role="alert">{msg}</span> : null}
      <button type="button" className={styles.historyPrimary} disabled={busy || !view.can.merge.ok} title={view.can.merge.ok ? 'Merge this suggestion into Main' : view.can.merge.error} onClick={merge}>
        Merge
      </button>
      {view.can.review ? (
        <span style={{ position: 'relative' }}>
          <button type="button" className={styles.textButton} disabled={busy} aria-expanded={reworking} onClick={() => setReworking((o) => !o)}>
            Rework
          </button>
          {reworking ? (
            <span style={{ position: 'absolute', right: 0, top: '100%', zIndex: 30, display: 'flex', flexDirection: 'column', gap: 6, padding: 10, width: 260, background: 'var(--surface, #1a1f2b)', border: '1px solid var(--border, #333)', borderRadius: 8 }}>
              <textarea aria-label="What should change?" placeholder="What should change? (optional)" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
              <button type="button" className={styles.historyPrimary} disabled={busy} onClick={rework}>
                Send back
              </button>
            </span>
          ) : null}
        </span>
      ) : null}
      {view.can.close ? (
        <button type="button" className={styles.textButton} disabled={busy} aria-haspopup="dialog" onClick={() => setRejecting(true)}>
          Reject
        </button>
      ) : null}
      {rejecting ? (
        <div className={styles.decisionScrim} onMouseDown={(e) => e.target === e.currentTarget && setRejecting(false)}>
          <form
            className={styles.decisionDialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="reject-title"
            data-testid="reject-dialog"
            onKeyDown={(e) => e.key === 'Escape' && setRejecting(false)}
            onSubmit={(e) => {
              e.preventDefault();
              void reject();
            }}
          >
            <h2 id="reject-title" className={styles.decisionTitle}>
              Reject this suggestion?
            </h2>
            <p className={styles.decisionHint}>The author is notified. A reason helps them, but you can leave it empty.</p>
            <textarea className={styles.decisionText} aria-label="Reason (optional)" placeholder="Reason (optional)" rows={4} maxLength={500} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
            <div className={styles.decisionActions}>
              <button type="button" className={styles.textButton} onClick={() => setRejecting(false)}>
                Cancel
              </button>
              <button type="submit" className={styles.decisionDanger} disabled={busy} data-testid="reject-confirm">
                Reject
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </span>
  );
};
