import styles from './Home.module.css';

/* Proje kartlarının üstündeki küçük "pano önizlemesi". Proje kimliğinden türetilir: aynı proje hep aynı renk ve desen. */

const HUES = ['#C5F04A', '#22D3EE', '#B18CFF', '#FF5DA8', '#FF9A3C', '#8FC8FF'];

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

/** Tohumdan tekrarlanabilir sayı üreteci (mulberry32). */
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export const hueOf = (id: string) => HUES[hash(id) % HUES.length];

export const CardArt = ({ id, boards }: { id: string; boards: number }) => {
  const rand = rng(hash(id));
  const n = Math.max(3, Math.min(6, boards + 2));
  // Her kart kendi şeridinde durur; böylece üst üste binmez.
  const w = 380 / n;
  const nodes = Array.from({ length: n }, (_, i) => {
    const cw = 26 + rand() * 20;
    const ch = 14 + rand() * 12;
    return { x: i * w + 4 + rand() * Math.max(2, w - cw - 8), y: 6 + rand() * (52 - ch), w: cw, h: ch, d: rand() };
  });
  return (
    <svg className={styles.artSvg} viewBox="0 0 380 64" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      <g stroke="currentColor" strokeWidth="1" fill="none" opacity="0.45">
        {nodes.slice(1).map((b, i) => {
          const a = nodes[i];
          const x1 = a.x + a.w;
          const y1 = a.y + a.h / 2;
          const x2 = b.x;
          const y2 = b.y + b.h / 2;
          return <path key={i} d={`M${x1} ${y1}C${x1 + 8} ${y1} ${x2 - 8} ${y2} ${x2} ${y2}`} strokeDasharray={a.d > 0.7 ? '3 3' : undefined} />;
        })}
      </g>
      {nodes.map((b, i) => (
        <g key={i} className={styles.artNode} style={{ animationDelay: `${i * 90}ms` }}>
          <rect x={b.x} y={b.y} width={b.w} height={b.h} rx="3" fill="currentColor" fillOpacity={0.12 + b.d * 0.16} stroke="currentColor" strokeOpacity="0.7" />
          <rect x={b.x + 4} y={b.y + 4} width={b.w * 0.5} height="2" rx="1" fill="currentColor" fillOpacity="0.8" />
        </g>
      ))}
    </svg>
  );
};
