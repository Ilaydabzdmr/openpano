import { useEffect } from 'react';

import { useAuth } from '../auth';
import { ACCENT_LABELS, THEME_LABELS, usePrefs } from '../theme';
import { ACCENTS, THEMES, type Accent, type Theme } from '../../../shared/prefs';
import { TopBar } from './TopBar';
import styles from './Profile.module.css';

const THEME_NOTE: Record<Theme, string> = { dark: 'Gece masası, varsayılan', light: 'Gündüz için aynı düzen', system: 'Cihaz ayarını izler' };
const ACCENT_HEX: Record<Accent, [string, string]> = {
  lime: ['#C5F04A', '#4D6A00'],
  cyan: ['#22D3EE', '#00708A'],
  violet: ['#B18CFF', '#6D3FD6'],
  pink: ['#FF5DA8', '#C2185F'],
  orange: ['#FF9A3C', '#B3470A'],
  ice: ['#8FC8FF', '#1F63C9'],
};

const Layer = ({ kind, half }: { kind: 'dk' | 'lt'; half?: boolean }) => (
  <span className={`${styles.ly} ${styles[kind]} ${half ? styles.half : ''}`}>
    <i className={styles.p1} />
    <i className={styles.p2} />
    <i className={styles.p3} />
  </span>
);

/** `/profil`: hesap sayfası. Şimdilik tek bölüm: Görünüm (tema ve vurgu rengi). */
export const Profile = () => {
  const { user } = useAuth();
  const { prefs, update, saved } = usePrefs();
  useEffect(() => {
    document.title = 'Profil · openpano';
  }, []);
  return (
    <div className={styles.page}>
      <TopBar />
      <main className={styles.content}>
        <div className={styles.head}>
          <p className={styles.kick}>Hesap</p>
          <h1 className={styles.title}>Profil</h1>
          <p className={styles.who}>{user?.name}{user?.email ? ` · ${user.email}` : ''}</p>
        </div>
        <section className={styles.panel} aria-labelledby="gorunum" data-testid="gorunum">
          <h2 id="gorunum">Görünüm</h2>
          <p className={styles.sub}>Seçimin anında uygulanır ve hesabına kaydedilir; her cihazda seninle gelir.</p>

          <h3 className={styles.group}>Tema</h3>
          <div className={styles.themes} role="radiogroup" aria-label="Tema">
            {THEMES.map((t) => (
              <button key={t} type="button" role="radio" aria-checked={prefs.theme === t} data-testid={`tema-${t}`} className={styles.opt} onClick={() => void update({ theme: t })}>
                <span className={styles.thumb}>
                  {t === 'system' ? (
                    <>
                      <Layer kind="dk" />
                      <Layer kind="lt" half />
                    </>
                  ) : (
                    <Layer kind={t === 'dark' ? 'dk' : 'lt'} />
                  )}
                </span>
                <span className={styles.label}>{THEME_LABELS[t]}</span>
                <span className={styles.hint}>{THEME_NOTE[t]}</span>
              </button>
            ))}
          </div>

          <h3 className={styles.group}>Vurgu rengi</h3>
          <div className={styles.swgrid} role="radiogroup" aria-label="Vurgu rengi">
            {ACCENTS.map((a) => (
              <button
                key={a}
                type="button"
                role="radio"
                aria-checked={prefs.accent === a}
                data-testid={`vurgu-${a}`}
                className={styles.opt}
                style={{ '--sw-n': ACCENT_HEX[a][0], '--sw-d': ACCENT_HEX[a][1] } as React.CSSProperties}
                onClick={() => void update({ accent: a })}
              >
                <span className={styles.dot} />
                <span className={styles.label}>{ACCENT_LABELS[a].name}</span>
                <span className={styles.hex}>{ACCENT_HEX[a][0]}<br />{ACCENT_HEX[a][1]}</span>
              </button>
            ))}
          </div>
          <p className={`${styles.hint} ${styles.status}`} role="status" data-state={saved}>
            {saved === 'saving' ? <><i />Kaydediliyor</> : saved === 'saved' ? <><i />Hesabına kaydedildi</> : saved === 'error' ? 'Kaydedilemedi; seçim bu cihazda geçerli.' : null}
          </p>
        </section>
      </main>
    </div>
  );
};
