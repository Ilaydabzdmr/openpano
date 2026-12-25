import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

import styles from './Board.module.css';

// Tam renk seçici: doygunluk/parlaklık alanı, ton çubuğu, hex kutusu, ekrandan renk alma (tarayıcı destekliyorsa).

type Hsv = { h: number; s: number; v: number };

const clamp = (n: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));

export const hsvToHex = ({ h, s, v }: Hsv) => {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
  };
  return `#${[f(5), f(3), f(1)].map((x) => x.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
};

export const hexToHsv = (hex: string): Hsv | null => {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let x = m[1];
  if (x.length === 3) x = x.replace(/./g, (c) => c + c);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max ? d / max : 0, v: max };
};

const normHex = (text: string) => {
  const hsv = hexToHsv(text);
  return hsv ? hsvToHex(hsv) : null;
};

const RECENT_KEY = 'pano.recentColors';
const loadRecent = (): string[] => {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((c): c is string => typeof c === 'string' && !!normHex(c)).slice(0, 8) : [];
  } catch {
    return [];
  }
};
const saveRecent = (color: string) => {
  const list = [color, ...loadRecent().filter((c) => c !== color)].slice(0, 8);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* gizli sekme vb. */
  }
};

type EyeDropperCtor = new () => { open: () => Promise<{ sRGBHex: string }> };
const eyeDropper = () => (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper;

type Props = { value: string; onPick: (hex: string) => void; onClose: () => void };

export const FullColorPicker = ({ value, onPick, onClose }: Props) => {
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value) ?? { h: 220, s: 0.7, v: 0.95 });
  const [text, setText] = useState(() => normHex(value) ?? hsvToHex(hsv));
  const [recent] = useState(loadRecent);
  const boxRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const last = useRef(normHex(value));
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });

  const pick = (next: Hsv) => {
    setHsv(next);
    const hex = hsvToHex(next);
    setText(hex);
    last.current = hex;
    onPick(hex);
  };
  const pickHex = (hex: string) => {
    const n = normHex(hex);
    const h = n && hexToHsv(n);
    if (!n || !h) return;
    setHsv(h);
    setText(n);
    last.current = n;
    onPick(n);
  };

  // Dışarı tıklayınca ya da Esc ile kapanır; seçilen renk "son kullanılanlar"a eklenir.
  useEffect(() => {
    const down = (e: PointerEvent) => {
      // Açma düğmesi de içeride sayılır (yoksa kapanıp hemen yeniden açılır).
      if (!boxRef.current?.parentElement?.contains(e.target as Node)) close.current();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close.current();
      }
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
      if (last.current) saveRecent(last.current);
    };
  }, []);

  const fromArea = (e: ReactPointerEvent) => {
    const r = areaRef.current!.getBoundingClientRect();
    pick({ h: hsv.h, s: clamp((e.clientX - r.left) / r.width), v: clamp(1 - (e.clientY - r.top) / r.height) });
  };

  const Dropper = eyeDropper();

  return (
    <div ref={boxRef} className={styles.fullColor} role="dialog" aria-label="Pick any color">
      <div
        ref={areaRef}
        className={styles.fullColorArea}
        style={{ background: `hsl(${hsv.h} 100% 50%)` }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          fromArea(e);
        }}
        onPointerMove={(e) => {
          if (e.buttons === 1) fromArea(e);
        }}
      >
        <span className={styles.fullColorThumb} style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: hsvToHex(hsv) }} />
      </div>
      <input
        className={styles.fullColorHue}
        type="range"
        min={0}
        max={359}
        value={Math.round(hsv.h)}
        aria-label="Hue"
        onChange={(e) => pick({ ...hsv, h: Number(e.target.value) })}
      />
      <div className={styles.fullColorRow}>
        <span className={styles.fullColorPreview} style={{ background: hsvToHex(hsv) }} />
        <input
          className={styles.fullColorHex}
          value={text}
          aria-label="Hex color"
          spellCheck={false}
          maxLength={7}
          onChange={(e) => {
            setText(e.target.value);
            if (/^#?[0-9a-f]{6}$/i.test(e.target.value.trim())) pickHex(e.target.value);
          }}
          onBlur={() => setText(hsvToHex(hsv))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') pickHex(text);
          }}
        />
        {Dropper ? (
          <button
            type="button"
            className={styles.fullColorDrop}
            title="Pick from screen"
            aria-label="Pick from screen"
            onClick={() => {
              new Dropper()
                .open()
                .then((r) => pickHex(r.sRGBHex))
                .catch(() => {});
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 22l1-1h3l9-9M3 21v-3l9-9M15 6l3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3L15 6" />
            </svg>
          </button>
        ) : null}
      </div>
      {recent.length ? (
        <div className={styles.fullColorRecent}>
          {recent.map((c) => (
            <button key={c} type="button" aria-label={`Recent color ${c}`} title={c} style={{ background: c }} onClick={() => pickHex(c)} />
          ))}
        </div>
      ) : null}
    </div>
  );
};
