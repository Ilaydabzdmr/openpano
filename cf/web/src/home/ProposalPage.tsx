import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';

import type { Conflict } from '../../../shared/content';
import type { Anchor } from '../../../shared/differ';
import { useAuth } from '../auth';
import { ago } from './api';
import homeStyles from './Home.module.css';
import {
  commentOn,
  getProposal,
  mergeProposal,
  proposalDiff,
  reviewOn,
  setProposalState,
  type Comment,
  type Picks,
  type DiffFile,
  type ProposalDiff,
  type ProposalView,
  type Result,
} from './proposalsApi';
import styles from './Proposal.module.css';
import { TopBar } from './TopBar';

const same = (a: Anchor | null, b: Anchor) => !!a && JSON.stringify(a) === JSON.stringify(b);
const short = (v: unknown) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 120 ? `${s.slice(0, 120)}…` : s;
};

/** Bir çapaya bağlı yorumlar + "yorum ekle" kutusu. Çapa gövdede; yeniden basılınca eşleşenler burada görünür. */
const Thread = ({ anchor, comments, head, canComment, onAdd }: { anchor: Anchor; comments: Comment[]; head: string | null; canComment: boolean; onAdd: (a: Anchor, text: string) => Promise<string> }) => {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const mine = comments.filter((c) => same(c.anchor, anchor));
  return (
    <div className={`${styles.thread} ${mine.length === 0 && !open ? styles.empty : ''}`}>
      {mine.map((c) => (
        <CommentView key={c.id} c={c} head={head} />
      ))}
      {canComment ? (
        open ? (
          <form
            className={styles.reply}
            onSubmit={(e) => {
              e.preventDefault();
              void onAdd(anchor, text).then((m) => (m ? setErr(m) : (setText(''), setOpen(false), setErr(''))));
            }}
          >
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={2000} aria-label="Yorum" required />
            <button type="submit" className={styles.btnPrimary}>
              Yorum yaz
            </button>
            <button type="button" className={styles.btn} onClick={() => setOpen(false)}>
              Vazgeç
            </button>
            {err ? <span className={styles.err}>{err}</span> : null}
          </form>
        ) : (
          <button type="button" className={styles.linkBtn} onClick={() => setOpen(true)} data-testid="anchor-comment">
            yorum ekle
          </button>
        )
      ) : null}
    </div>
  );
};

const CommentView = ({ c, head }: { c: Comment; head: string | null }) => (
  <div className={styles.comment} data-testid="comment">
    <strong>{c.authorName}</strong> <span className={styles.muted}>{ago(c.at)}</span>
    {head && c.head !== head ? (
      <span className={styles.outdated} title="Yorum yapıldığında öneri başka bir sürümdeydi">
        eski sürümde
      </span>
    ) : null}
    <p>{c.body}</p>
  </div>
);

const TextDiff = ({ f, view, onAdd }: { f: DiffFile; view: ProposalView; onAdd: (a: Anchor, t: string) => Promise<string> }) => {
  const r = f.result as Extract<DiffFile['result'], { kind: 'text' }>;
  return (
    <div className={styles.code} data-testid="text-diff">
      {r.hunks.map((h, i) => (
        <div key={i}>
          <div className={styles.hunk}>
            @@ -{h.aStart} +{h.bStart} @@
          </div>
          {h.lines.map((l, j) => {
            const side = l.op === '-' ? 'a' : 'b';
            const no = l.op === '-' ? l.a : l.b;
            const anchor: Anchor | null = no ? { t: 'line', path: f.path, side, line: no } : null;
            const has = anchor ? view.comments.some((c) => same(c.anchor, anchor)) : false;
            return (
              <div key={j} className={styles.wrap}>
                <div className={`${styles.line} ${l.op === '+' ? styles.add : l.op === '-' ? styles.del : ''}`}>
                  <span className={styles.no}>{l.a ?? ''}</span>
                  <span className={styles.no}>{l.b ?? ''}</span>
                  <span className={styles.op}>{l.op}</span>
                  <span className={styles.txt}>{l.text}</span>
                </div>
                {anchor && (has || view.can.comment) ? <Thread anchor={anchor} comments={view.comments} head={view.head} canComment={view.can.comment} onAdd={onAdd} /> : null}
              </div>
            );
          })}
        </div>
      ))}
      {r.truncated ? <p className={styles.muted}>Fark uzun olduğu için kısaltıldı.</p> : null}
    </div>
  );
};

