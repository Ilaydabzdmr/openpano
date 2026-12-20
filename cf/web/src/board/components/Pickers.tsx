import { useMemo, useState } from 'react';

import { EMOJI_GROUPS, FREQUENT, searchEmoji } from '../emoji';
import { LIGHT_COLORS, STRONG_COLORS, TRANSPARENT } from '../palette';
import type { BoardPeer } from '../types';
import { Avatar } from './CardBody';
import styles from './Board.module.css';

/* ---------- Emoji ---------- */

export const EmojiPicker = ({ onPick }: { onPick: (emoji: string) => void }) => {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<string | null>(null);
  const results = searchEmoji(query);
  const groups = group ? EMOJI_GROUPS.filter((g) => g.name === group) : EMOJI_GROUPS;
  return (
    <div className={styles.emojiPicker}>
      <nav>
        <button type="button" className={group === null ? styles.on : ''} onClick={() => setGroup(null)}>
          Frequently used
        </button>
        {EMOJI_GROUPS.map((g) => (
          <button key={g.name} type="button" className={group === g.name ? styles.on : ''} onClick={() => setGroup(g.name)}>
            {g.name}
          </button>
        ))}
        <input value={query} placeholder="Search emoji…" autoFocus onChange={(e) => setQuery(e.target.value)} />
      </nav>
      <div className={styles.emojiGrid}>
        {query ? (
          <section>
            <h4>Results</h4>
            <div>
              {results.map(([e, name]) => (
                <button key={e} type="button" title={name} onClick={() => onPick(e)}>
                  {e}
                </button>
              ))}
              {results.length === 0 ? <p className={styles.muted}>Nothing found</p> : null}
            </div>
          </section>
        ) : (
          <>
            {group === null ? (
              <section>
                <h4>Frequently used</h4>
                <div>
                  {FREQUENT.map((e) => (
                    <button key={e} type="button" onClick={() => onPick(e)}>
                      {e}
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
            {groups.map((g) => (
              <section key={g.name}>
                <h4>{g.name}</h4>
                <div>
                  {g.items.map(([e, name]) => (
                    <button key={e} type="button" title={name} onClick={() => onPick(e)}>
                      {e}
                    </button>
                  ))}
                </div>
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  );
};

/* ---------- Renk ---------- */

type ColorPickerProps = {
  value: string;
  onPick: (color: string) => void;
  /** Background / Top strip sekmeleri. */
  strip?: { value: string; onPick: (color: string) => void };
  allowTransparent?: boolean;
};

const Swatch = ({ color, on, onClick, title }: { color: string; on: boolean; onClick: () => void; title: string }) => (
  <button
    type="button"
    title={title}
    aria-label={title}
    aria-pressed={on}
    className={`${styles.colorDot} ${on ? styles.colorDotOn : ''} ${color === TRANSPARENT ? styles.checker : ''} ${color === '' ? styles.whiteDot : ''}`}
    style={color && color !== TRANSPARENT ? { background: color } : undefined}
    onClick={onClick}
  />
);

export const ColorPicker = ({ value, onPick, strip, allowTransparent = true }: ColorPickerProps) => {
  const [tab, setTab] = useState<'bg' | 'strip'>('bg');
  const current = tab === 'bg' ? value : (strip?.value ?? '');
  const pick = tab === 'bg' ? onPick : (strip?.onPick ?? onPick);
  return (
    <div className={styles.colorPicker}>
      {strip ? (
        <div className={styles.colorTabs}>
          <button type="button" className={tab === 'bg' ? styles.on : ''} onClick={() => setTab('bg')}>
            <span className={styles.tabGlyphBg} />
            Background
          </button>
          <button type="button" className={tab === 'strip' ? styles.on : ''} onClick={() => setTab('strip')}>
            <span className={styles.tabGlyphStrip} />
            Top strip
          </button>
        </div>
      ) : null}
      <div className={styles.colorGrid}>
        <Swatch color="" title={tab === 'bg' ? 'Default (white)' : 'No stripe'} on={!current} onClick={() => pick('')} />
        {LIGHT_COLORS.map((c) => (
          <Swatch key={c.hex} color={c.hex} title={c.name} on={current.toUpperCase() === c.hex} onClick={() => pick(c.hex)} />
        ))}
        {allowTransparent && tab === 'bg' ? <Swatch color={TRANSPARENT} title="Transparent" on={current === TRANSPARENT} onClick={() => pick(TRANSPARENT)} /> : null}
      </div>
      <div className={styles.colorSep} />
      <div className={styles.colorGrid}>
        {STRONG_COLORS.map((c) => (
          <Swatch key={c.hex} color={c.hex} title={c.name} on={current.toUpperCase() === c.hex} onClick={() => pick(c.hex)} />
        ))}
      </div>
      <label className={styles.customColor}>
        <span className={styles.rainbow} />
        Custom color…
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(current) ? current : '#4C7CF5'} onChange={(e) => pick(e.target.value.toUpperCase())} />
      </label>
    </div>
  );
};

/* ---------- Tarih ---------- */

const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const DuePicker = ({
  due,
  time,
  onChange,
}: {
  due?: string;
  time?: string;
  onChange: (due?: string, time?: string) => void;
}) => {
  const today = new Date();
  const [month, setMonth] = useState(() => {
    const base = due ? new Date(`${due}T00:00:00`) : today;
    return new Date(base.getFullYear(), base.getMonth(), 1);
  });
  const days = useMemo(() => {
    const first = (month.getDay() + 6) % 7; // week starts Monday
    const count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    return [...Array(first).fill(null), ...Array.from({ length: count }, (_, i) => new Date(month.getFullYear(), month.getMonth(), i + 1))];
  }, [month]);
  return (
    <div className={styles.calendar}>
      <header>
        <button type="button" aria-label="Previous month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>
          ‹
        </button>
        <strong>{month.toLocaleDateString('tr-TR', { month: 'long', year: 'numeric' })}</strong>
        <button type="button" aria-label="Next month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>
          ›
        </button>
      </header>
      <div className={styles.calGrid}>
        {WEEKDAYS.map((d, i) => (
          <span key={i} className={styles.calHead}>
            {d}
          </span>
        ))}
        {days.map((d, i) =>
          d ? (
            <button
              key={i}
              type="button"
              className={`${iso(d) === due ? styles.calOn : ''} ${iso(d) === iso(today) ? styles.calToday : ''}`}
              onClick={() => onChange(iso(d), time)}
            >
              {d.getDate()}
            </button>
          ) : (
            <span key={i} />
          ),
        )}
      </div>
      <label className={styles.calTime}>
        🕘
        <input type="time" value={time ?? ''} onChange={(e) => onChange(due ?? iso(today), e.target.value || undefined)} />
      </label>
      {due ? (
        <button type="button" className={styles.menuDanger} onClick={() => onChange(undefined, undefined)}>
          Remove date
        </button>
      ) : null}
    </div>
  );
};

/* ---------- Kişi ---------- */

export const PeoplePicker = ({ people, current, onPick }: { people: BoardPeer[]; current?: string; onPick: (p: BoardPeer | null) => void }) => {
  const [query, setQuery] = useState('');
  const list = people.filter((p) => p.name.toLocaleLowerCase('tr').includes(query.toLocaleLowerCase('tr')));
  return (
    <div className={styles.people}>
      <input value={query} placeholder="Search" autoFocus onChange={(e) => setQuery(e.target.value)} />
      {list.map((p) => (
        <button key={p.key} type="button" className={p.key === current ? styles.on : ''} onClick={() => onPick(p)}>
          <Avatar name={p.name} src={p.avatarUrl} size={24} />
          <span>{p.name}</span>
        </button>
      ))}
      {list.length === 0 ? <p className={styles.muted}>No one</p> : null}
      {current ? (
        <button type="button" className={styles.menuDanger} onClick={() => onPick(null)}>
          Remove assignee
        </button>
      ) : null}
    </div>
  );
};
