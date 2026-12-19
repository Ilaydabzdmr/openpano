import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { ago } from './api';
import { branchesOf, listProposals, openProposal, type PState, type ProposalRow } from './proposalsApi';
import styles from './Proposal.module.css';

const LABEL: Record<PState, string> = { open: 'açık', merged: 'birleşti', closed: 'kapandı' };

/** Proje sayfasındaki öneri listesi ve "öneri aç" formu. Yalnız üyeler görür (sunucu da böyle). */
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
    if (!r.ok) return setErr(r.code === 'exists' ? 'Bu dal için zaten açık bir öneri var.' : r.error);
    setForming(false);
    setTitle('');
    setBody('');
    load();
  };

  return (
    <section aria-labelledby="props-h" className={styles.section} data-testid="proposals">
      <div className={styles.sectionBar}>
        <h2 id="props-h" className={styles.h2}>
          Öneriler
        </h2>
        <select value={filter} onChange={(e) => setFilter(e.target.value as PState | '')} aria-label="Duruma göre süz" className={styles.select}>
          <option value="open">Açık</option>
          <option value="merged">Birleşen</option>
          <option value="closed">Kapanan</option>
          <option value="">Hepsi</option>
        </select>
        {canOpen ? (
          <button type="button" className={styles.btnPrimary} onClick={toggle} data-testid="prop-new">
            {forming ? 'Vazgeç' : 'Öneri aç'}
          </button>
        ) : null}
      </div>
      {forming ? (
        <form className={styles.form} onSubmit={(e) => void submit(e)} data-testid="prop-form">
          <label>
            Dal
            <select value={branch} onChange={(e) => setBranch(e.target.value)} required>
              {branches.length === 0 ? <option value="">Önce bir dal oluştur (pano, Geçmiş)</option> : null}
              {branches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </label>
          <label>
            Başlık
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required />
          </label>
          <label>
            Açıklama
            <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={3} maxLength={5000} />
          </label>
          <p role="alert" className={styles.err}>
            {err}
          </p>
          <button type="submit" className={styles.btnPrimary} disabled={!branch || !title.trim()}>
            Öneriyi aç
          </button>
        </form>
      ) : null}
      {rows === null ? (
        <p className={styles.muted}>Yükleniyor</p>
      ) : rows.length === 0 ? (
        <p className={styles.muted}>Bu görünümde öneri yok.</p>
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
                  {r.authorName} · dal {r.branch} · {r.comments} yorum · {ago(r.updated)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};
