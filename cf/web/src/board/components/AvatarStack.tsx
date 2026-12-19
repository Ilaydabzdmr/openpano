import type { ReactNode } from 'react';

import styles from './AvatarStack.module.css';

type Person = { name: string; src?: string };
const TONES = ['blue', 'red', 'yellow', 'green'] as const;
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]?.toLocaleUpperCase('tr') ?? '')
    .join('');

/** Panodaki kişilerin küçük avatar yığını; fazlası "+N" olur. */
export const AvatarStack = ({ people, max = 4, moreLabel = (n) => `+${n}` }: { people: readonly Person[]; max?: number; moreLabel?: (n: number) => ReactNode }) => {
  const shown = people.slice(0, max);
  const rest = people.length - shown.length;
  if (!shown.length) return null;
  return (
    <div className={styles.stack}>
      <span className={styles.pile} aria-hidden="true">
        {shown.map((p, i) => (
          <span key={`${p.name}-${i}`} className={`${styles.avatar} ${styles[TONES[i % TONES.length]]}`}>
            {p.src ? <img src={p.src} alt="" className={styles.image} /> : initials(p.name)}
          </span>
        ))}
      </span>
      {rest > 0 ? <span className={styles.more}>{moreLabel(rest)}</span> : null}
    </div>
  );
};