const BoardDiff = ({ f, view, onAdd }: { f: DiffFile; view: ProposalView; onAdd: (a: Anchor, t: string) => Promise<string> }) => {
  const r = f.result as Extract<DiffFile['result'], { kind: 'board' }>;
  const label = { added: 'eklendi', removed: 'silindi', changed: 'değişti' } as const;
  return (
    <ul className={styles.entries} data-testid="board-diff">
      {r.entries.map((e) => (
        <li key={`${e.kind}:${e.id}`} className={styles[e.type]}>
          <strong>
            {e.kind === 'card' ? `Kart ${e.cardKind ?? ''}` : 'Bağlantı'} {e.id}
          </strong>{' '}
          <span className={styles.muted}>{label[e.type]}</span>
          {e.fields.map((fd) => (
            <div key={fd.field} className={styles.field}>
              <span className={styles.fname}>{fd.field}</span> {e.type !== 'added' ? <del>{short(fd.from)}</del> : null} {e.type !== 'removed' ? <ins>{short(fd.to)}</ins> : null}
            </div>
          ))}
          {e.kind === 'card' ? <Thread anchor={{ t: 'card', id: e.id }} comments={view.comments} head={view.head} canComment={view.can.comment} onAdd={onAdd} /> : null}
        </li>
      ))}
      {r.truncated ? <li className={styles.muted}>Liste kısaltıldı.</li> : null}
    </ul>
  );
};

const FileDiff = ({ f, view, onAdd }: { f: DiffFile; view: ProposalView; onAdd: (a: Anchor, t: string) => Promise<string> }) => (
  <section className={styles.file} data-testid="diff-file">
    <h3 className={styles.fileName}>
      {f.path === '@board' ? 'Pano (kartlar)' : f.path} <span className={styles.muted}>{f.status === 'new' ? 'yeni' : f.status === 'deleted' ? 'silindi' : 'değişti'}</span>
    </h3>
    {f.result.kind === 'text' ? (
      <TextDiff f={f} view={view} onAdd={onAdd} />
    ) : f.result.kind === 'board' ? (
      <BoardDiff f={f} view={view} onAdd={onAdd} />
    ) : (
      <p className={styles.muted}>Bu dosya türünün karşılaştırması 8c2&apos;de gelecek (görsel, PDF). İçerik değişti.</p>
    )}
    {f.path !== '@board' ? <Thread anchor={{ t: 'file', path: f.path }} comments={view.comments} head={view.head} canComment={view.can.comment} onAdd={onAdd} /> : null}
  </section>
);

type Choice = 'ours' | 'theirs';
const ckey = (c: Conflict) => `${c.kind}:${c.id}:${c.field}`;

/** 8b çakışma listesi: her çakışma için açık seçim; seçmeden birleştirilemez. */
const ConflictDialog = ({ conflicts, files, busy, onApply, onCancel }: { conflicts: Conflict[]; files: string[]; busy: boolean; onApply: (c: Record<string, Choice>, f: Record<string, Choice>) => void; onCancel: () => void }) => {
  const [cards, setCards] = useState<Record<string, Choice>>({});
  const [fl, setFl] = useState<Record<string, Choice>>({});
  const ready = conflicts.every((c) => cards[ckey(c)]) && files.every((p) => fl[p]);
  const radio = (name: string, val: Choice | undefined, set: (v: Choice) => void) => (
    <span className={styles.radios}>
      {(['ours', 'theirs'] as const).map((v) => (
        <label key={v}>
          <input type="radio" name={name} checked={val === v} onChange={() => set(v)} /> {v === 'ours' ? 'Ana pano kalsın' : 'Önerideki kalsın'}
        </label>
      ))}
    </span>
  );
  return (
    <div className={styles.dialog} role="dialog" aria-label="Çakışmalar" data-testid="conflict-dialog">
      <h3>Çakışmalar var</h3>
      <p className={styles.muted}>Her çakışma için hangi tarafın kalacağını sen seç. Hiçbiri kendiliğinden seçilmez.</p>
      {conflicts.map((c) => (
        <div key={ckey(c)} className={styles.conflict} data-testid="conflict-row">
          <strong>
            {c.kind === 'card' ? 'Kart' : 'Bağlantı'} {c.id}
            {c.field ? ` / ${c.field}` : ' (biri sildi, öteki değiştirdi)'}
          </strong>
          <div className={styles.sides}>
            <span>Ana pano: {short(c.ours)}</span>
            <span>Öneri: {short(c.theirs)}</span>
          </div>
          {radio(ckey(c), cards[ckey(c)], (v) => setCards({ ...cards, [ckey(c)]: v }))}
        </div>
      ))}
      {files.map((p) => (
        <div key={p} className={styles.conflict} data-testid="conflict-row">
          <strong>Dosya {p}</strong>
          {radio(`f:${p}`, fl[p], (v) => setFl({ ...fl, [p]: v }))}
        </div>
      ))}
      <div className={styles.actions}>
        <button type="button" className={styles.btnPrimary} disabled={!ready || busy} onClick={() => onApply(cards, fl)} data-testid="conflict-apply">
          Seçimlerle birleştir
        </button>
        <button type="button" className={styles.btn} onClick={onCancel}>
          Vazgeç
        </button>
      </div>
    </div>
  );
};

