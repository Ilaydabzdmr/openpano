import { useCallback, useEffect, useRef, useState } from 'react';

import type { Conflict, DiffEntry, Pick } from '../../../../shared/content';
import type { VcEvent } from '../../../../shared/protocol';
import {
  vcBranches,
  vcCommit,
  vcCreateBranch,
  vcDeleteBranch,
  vcDiff,
  vcLog,
  vcMerge,
  vcRevert,
  type VcBranch,
  type VcLogEntry,
} from '../api';
import { authedFetch } from '../../auth';
import { openProposal } from '../../home/proposalsApi';
import styles from './Board.module.css';

type Props = {
  boardId: string;
  /** Projenin kökü; korumalı projede ana dala birleştirme yerine öneri açılır. */
  projectId: string;
  /** Bu pano projenin kök panosu mu (öneriler yalnız kökte açılır). */
  isRoot: boolean;
  branch: string;
  /** Sunucudan gelen son sürüm olayı; değişince liste 150 ms içinde yenilenir. */
  vcEvent: { n: number; event: VcEvent } | null;
  onClose: () => void;
  onSwitch: (branch: string) => void;
};

type Strategy = 'manual' | 'ours' | 'theirs' | 'lww';

const when = (t: number) => new Date(t).toLocaleString('tr-TR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const conflictKey = (c: { kind: string; id: string; field: string }) => `${c.kind}:${c.id}:${c.field}`;
const show = (v: unknown) => (v === undefined || v === null ? 'yok' : typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 80);

const diffLabel = (e: DiffEntry) =>
  `${e.type === 'added' ? 'Added' : e.type === 'removed' ? 'Removed' : 'Changed'}: ${e.kind === 'edge' ? 'connection' : (e.cardKind ?? 'card')} ${e.id.slice(0, 6)}`;

/** Sağdaki "Geçmiş" paneli: kaydet, geri dön, dallar, birleştirme ve çakışma seçimleri. */
export const HistoryPanel = ({ boardId, projectId, isRoot, branch, vcEvent, onClose, onSwitch }: Props) => {
  const [protectMain, setProtectMain] = useState(false);
  useEffect(() => {
    if (!isRoot) return;
    let live = true;
    authedFetch(`/api/p/${encodeURIComponent(projectId)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ protectMain?: boolean }>) : null))
      .then((d) => live && setProtectMain(!!d?.protectMain))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [projectId, isRoot]);
  const guarded = protectMain && isRoot && branch === 'main';
  const [log, setLog] = useState<VcLogEntry[]>([]);
  const [branches, setBranches] = useState<VcBranch[]>([]);
  const [message, setMessage] = useState('');
  const [newBranch, setNewBranch] = useState('');
  const [mergeFrom, setMergeFrom] = useState('');
  const [strategy, setStrategy] = useState<Strategy>('manual');
  const [open, setOpen] = useState<{ hash: string; entries: DiffEntry[]; truncated: boolean } | null>(null);
  const [conflicts, setConflicts] = useState<Conflict[] | null>(null);
  const [picks, setPicks] = useState<Record<string, 'ours' | 'theirs'>>({});
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const [l, b] = await Promise.all([vcLog(boardId, branch), vcBranches(boardId)]);
      if (!alive.current) return;
      setLog(l);
      setBranches(b);
    } catch (error) {
      console.error('History load failed:', error);
    }
  }, [boardId, branch]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => {
      alive.current = false;
    };
  }, [refresh]);

  // Başka sekmeden commit/dal olayı gelince yenile (150 ms toplu).
  useEffect(() => {
    if (!vcEvent) return;
    const t = window.setTimeout(() => void refresh(), 150);
    return () => window.clearTimeout(t);
  }, [vcEvent, refresh]);

  const run = async (fn: () => Promise<void>, fail: string) => {
    setBusy(true);
    setNote(null);
    try {
      await fn();
      await refresh();
    } catch (error) {
      console.error(fail, error);
      setNote(fail);
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      const r = await vcCommit(boardId, branch, message.trim() || 'Version');
      setMessage('');
      setNote(r.unchanged ? 'No changes since the last version.' : 'Version saved.');
    }, 'Kaydedilemedi.');

  const toggleDiff = (entry: VcLogEntry) =>
    run(async () => {
      if (open?.hash === entry.hash) return setOpen(null);
      const r = await vcDiff(boardId, entry.parents[0] ?? '', entry.hash);
      setOpen({ hash: entry.hash, ...r });
    }, 'Could not load changes.');

  const revert = (entry: VcLogEntry) =>
    run(async () => {
      await vcRevert(boardId, branch, entry.hash);
      setOpen(null);
      setNote('Restored.');
    }, 'Could not restore.');

  const createBranch = () =>
    run(async () => {
      const name = newBranch.trim();
      await vcCreateBranch(boardId, name, branch);
      setNewBranch('');
      onSwitch(name);
    }, 'Could not create branch (name: letters, digits, - _ .).');

  const removeBranch = (name: string) =>
    run(async () => {
      await vcDeleteBranch(boardId, name);
      if (name === branch) onSwitch('main');
    }, 'Could not delete branch.');

  /** Korumalı ana panoya birleştirme yerine: seçilen dal için öneri açar ve öneri sayfasına gider. */
  const proposeMerge = () =>
    run(async () => {
      const r = await openProposal(projectId, { title: `Merge branch ${mergeFrom} into Main`, body: '', branch: mergeFrom });
      if (!r.ok) throw new Error(r.error);
      window.location.assign(`/p/${encodeURIComponent(projectId)}/oneri/${r.data.id}`);
    }, 'Could not open the proposal.');

  const merge = (withPicks: boolean) =>
    run(async () => {
      const chosen: Pick[] = withPicks
        ? (conflicts ?? []).flatMap((c) => {
            const side = picks[conflictKey(c)];
            return side ? [{ kind: c.kind, id: c.id, ...(c.field ? { field: c.field } : {}), side }] : [];
          })
        : [];
      const r = await vcMerge(boardId, branch, mergeFrom, strategy === 'manual' ? undefined : strategy, chosen);
      if (r.applied) {
        setConflicts(null);
        setPicks({});
        setNote('Merged.');
      } else if ('upToDate' in r) {
        setConflicts(null);
        setNote('Already up to date.');
      } else {
        setConflicts(r.conflicts);
        setNote(`${r.conflicts.length} conflicts. Pick a side for each one.`);
      }
    }, 'Could not merge (both branches need a saved version).');

  const others = branches.filter((b) => b.name !== branch);
  const allPicked = !!conflicts?.length && conflicts.every((c) => picks[conflictKey(c)]);

  return (
    <aside className={styles.historyPanel} aria-label="History">
      <header className={styles.historyHead}>
        <h2>History</h2>
        <button type="button" className={styles.textButton} onClick={onClose} aria-label="Close history">
          Close
        </button>
      </header>
      {note ? (
        <p className={styles.historyNote} role="status">
          {note}
        </p>
      ) : null}

      <section className={styles.historySection}>
        <h3>Save version</h3>
        <div className={styles.historyRow}>
          <input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="What changed" aria-label="Version message" onKeyDown={(e) => e.key === 'Enter' && void save()} />
          <button type="button" className={styles.historyPrimary} disabled={busy} onClick={() => void save()}>
            Save
          </button>
        </div>
      </section>

      <section className={styles.historySection}>
        <h3>Branches</h3>
        <ul className={styles.historyList}>
          {branches.map((b) => (
            <li key={b.name} className={b.name === branch ? styles.historyCurrent : undefined}>
              <button type="button" className={styles.textButton} onClick={() => b.name !== branch && onSwitch(b.name)} aria-current={b.name === branch}>
                {b.name}
              </button>
              {b.name !== 'main' ? (
                <button type="button" className={styles.linkButton} disabled={busy} onClick={() => void removeBranch(b.name)} aria-label={`Delete branch ${b.name}`}>
                  Delete
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        <div className={styles.historyRow}>
          <input value={newBranch} onChange={(e) => setNewBranch(e.target.value)} placeholder="New branch name" aria-label="New branch name" />
          <button type="button" className={styles.historyPrimary} disabled={busy || !newBranch.trim()} onClick={() => void createBranch()}>
            Create branch
          </button>
        </div>
      </section>

      {others.length ? (
        <section className={styles.historySection}>
          <h3>Merge</h3>
          <div className={styles.historyRow}>
            <select value={mergeFrom} onChange={(e) => setMergeFrom(e.target.value)} aria-label="Branch to merge">
              <option value="">Choose a branch</option>
              {others.map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name}
                </option>
              ))}
            </select>
            <span className={styles.historyArrow}>→ {branch}</span>
          </div>
          <div className={styles.historyRow}>
            <select value={strategy} onChange={(e) => setStrategy(e.target.value as Strategy)} aria-label="Conflict strategy">
              <option value="manual">I will pick for each conflict</option>
              <option value="ours">Always keep this branch</option>
              <option value="theirs">Always keep the incoming branch</option>
              <option value="lww">Latest edit wins</option>
            </select>
            <button type="button" className={styles.historyPrimary} disabled={busy || !mergeFrom} onClick={() => void (guarded ? proposeMerge() : merge(false))}>
              {guarded ? 'Open a proposal' : 'Merge'}
            </button>
          </div>
        </section>
      ) : null}

      {conflicts?.length ? (
        <section className={styles.historySection} aria-label="Conflicts">
          <h3>Conflicts</h3>
          <ul className={styles.historyConflicts}>
            {conflicts.map((c) => {
              const k = conflictKey(c);
              return (
                <li key={k}>
                  <strong>
                    {c.kind === 'edge' ? 'connection' : (c.cardKind ?? 'card')} {c.id.slice(0, 6)} · {c.field || 'delete / change'}
                  </strong>
                  {(['ours', 'theirs'] as const).map((side) => (
                    <label key={side}>
                      <input type="radio" name={k} checked={picks[k] === side} onChange={() => setPicks((p) => ({ ...p, [k]: side }))} />
                      <span>
                        {side === 'ours' ? `${branch}` : mergeFrom}: {show(side === 'ours' ? c.ours : c.theirs)}
                      </span>
                    </label>
                  ))}
                </li>
              );
            })}
          </ul>
          <button type="button" className={styles.historyPrimary} disabled={busy || !allPicked} onClick={() => void merge(true)}>
            Apply choices
          </button>
        </section>
      ) : null}

      <section className={styles.historySection}>
        <h3>Versions · {branch}</h3>
        {log.length === 0 ? <p className={styles.historyEmpty}>No versions yet.</p> : null}
        <ol className={styles.historyLog}>
          {log.map((e) => (
            <li key={e.hash}>
              <div className={styles.historyLine}>
                <span className={styles.historyMsg}>{e.message || 'Version'}</span>
                <span className={styles.historyMeta}>
                  {e.author} · {when(e.time)}
                </span>
              </div>
              <div className={styles.historyActions}>
                <button type="button" className={styles.linkButton} disabled={busy} onClick={() => void toggleDiff(e)}>
                  {open?.hash === e.hash ? 'Hide changes' : 'Changes'}
                </button>
                <button type="button" className={styles.linkButton} disabled={busy} onClick={() => void revert(e)}>
                  Restore this version
                </button>
              </div>
              {open?.hash === e.hash ? (
                <ul className={styles.historyDiff}>
                  {open.entries.length === 0 ? <li>Fark yok.</li> : null}
                  {open.entries.map((d) => (
                    <li key={`${d.kind}:${d.id}`}>
                      {diffLabel(d)}
                      {d.fields.length ? <span> ({d.fields.map((f) => f.field).join(', ')})</span> : null}
                    </li>
                  ))}
                  {open.truncated ? <li>List truncated.</li> : null}
                </ul>
              ) : null}
            </li>
          ))}
        </ol>
      </section>
    </aside>
  );
};
