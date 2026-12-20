import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { loginUrl } from './api';
import { copy } from './copy';
import styles from './Welcome.module.css';

const Pointer = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M2 1l11 5-5 1.6L6.4 13z" fill="currentColor" />
  </svg>
);

/** Static live-board showcase (decorative: aria-hidden, the step texts carry the meaning). */
const Showcase = () => (
  <div className={styles.board} aria-hidden="true">
    <div className={styles.bar}>
      <i className={styles.dot} />
      {copy.board.title}
      <span className={styles.ver}>{copy.board.version}</span>
    </div>
    <div className={`${styles.kc} ${styles.note} ${styles.k1}`}>
      <small>Note</small>Let&apos;s shorten the intro.
    </div>
    <div className={`${styles.kc} ${styles.k2}`}>
      <small>Task</small>
      <span className={`${styles.chk} ${styles.chkOn}`} />
      References
      <br />
      <span className={styles.chk} style={{ marginTop: 6 }} />
      Final read
    </div>
    <div className={`${styles.kc} ${styles.img} ${styles.k3}`}>draft-v3.png</div>
    <div className={`${styles.kc} ${styles.task} ${styles.k4}`}>
      <small>Plan</small>Friday: hand in
    </div>
    <div className={`${styles.kc} ${styles.k5}`}>
      <small>PDF</small>sources.pdf · 12 pages
    </div>
    <div className={`${styles.cur} ${styles.c1}`}>
      <Pointer />
      <span>Maya</span>
    </div>
    <div className={`${styles.cur} ${styles.c2}`}>
      <Pointer />
      <span>Leo</span>
    </div>
  </div>
);

const Hero = () => (
  <div className={styles.hero}>
    <div className={`${styles.wrap} ${styles.heroGrid}`}>
      <div>
        <div className={`${styles.mono} ${styles.kick}`}>{copy.kicker}</div>
        <h1 className={styles.h1}>
          {copy.headline[0]}
          <em>{copy.headline[1]}</em>
        </h1>
        <p className={styles.sub}>{copy.subhead}</p>
        <div className={styles.cta}>
          <Link to={`${loginUrl('/')}&kayit=1`} className={`${styles.btn} ${styles.pri}`}>
            {copy.primaryCta}
          </Link>
          <a href="#explore" className={styles.btn}>
            {copy.secondaryCta}
          </a>
        </div>
        <p className={styles.micro}>{copy.micro}</p>
        <p className={styles.gitline}>
          <b>{copy.gitLine}</b>
        </p>
      </div>
      <Showcase />
    </div>
  </div>
);

const Row = ({ now, text, extra }: { now?: boolean; text: string; extra?: string | 'Restore' }) => (
  <div className={`${styles.vrow} ${now ? styles.now : ''}`}>
    <i />
    {text}
    {extra === 'Restore' ? <span className={styles.restore}>Restore</span> : extra ? <em>{extra}</em> : null}
  </div>
);

const Viz = ({ n }: { n: number }) => (
  <div className={styles.viz} aria-hidden="true">
    {n === 0 ? (
      <>
        <Row now text="Maya added a card" extra="now" />
        <Row text="Leo moved the image" extra="2s" />
        <Row text="You edited the note" extra="1m" />
      </>
    ) : n === 1 ? (
      <>
        <Row now text="Version 12 · New cover" extra="today" />
        <Row text="Version 11 · Added references" extra="Restore" />
        <Row text="Version 10 · First draft" extra="yesterday" />
      </>
    ) : (
      <>
        <div className={styles.diff}>
          <div className={styles.old}>Due: Monday</div>
          <div className={styles.new}>Due: Friday</div>
        </div>
        <div className={styles.app}>
          <span className={styles.no}>Comment</span>
          <span className={styles.ok}>Approve</span>
        </div>
      </>
    )}
  </div>
);

const ThreeSteps = () => {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    const t = window.setTimeout(() => setShown(true), 1400);
    if (!el || typeof IntersectionObserver === 'undefined') return () => window.clearTimeout(t);
    const io = new IntersectionObserver(
      (es) => es.some((e) => e.isIntersecting) && (setShown(true), io.disconnect()),
      { threshold: 0.15 },
    );
    io.observe(el);
    return () => {
      window.clearTimeout(t);
      io.disconnect();
    };
  }, []);
  return (
    <section className={styles.steps} aria-labelledby="steps-h">
      <div className={styles.wrap}>
        <div className={styles.sechead}>
          <div className={`${styles.mono} ${styles.accent}`}>{copy.stepsLabel}</div>
          <h2 id="steps-h" className={styles.h2}>
            {copy.stepsTitle}
          </h2>
        </div>
        <div ref={ref} className={`${styles.stepGrid} ${shown ? styles.in : ''}`}>
          {copy.steps.map((s, i) => (
            <article key={s.title} className={styles.step} style={{ '--i': i } as React.CSSProperties}>
              <span className={styles.n}>{`0${i + 1}`}</span>
              <h3 className={styles.h3}>{s.title}</h3>
              <p>{s.text}</p>
              <Viz n={i} />
            </article>
          ))}
        </div>
      </div>
    </section>
  );
};

const UseCases = () => (
  <div className={styles.strip}>
    <div className={`${styles.wrap} ${styles.chips}`}>
      <span className={`${styles.mono} ${styles.chipsLabel}`}>{copy.useCasesLabel}</span>
      {copy.useCases.map((c) => (
        <span key={c} className={styles.chip}>
          {c}
        </span>
      ))}
    </div>
  </div>
);

export const Welcome = () => (
  <>
    <Hero />
    <ThreeSteps />
    <UseCases />
  </>
);
