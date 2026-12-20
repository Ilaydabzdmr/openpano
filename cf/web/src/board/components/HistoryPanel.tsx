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
  `${e.type === 'added' ? 'Eklendi' : e.type === 'removed' ? 'Silindi' : 'Değişti'}: ${e.kind === 'edge' ? 'bağlantı' : (e.cardKind ?? 'kart')} ${e.id.slice(0, 6)}`;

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
      const r = await vcCommit(boardId, branch, message.trim() || 'Kayıt');
      setMessage('');
      setNote(r.unchanged ? 'Kayıttan beri değişiklik yok.' : 'Kaydedildi.');
    }, 'Kaydedilemedi.');

  const toggleDiff = (entry: VcLogEntry) =>
    run(async () => {
      if (open?.hash === entry.hash) return setOpen(null);
      const r = await vcDiff(boardId, entry.parents[0] ?? '', entry.hash);
      setOpen({ hash: entry.hash, ...r });
    }, 'Fark okunamadı.');

  const revert = (entry: VcLogEntry) =>
    run(async () => {
      await vcRevert(boardId, branch, entry.hash);
      setOpen(null);
      setNote('Geri dönüldü.');
    }, 'Geri dönülemedi.');

  const createBranch = () =>
    run(async () => {
      const name = newBranch.trim();
      await vcCreateBranch(boardId, name, branch);
      setNewBranch('');
      onSwitch(name);
    }, 'Dal açılamadı (ad: harf, rakam, - _ .).');

  const removeBranch = (name: string) =>
    run(async () => {
      await vcDeleteBranch(boardId, name);
      if (name === branch) onSwitch('main');
    }, 'Dal silinemedi.');

  /** Korumalı ana panoya birleştirme yerine: seçilen dal için öneri açar ve öneri sayfasına gider. */
  const proposeMerge = () =>
    run(async () => {
      const r = await openProposal(projectId, { title: `${mergeFrom} dalını ana panoya birleştir`, body: '', branch: mergeFrom });
      if (!r.ok) throw new Error(r.error);
      window.location.assign(`/p/${encodeURIComponent(projectId)}/oneri/${r.data.id}`);
    }, 'Öneri açılamadı.');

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
        setNote('Birleştirildi.');
      } else if ('upToDate' in r) {
        setConflicts(null);
        setNote('Zaten güncel.');
      } else {
        setConflicts(r.conflicts);
        setNote(`${r.conflicts.length} çakışma var. Her biri için bir taraf seç.`);
      }
    }, 'Birleştirilemedi (iki dalda da kayıt olmalı).');

  const others = branches.filter((b) => b.name !== branch);
  const allPicked = !!conflicts?.length && conflicts.every((c) => picks[conflictKey(c)]);

  return (
    <aside className={styles.historyPanel} aria-label="Geçmiş">
      <header className={styles.historyHead}>
        <h2>Geçmiş</h2>
        <button type="button" className={styles.textButton} onClick={onClose} aria-label="Geçmişi kapat">
          Kapat
        </button>
      </header>
      {note ? (
        <p className={styles.historyNote} role="status">
          {note}
        </p>
      ) : null}

      <section className={styles.historySection}>
        <h3>Kaydet</h3>
        <div className={styles.historyRow}>
          <input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Ne değişti" aria-label="Kayıt mesajı" onKeyDown={(e) => e.key === 'Enter' && void save()} />
          <button type="button" className={styles.historyPrimary} disabled={busy} onClick={() => void save()}>
            Kaydet
          </button>
        </div>
      </section>

      <section className={styles.historySection}>
        <h3>Dallar</h3>
        <ul className={styles.historyList}>
          {branches.map((b) => (
            <li key={b.name} className={b.name === branch ? styles.historyCurrent : undefined}>
              <button type="button" className={styles.textButton} onClick={() => b.name !== branch && onSwitch(b.name)} aria-current={b.name === branch}>
                {b.name}
              </button>
              {b.name !== 'main' ? (
                <button type="button" className={styles.linkButton} disabled={busy} onClick={() => void removeBranch(b.name)} aria-label={`${b.name} dalını sil`}>
                  Sil
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        <div className={styles.historyRow}>
          <input value={newBranch} onChange={(e) => setNewBranch(e.target.value)} placeholder="Yeni dal adı" aria-label="Yeni dal adı" />
          <button type="button" className={styles.historyPrimary} disabled={busy || !newBranch.trim()} onClick={() => void createBranch()}>
            Dal aç
          </button>
        </div>
      </section>

      {others.length ? (
        <section className={styles.historySection}>
          <h3>Birleştir</h3>
          <div className={styles.historyRow}>
            <select value={mergeFrom} onChange={(e) => setMergeFrom(e.target.value)} aria-label="Birleştirilecek dal">
              <option value="">Dal seç</option>
              {others.map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name}
                </option>
              ))}
            </select>
            <span className={styles.historyArrow}>→ {branch}</span>
          </div>
          <div className={styles.historyRow}>
            <select value={strategy} onChange={(e) => setStrategy(e.target.value as Strategy)} aria-label="Çakışma yöntemi">
              <option value="manual">Çakışmayı ben seçeyim</option>
              <option value="ours">Hep bu dal kalsın</option>
              <option value="theirs">Hep gelen dal kalsın</option>
              <option value="lww">Sonraki yazan kalsın</option>
            </select>
            <button type="button" className={styles.historyPrimary} disabled={busy || !mergeFrom} onClick={() => void (guarded ? proposeMerge() : merge(false))}>
              {guarded ? 'Öneri aç' : 'Birleştir'}
            </button>
          </div>
        </section>
      ) : null}

      {conflicts?.length ? (
        <section className={styles.historySection} aria-label="Çakışmalar">
          <h3>Çakışmalar</h3>
          <ul className={styles.historyConflicts}>
            {conflicts.map((c) => {
              const k = conflictKey(c);
              return (
                <li key={k}>
                  <strong>
                    {c.kind === 'edge' ? 'bağlantı' : (c.cardKind ?? 'kart')} {c.id.slice(0, 6)} · {c.field || 'silme / değişiklik'}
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
            Seçimleri uygula
          </button>
        </section>
      ) : null}

      <section className={styles.historySection}>
        <h3>Kayıtlar · {branch}</h3>
        {log.length === 0 ? <p className={styles.historyEmpty}>Henüz kayıt yok.</p> : null}
        <ol className={styles.historyLog}>
          {log.map((e) => (
            <li key={e.hash}>
              <div className={styles.historyLine}>
                <span className={styles.historyMsg}>{e.message || 'Kayıt'}</span>
                <span className={styles.historyMeta}>
                  {e.author} · {when(e.time)}
                </span>
              </div>
              <div className={styles.historyActions}>
                <button type="button" className={styles.linkButton} disabled={busy} onClick={() => void toggleDiff(e)}>
                  {open?.hash === e.hash ? 'Farkı gizle' : 'Fark'}
                </button>
                <button type="button" className={styles.linkButton} disabled={busy} onClick={() => void revert(e)}>
                  Bu hâle dön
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
                  {open.truncated ? <li>Liste kısaltıldı.</li> : null}
                </ul>
              ) : null}
            </li>
          ))}
        </ol>
      </section>
    </aside>
  );
};