export const ProposalPage = () => {
  const { id = '', n = '' } = useParams();
  const num = Number(n);
  const { user } = useAuth();
  const [view, setView] = useState<ProposalView | null>(null);
  const [diff, setDiff] = useState<ProposalDiff | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'missing' | 'denied'>('loading');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [general, setGeneral] = useState('');
  const [reviewText, setReviewText] = useState('');
  const [conf, setConf] = useState<{ conflicts: Conflict[]; files: string[] } | null>(null);

  const load = useCallback(async () => {
    const v = await getProposal(id, num);
    if (!v.ok) return setState(v.status === 404 ? 'missing' : 'denied');
    setView(v.data);
    setState('ok');
    document.title = `#${num} ${v.data.proposal.title} · openpano`;
    const d = await proposalDiff(id, num);
    if (d.ok) setDiff(d.data);
  }, [id, num]);
  useEffect(() => {
    void load();
  }, [load, user?.id]);

  const run = async <T,>(p: Promise<Result<T>>, ok = ''): Promise<boolean> => {
    setBusy(true);
    const r = await p;
    setBusy(false);
    setMsg(r.ok ? ok : r.code === 'head_moved' ? 'Öneri sen bakarken ilerledi; sayfa yenilendi, yeniden incele.' : r.error);
    await load();
    return r.ok;
  };
  const addComment = async (anchor: Anchor | null, text: string) => {
    const r = await commentOn(id, num, anchor, text);
    if (!r.ok) return r.error;
    await load();
    return '';
  };

  if (state === 'loading') return <div className={homeStyles.page}><TopBar /><main className={homeStyles.content}><p className={styles.muted}>Yükleniyor</p></main></div>;
  if (state !== 'ok' || !view) {
    return (
      <div className={homeStyles.page}>
        <TopBar />
        <main className={homeStyles.content}>
          <p role="alert">{state === 'missing' ? 'Öneri bulunamadı.' : 'Öneriyi görmek için projeye üye olmalısın.'}</p>
          <Link to={`/p/${id}`} className={homeStyles.secondary}>
            Projeye dön
          </Link>
        </main>
      </div>
    );
  }
  const p = view.proposal;
  const gen = view.comments.filter((c) => !c.anchor);
  const unmatched = view.comments.filter((c) => c.anchor && !diff?.files.some((f) => (c.anchor!.t === 'card' ? f.path === '@board' : c.anchor!.t === 'line' || c.anchor!.t === 'file' ? f.path === (c.anchor as { path: string }).path : false)));
  const mergeOk = view.can.merge.ok;
  const doMerge = async (picks?: Picks) => {
    if (!view.head) return;
    setBusy(true);
    const r = await mergeProposal(id, num, view.head, picks);
    setBusy(false);
    if (r.ok) {
      setConf(null);
      setMsg('Birleştirildi.');
    } else if (r.code === 'conflicts') {
      setConf({ conflicts: r.conflicts ?? [], files: r.fileConflicts ?? [] });
      setMsg('');
    } else setMsg(r.code === 'head_moved' ? 'Öneri sen bakarken ilerledi; yeniden incele.' : r.code === 'ref_moved' ? 'Ana pano ilerledi; tekrar dene.' : r.error);
    await load();
  };

  return (
    <div className={homeStyles.page}>
      <TopBar />
      <main className={homeStyles.content}>
        <p className={styles.crumb}>
          <Link to={`/p/${id}`}>Proje</Link> / Öneriler
        </p>
        <header className={styles.head}>
          <h1 className={homeStyles.h1}>
            #{p.id} {p.title}
          </h1>
          <p className={styles.muted}>
            <span className={`${styles.tag} ${styles[p.state]}`} data-testid="prop-state">
              {p.state === 'open' ? 'açık' : p.state === 'merged' ? 'birleşti' : 'kapandı'}
            </span>{' '}
            {p.authorName} · dal <code>{p.branch}</code> · {ago(p.created)}
          </p>
          {p.body ? <p className={styles.body}>{p.body}</p> : null}
          {p.state !== 'merged' ? (
            <p>
              <Link to={`/pano/${id}?dal=${encodeURIComponent(p.branch)}&oneri=${p.id}`} className={homeStyles.secondary} data-testid="open-on-canvas">
                Panoda göster
              </Link>
            </p>
          ) : null}
        </header>

        <section className={styles.panel} aria-label="Karar">
          <h2 className={styles.h2}>İnceleme</h2>
          <ul className={styles.reviewers} data-testid="reviewers">
            {view.latest.length === 0 ? <li className={styles.muted}>Henüz inceleme yok.</li> : null}
            {view.latest.map((r) => (
              <li key={r.reviewerId}>
                {r.reviewerName}: {r.state === 'approved' ? 'onayladı' : 'değişiklik istedi'}
                {!r.current ? <span className={styles.outdated}>eski sürümde</span> : null}
              </li>
            ))}
          </ul>
          {view.can.review ? (
            <div className={styles.actions}>
              <input value={reviewText} onChange={(e) => setReviewText(e.target.value)} placeholder="Not (isteğe bağlı)" aria-label="İnceleme notu" maxLength={2000} className={styles.input} />
              <button type="button" className={styles.btnPrimary} disabled={busy || !view.head} onClick={() => view.head && void run(reviewOn(id, num, 'approved', view.head, reviewText), 'Onay kaydedildi.').then((ok) => ok && setReviewText(''))} data-testid="approve">
                Onayla
              </button>
              <button type="button" className={styles.btn} disabled={busy || !view.head} onClick={() => view.head && void run(reviewOn(id, num, 'changes_requested', view.head, reviewText), 'Değişiklik isteği kaydedildi.').then((ok) => ok && setReviewText(''))} data-testid="request-changes">
                Değişiklik iste
              </button>
            </div>
          ) : null}
          <div className={styles.actions}>
            {p.state === 'open' ? (
              <button type="button" className={styles.btnPrimary} disabled={busy || !mergeOk} title={mergeOk ? '' : view.can.merge.ok ? '' : view.can.merge.error} onClick={() => void doMerge()} data-testid="merge">
                Birleştir
              </button>
            ) : null}
            {p.state === 'open' && !mergeOk ? <span className={styles.muted} data-testid="merge-why">{view.can.merge.ok ? '' : view.can.merge.error}</span> : null}
            {view.can.close ? (
              <button type="button" className={styles.btn} disabled={busy} onClick={() => void run(setProposalState(id, num, 'close'), 'Kapatıldı.')} data-testid="close">
                Kapat
              </button>
            ) : null}
            {view.can.reopen ? (
              <button type="button" className={styles.btn} disabled={busy} onClick={() => void run(setProposalState(id, num, 'reopen'), 'Yeniden açıldı.')} data-testid="reopen">
                Yeniden aç
              </button>
            ) : null}
          </div>
          {view.policy.protectMain ? <p className={styles.muted}>Ana pano korumalı: birleştirmek için önerinin son sürümünün onaylanması gerekir.</p> : null}
          <p role="status" className={styles.status}>
            {msg}
          </p>
          {conf ? <ConflictDialog conflicts={conf.conflicts} files={conf.files} busy={busy} onCancel={() => setConf(null)} onApply={(c, f) => void doMerge({ picks: Object.entries(c).map(([k, side]) => { const [kind, cid, ...rest] = k.split(':'); const field = rest.join(':'); return { kind: kind as 'card' | 'edge', id: cid, ...(field ? { field } : {}), side }; }), filePicks: f })} /> : null}
        </section>

        <section aria-label="Değişiklikler">
          <h2 className={styles.h2}>Değişiklikler</h2>
          {!diff ? <p className={styles.muted}>Yükleniyor</p> : diff.branchGone ? <p className={styles.muted}>Bu önerinin dalı silinmiş.</p> : diff.files.length === 0 ? <p className={styles.muted}>Ana panodan fark yok.</p> : diff.files.map((f) => <FileDiff key={f.path} f={f} view={view} onAdd={addComment} />)}
          {diff?.truncated ? <p className={styles.muted}>Çok dosya var; ilk 100 gösteriliyor.</p> : null}
        </section>

        <section aria-label="Yorumlar" className={styles.panel}>
          <h2 className={styles.h2}>Yorumlar</h2>
          {gen.map((c) => <CommentView key={c.id} c={c} head={view.head} />)}
          {unmatched.map((c) => (
            <div key={c.id}>
              <span className={styles.muted}>çapası artık fark içinde yok</span>
              <CommentView c={c} head={view.head} />
            </div>
          ))}
          {gen.length + unmatched.length === 0 ? <p className={styles.muted}>Genel yorum yok.</p> : null}
          {view.can.comment ? (
            <form className={styles.reply} onSubmit={(e) => { e.preventDefault(); void addComment(null, general).then((m) => (m ? setMsg(m) : setGeneral(''))); }}>
              <textarea value={general} onChange={(e) => setGeneral(e.target.value)} rows={3} maxLength={2000} aria-label="Genel yorum" required data-testid="general-comment" />
              <button type="submit" className={styles.btnPrimary}>
                Yorum yaz
              </button>
            </form>
          ) : null}
        </section>
      </main>
    </div>
  );
};
