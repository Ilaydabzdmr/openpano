import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { getProposal, listProposals, mergeProposal, setProposalState, type ProposalView } from '../../home/proposalsApi';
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

  if (!view || (!view.can.merge.ok && !view.can.close)) return null;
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
    const r = await setProposalState(projectId, n, 'close');
    setBusy(false);
    if (r.ok) done('Suggestion rejected.');
    else setMsg(r.error);
  };

  return (
    <span style={{ display: 'flex', gap: 8, alignItems: 'center' }} data-testid="branch-decision">
      {msg ? <span role="alert">{msg}</span> : null}
      <button type="button" className={styles.historyPrimary} disabled={busy || !view.can.merge.ok} title={view.can.merge.ok ? 'Merge this suggestion into Main' : view.can.merge.error} onClick={merge}>
        Merge
      </button>
      {view.can.close ? (
        <button type="button" className={styles.textButton} disabled={busy} onClick={reject}>
          Reject
        </button>
      ) : null}
    </span>
  );
};
