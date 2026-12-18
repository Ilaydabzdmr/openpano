import { useCallback, useEffect, useState } from 'react';
import { useClient } from './context';
import { VcError } from '../sync/types';
import type { VcBranch, VcChange, VcConflict, VcEntry, VcMerge, VcPick } from '../sync/types';

const ckey = (c: VcConflict) => `${c.kind}/${c.id}/${c.field ?? ''}`;
const what = (c: VcConflict) => `${c.kind === 'card' ? 'Kart' : 'Bağlantı'} ${c.id}${c.field ? ` / ${c.field}` : ' (silme ile değişiklik)'}`;

const when = (ms: number) => new Date(ms).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });

const fieldText = (v: unknown): string => {
  if (v === undefined || v === null) return '(boş)';
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 40 ? `${s.slice(0, 40)}...` : s;
};

/** One line per change, grouped by what happened to the card or edge. */
const summary = (changes: VcChange[]): string => {
  const n = (t: VcChange['type']) => changes.filter((c) => c.type === t).length;
  if (changes.length === 0) return 'Fark yok';
  return [`${n('added')} eklendi`, `${n('changed')} değişti`, `${n('removed')} silindi`].join(', ');
};

/** Commit, history, diff, revert and branches of the board the user is on. */
export const HistoryPanel = ({ branch, onBranch, onClose }: { branch: string; onBranch: (name: string) => void; onClose: () => void }) => {
  const client = useClient();
  const [log, setLog] = useState<VcEntry[]>([]);
  const [branches, setBranches] = useState<VcBranch[]>([]);
  const [message, setMessage] = useState('');
  const [newBranch, setNewBranch] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [changes, setChanges] = useState<VcChange[] | null>(null);
  const [mergeFrom, setMergeFrom] = useState('');
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  // Conflicts of the last merge attempt and the side picked for each; nothing is applied until all are picked.
  const [conflicts, setConflicts] = useState<VcConflict[] | null>(null);
  const [choice, setChoice] = useState<Record<string, 'ours' | 'theirs'>>({});

  const say = (text: string, bad = false) => setNote({ text, bad });
  const fail = (e: unknown) => say(e instanceof VcError ? (e.code === 'ref_moved' ? 'Dal bu arada ilerledi, listeyi yeniledim, tekrar dene.' : e.message) : String(e), true);

  const refresh = useCallback(async () => {
    try {
      const [l, b] = await Promise.all([client.vc<VcEntry[]>('log'), client.vc<VcBranch[]>('branch.list')]);
      setLog(l ?? []);
      setBranches(b ?? []);
    } catch (e) {
      fail(e);
    }
  }, [client]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Another tab (or this one) committed, reverted, merged or opened a branch: reload the lists, at most once per burst.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = client.onVcEvent((e) => {
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), e.kind === 'resync' ? 0 : 150);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [client, refresh]);

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    try {
      await f();
    } catch (e) {
      fail(e);
      void refresh();
    } finally {
      setBusy(false);
    }
  };

  const pick = (hash: string) =>
    run(async () => {
      setPicked(hash);
      setChanges(null);
      setChanges((await client.vc<VcChange[] | null>('diff', { from: hash, to: 'live' })) ?? []);
    });

  const commit = () =>
    run(async () => {
      await client.vc('commit', { message });
      setMessage('');
      say('Kaydedildi');
      await refresh();
    });

  const revert = (hash: string) =>
    run(async () => {
      await client.vc('revert', { to: hash });
      say('Pano o hâle döndü (yeni bir kayıt olarak)');
      setPicked(null);
      await refresh();
    });

  const createBranch = () =>
    run(async () => {
      const name = newBranch.trim();
      if (!name) return;
      await client.vc('branch.create', { name });
      setNewBranch('');
      onBranch(name);
    });

  const merge = () =>
    run(async () => {
      const r = await client.vc<VcMerge>('merge', { from: mergeFrom });
      if (r.upToDate) say('Zaten güncel');
      else if (r.merged) say(`Birleştirildi (${r.ops} değişiklik)`);
      else showConflicts(r.conflicts ?? []);
      if (r.merged || r.upToDate) setConflicts(null);
      await refresh();
    });

  const showConflicts = (list: VcConflict[]) => {
    setConflicts(list);
    setChoice({});
    say(`${list.length} çakışma var, hiçbir şey uygulanmadı. Her biri için bir taraf seç.`, true);
  };

  const applyPicks = () =>
    run(async () => {
      const picks: VcPick[] = (conflicts ?? []).map((c) => ({ kind: c.kind, id: c.id, ...(c.field ? { field: c.field } : {}), side: choice[ckey(c)] }));
      const r = await client.vc<VcMerge>('merge', { from: mergeFrom, picks });
      if (r.merged) {
        setConflicts(null);
        say(`Birleştirildi (${r.ops} değişiklik)`);
      } else if (r.upToDate) {
        setConflicts(null);
        say('Zaten güncel');
      } else showConflicts(r.conflicts ?? []);
      await refresh();
    });

  const mergeLww = () =>
    run(async () => {
      const r = await client.vc<VcMerge>('merge', { from: mergeFrom, strategy: 'lww' });
      say(r.merged ? `Birleştirildi (${r.ops} değişiklik)` : 'Zaten güncel');
      await refresh();
    });

  const others = branches.filter((b) => b.name !== branch);

  return (
    <aside className="history" data-testid="history-panel">
      <header>
        <strong>Geçmiş</strong>
        <span className="branch-tag">{branch}</span>
        <button className="close" aria-label="Kapat" onClick={onClose}>x</button>
      </header>

      <div className="row">
        <input data-testid="commit-message" placeholder="Ne değişti? (isteğe bağlı)" value={message} maxLength={200} onChange={(e) => setMessage(e.target.value)} />
        <button data-testid="commit-btn" disabled={busy} onClick={commit}>Kaydet</button>
      </div>

      {note && <p className={`note ${note.bad ? 'bad' : ''}`} data-testid="history-note">{note.text}</p>}

      <ul className="log" data-testid="history-log">
        {log.length === 0 && <li className="empty">Henüz kayıt yok</li>}
        {log.map((e) => (
          <li key={e.hash} className={e.hash === picked ? 'picked' : ''}>
            <button className="entry" data-testid="log-entry" onClick={() => void pick(e.hash)}>
              <span className="msg">{e.message}</span>
              <span className="meta">{e.author} · {when(e.time)}</span>
            </button>
            {e.hash === picked && (
              <div className="detail">
                <p data-testid="diff-summary">{changes ? `Bu kayıttan beri: ${summary(changes)}` : 'Yükleniyor...'}</p>
                <ul>
                  {(changes ?? []).slice(0, 8).map((c) => (
                    <li key={`${c.kind}-${c.id}`}>
                      {c.kind === 'card' ? 'Kart' : 'Bağlantı'} {c.type === 'added' ? 'eklenmiş' : c.type === 'removed' ? 'silinmiş' : 'değişmiş'}
                      {c.fields?.slice(0, 3).map((f) => (
                        <span key={f.name} className="field"> {f.name}: {fieldText(f.new)} {'<-'} {fieldText(f.old)}</span>
                      ))}
                    </li>
                  ))}
                </ul>
                <button data-testid="revert-btn" disabled={busy} onClick={() => void revert(e.hash)}>Bu hâle dön</button>
              </div>
            )}
          </li>
        ))}
      </ul>

      <section className="branches">
        <strong>Dallar</strong>
        <div className="row">
          <select data-testid="branch-select" value={branch} onChange={(e) => onBranch(e.target.value)}>
            {branches.map((b) => (
              <option key={b.name} value={b.name}>{b.name}</option>
            ))}
            {!branches.some((b) => b.name === branch) && <option value={branch}>{branch}</option>}
          </select>
        </div>
        <div className="row">
          <input data-testid="branch-name" placeholder="Yeni dal adı" value={newBranch} maxLength={64} onChange={(e) => setNewBranch(e.target.value.replace(/[^A-Za-z0-9_-]/g, ''))} />
          <button data-testid="branch-create" disabled={busy || !newBranch} onClick={createBranch}>Dal aç</button>
        </div>
        {others.length > 0 && (
          <div className="row">
            <select data-testid="merge-from" value={mergeFrom} onChange={(e) => { setMergeFrom(e.target.value); setConflicts(null); }}>
              <option value="">Birleştirilecek dal...</option>
              {others.map((b) => (
                <option key={b.name} value={b.name}>{b.name}</option>
              ))}
            </select>
            <button data-testid="merge-btn" disabled={busy || !mergeFrom} onClick={merge}>Birleştir</button>
            <button data-testid="merge-lww-btn" disabled={busy || !mergeFrom} onClick={mergeLww} title="Çakışmada son yazan kazanır">Birleştir (son yazan)</button>
          </div>
        )}
        {conflicts && conflicts.length > 0 && (
          <div className="conflicts" data-testid="conflicts">
            <strong>Çakışmalar</strong>
            {conflicts.map((c) => {
              const k = ckey(c);
              return (
                <fieldset key={k} data-testid="conflict">
                  <legend>{what(c)}</legend>
                  {(['ours', 'theirs'] as const).map((side) => (
                    <label key={side}>
                      <input type="radio" name={k} data-testid={`pick-${side}`} checked={choice[k] === side} onChange={() => setChoice({ ...choice, [k]: side })} />
                      {side === 'ours' ? `Bu dal (${branch})` : `Gelen (${mergeFrom})`}: <code>{fieldText(side === 'ours' ? c.ours : c.theirs)}</code>
                    </label>
                  ))}
                </fieldset>
              );
            })}
            <div className="row">
              <button data-testid="apply-picks" disabled={busy || conflicts.some((c) => !choice[ckey(c)])} onClick={applyPicks}>Seçimleri uygula</button>
              <button data-testid="cancel-picks" disabled={busy} onClick={() => setConflicts(null)}>Vazgeç</button>
            </div>
          </div>
        )}
      </section>
    </aside>
  );
};
