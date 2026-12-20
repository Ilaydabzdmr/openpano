import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { ago } from './api';
import { branchesOf, listProposals, openProposal, type PState, type ProposalRow } from './proposalsApi';
import styles from './Proposal.module.css';

const LABEL: Record<PState, string> = { open: 'open', merged: 'merged', closed: 'closed' };

/** Proposal list on the project page and the "Open a proposal" form. Members only (the server agrees). */
export const ProposalsSection = ({ projectId, canOpen }: { projectId: string; canOpen: boolean }) => {
  const [rows, setRows] = useState<ProposalRow[] | null>(null);
  const [filter, setFilter] = useState<PState | ''>('open');
  const [forming, setForming] = useState(false);
  const [branches, setBranches] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [branch, setBranch] = useState('');
  const [err, setErr] = useState('');

  const load = useCallback(() => {
    listProposals(projectId, filter || undefined).then((r) => setRows(r.ok ? r.data.proposals : []));
  }, [projectId, filter]);
  useEffect(load, [load]);

  const toggle = () => {
    setForming(!forming);
    if (!forming) branchesOf(projectId).then((b) => (setBranches(b), setBranch((cur) => cur || b[0] || '')));
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    const r = await openProposal(projectId, { title, body, branch });
    if (!r.ok) return setErr(r.code === 'exists' ? 'There is already an open proposal for this branch.' : r.error);
    setForming(false);
    setTitle('');
    setBody('');
    load();
  };

  return (
    <section aria-labelledby="props-h" className={styles.section} data-testid="proposals">
      <div className={styles.sectionBar}>
        <h2 id="props-h" className={styles.h2}>
          Proposals
        </h2>
        <select value={filter} onChange={(e) => setFilter(e.target.value as PState | '')} aria-label="Filter by status" className={styles.select}>
          <option value="open">Open</option>
          <option value="merged">Merged</option>
          <option value="closed">Closed</option>
          <option value="">All</option>
        </select>
        {canOpen ? (
          <button type="button" className={styles.btnPrimary} onClick={toggle} data-testid="prop-new">
            {forming ? 'Cancel' : 'Open a proposal'}
          </button>
        ) : null}
      </div>
      {forming ? (
        <form className={styles.form} onSubmit={(e) => void submit(e)} data-testid="prop-form">
          <label>
            Branch
            <select value={branch} onChange={(e) => setBranch(e.target.value)} required>
              {branches.length === 0 ? <option value="">Create a branch first (board, History)</option> : null}
              {branches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </label>
          <label>
            Title
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required />
          </label>
          <label>
            Description
            <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={3} maxLength={5000} />
          </label>
          <p role="alert" className={styles.err}>
            {err}
          </p>
          <button type="submit" className={styles.btnPrimary} disabled={!branch || !title.trim()}>
            Open proposal
          </button>
        </form>
      ) : null}
      {rows === null ? (
        <p className={styles.muted}>Loading</p>
      ) : rows.length === 0 ? (
        <p className={styles.muted}>No proposals in this view.</p>
      ) : (
        <ul className={styles.list}>
          {rows.map((r) => (
            <li key={r.id}>
              <Link to={`/p/${projectId}/oneri/${r.id}`} className={styles.item} data-testid="prop-row">
                <span className={`${styles.tag} ${styles[r.state]}`}>{LABEL[r.state]}</span>
                <strong className={styles.itemTitle}>
                  #{r.id} {r.title}
                </strong>
                <span className={styles.muted}>
                  {r.authorName} · branch {r.branch} · {r.comments} {r.comments === 1 ? 'comment' : 'comments'} · {ago(r.updated)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};
