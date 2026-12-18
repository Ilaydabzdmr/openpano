import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useReactFlow } from '@xyflow/react';
import { randomId } from '../sync/client';
import { bounds, compactPoints, MAX_STROKES_PER_CARD, strokeField, strokeFieldCount, strokePath, strokesAt, strokesOf, type Stroke } from '../sync/strokes';
import { useClient } from './context';
import { TextField } from './TextField';

type Fields = Record<string, unknown>;

export const PEN_COLORS = ['#1E1E1E', '#8A8A8A', '#F0504F', '#FF8A3D', '#FFC93C', '#5CC94B', '#3FB3F0', '#4C7CF5', '#A06CF5', '#F25CB8'];
export const PEN_SIZES = [2, 3, 6, 12];
type Pen = { c: string; w: number; eraser: boolean };

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/* ---------- Pen palette (sketch card and the draw layer share it) ---------- */

const PenBar = ({ pen, setPen }: { pen: Pen; setPen: (p: Pen) => void }) => (
  <div className="pen-bar nodrag" data-testid="pen-bar">
    {PEN_COLORS.map((c) => (
      <button key={c} className={`pen-color ${!pen.eraser && pen.c === c ? 'on' : ''}`} style={{ background: c }} aria-label={`Pen color ${c}`} onClick={() => setPen({ ...pen, c, eraser: false })} />
    ))}
    {PEN_SIZES.map((w) => (
      <button key={w} className={`pen-size ${pen.w === w ? 'on' : ''}`} aria-label={`Pen size ${w}`} onClick={() => setPen({ ...pen, w })}>
        <i style={{ width: w + 2, height: w + 2 }} />
      </button>
    ))}
    <button className={`pen-eraser ${pen.eraser ? 'on' : ''}`} aria-label="Eraser" onClick={() => setPen({ ...pen, eraser: !pen.eraser })}>
      Eraser
    </button>
  </div>
);

export const StrokesSvg = ({ strokes, width, height }: { strokes: Pick<Stroke, 'c' | 'w' | 'p'>[]; width?: number | string; height?: number | string }) => (
  <svg className="strokes" width={width} height={height}>
    {strokes.map((s, i) => (
      <path key={i} d={strokePath(s.p)} stroke={s.c} strokeWidth={s.w} fill="none" strokeLinecap="round" strokeLinejoin="round" />
    ))}
  </svg>
);

/* ---------- Sketch card ---------- */

/**
 * A framed drawing area. Every finished stroke is written once as its own field, so two people
 * drawing in the same card both keep their strokes. The eraser deletes whole strokes.
 */
export const Sketch = ({ id, fields }: { id: string; fields: Fields }) => {
  const client = useClient();
  const [on, setOn] = useState(false);
  const [pen, setPen] = useState<Pen>({ c: '#1E1E1E', w: 3, eraser: false });
  const [live, setLive] = useState<number[] | null>(null);
  const liveRef = useRef<number[] | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const strokes = strokesOf(fields);

  const point = (e: ReactPointerEvent) => {
    const box = area.current!.getBoundingClientRect();
    const scale = box.width / area.current!.offsetWidth || 1;
    return [Math.round(((e.clientX - box.left) / scale) * 10) / 10, Math.round(((e.clientY - box.top) / scale) * 10) / 10];
  };
  const erase = (x: number, y: number) => {
    const hit = strokesAt(strokes, x, y, 10);
    if (hit.length) client.setFields(id, Object.fromEntries(hit.map((s) => [strokeField(s), ''])));
  };
  const finish = () => {
    const p = liveRef.current;
    liveRef.current = null;
    setLive(null);
    if (!p) return;
    if (strokeFieldCount(fields) >= MAX_STROKES_PER_CARD) {
      setFull(true);
      return;
    }
    setFull(false);
    client.setFields(id, { [strokeField(randomId('s'))]: { c: pen.c, w: pen.w, p: compactPoints(p, 0.5) } });
  };

  return (
    <div className="kind sketch-card">
      <div className="sketch-head nodrag">
        <button data-testid={`sketch-toggle-${id}`} aria-pressed={on} onClick={() => setOn(!on)}>
          {on ? 'Done' : 'Draw'}
        </button>
        {on && <PenBar pen={pen} setPen={setPen} />}
        {full && <span className="upload-error" role="alert">Stroke limit reached</span>}
      </div>
      <div
        ref={area}
        data-testid={`sketch-area-${id}`}
        data-strokes={strokes.length}
        className={`sketch-area ${on ? 'drawing-on nodrag nopan nowheel' : ''}`}
        style={{ cursor: on ? (pen.eraser ? 'cell' : 'crosshair') : undefined }}
        onPointerDown={(e) => {
          if (!on) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const [x, y] = point(e);
          if (pen.eraser) return erase(x, y);
          liveRef.current = [x, y];
          setLive([x, y]);
        }}
        onPointerMove={(e) => {
          if (!on || e.buttons !== 1) return;
          const [x, y] = point(e);
          if (pen.eraser) return erase(x, y);
          if (!liveRef.current) return;
          liveRef.current = [...liveRef.current, x, y];
          setLive(liveRef.current);
        }}
        onPointerUp={finish}
        onPointerCancel={finish}
      >
        <StrokesSvg strokes={live ? [...strokes, { c: pen.c, w: pen.w, p: live }] : strokes} />
        {strokes.length === 0 && !live && <span className="sketch-hint">{on ? 'Draw here' : 'Press Draw'}</span>}
      </div>
    </div>
  );
};

/* ---------- Drawing card (a finished free-hand layer; strokes are in the card's own coordinates) ---------- */

export const Drawing = ({ id, fields }: { id: string; fields: Fields }) => {
  const size = (fields.size ?? { w: 100, h: 100 }) as { w: number; h: number };
  return (
    <div className="drawing-card" data-testid={`drawing-${id}`} style={{ width: size.w, height: size.h }}>
      <StrokesSvg strokes={strokesOf(fields)} />
    </div>
  );
};

/** Free-hand layer over the whole board (strokes in board coordinates). Done turns them into one drawing card. */
export const DrawLayer = ({ onClose }: { onClose: () => void }) => {
  const client = useClient();
  const { screenToFlowPosition, getViewport } = useReactFlow();
  const [pen, setPen] = useState<Pen>({ c: '#1E1E1E', w: 3, eraser: false });
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [live, setLive] = useState<number[] | null>(null);
  const liveRef = useRef<number[] | null>(null);
  const vp = getViewport();

  const at = (e: ReactPointerEvent) => {
    const p = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    return [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10];
  };
  const erase = (x: number, y: number) => {
    const hit = strokesAt(strokes, x, y, 10 / vp.zoom);
    if (hit.length) setStrokes((s) => s.filter((k) => !hit.includes(k.id)));
  };
  const finish = () => {
    const p = liveRef.current;
    liveRef.current = null;
    setLive(null);
    if (p) setStrokes((s) => (s.length < MAX_STROKES_PER_CARD ? [...s, { id: randomId('s'), c: pen.c, w: pen.w, p: compactPoints(p, 0.5) }] : s));
  };
  const done = () => {
    if (strokes.length) {
      const b = bounds(strokes);
      const pad = 12;
      const x = Math.round(b.minX - pad);
      const y = Math.round(b.minY - pad);
      const fields: Fields = { pos: { x, y }, size: { w: Math.max(1, Math.round(b.maxX - b.minX + 2 * pad)), h: Math.max(1, Math.round(b.maxY - b.minY + 2 * pad)) } };
      for (const s of strokes) fields[strokeField(s.id)] = { c: s.c, w: s.w, p: s.p.map((v, i) => Math.round((v - (i % 2 === 0 ? x : y)) * 10) / 10) };
      client.createCard('drawing', fields);
    }
    onClose();
  };

  return (
    <div
      className="draw-layer"
      data-testid="draw-layer"
      style={{ cursor: pen.eraser ? 'cell' : 'crosshair' }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        const [x, y] = at(e);
        if (pen.eraser) return erase(x, y);
        liveRef.current = [x, y];
        setLive([x, y]);
      }}
      onPointerMove={(e) => {
        if (e.buttons !== 1) return;
        const [x, y] = at(e);
        if (pen.eraser) return erase(x, y);
        if (!liveRef.current) return;
        liveRef.current = [...liveRef.current, x, y];
        setLive(liveRef.current);
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
    >
      <svg width="100%" height="100%">
        <g transform={`translate(${vp.x} ${vp.y}) scale(${vp.zoom})`}>
          {(live ? [...strokes, { id: '', c: pen.c, w: pen.w, p: live }] : strokes).map((s, i) => (
            <path key={i} d={strokePath(s.p)} stroke={s.c} strokeWidth={s.w} fill="none" strokeLinecap="round" strokeLinejoin="round" />
          ))}
        </g>
      </svg>
      <div className="draw-bar nodrag" onPointerDown={(e) => e.stopPropagation()}>
        <PenBar pen={pen} setPen={setPen} />
        <button onClick={() => setStrokes((s) => s.slice(0, -1))} disabled={!strokes.length}>Undo</button>
        <button data-testid="draw-done" onClick={done}>Done</button>
      </div>
    </div>
  );
};

/* ---------- Line card ---------- */

const LINE_COLORS = ['#1E1E1E', '#F0504F', '#FF8A3D', '#5CC94B', '#4C7CF5', '#A06CF5'];

type LineGeo = { x1: number; y1: number; x2: number; y2: number; bend: number };

const geoOf = (f: Fields): LineGeo => ({ x1: num(f.x1, 10), y1: num(f.y1, 10), x2: num(f.x2, 160), y2: num(f.y2, 60), bend: num(f.bend) });

/** Where the curve bulges to (control point of the quadratic curve) and its middle. */
const curve = (g: LineGeo) => {
  const mx = (g.x1 + g.x2) / 2;
  const my = (g.y1 + g.y2) / 2;
  const len = Math.hypot(g.x2 - g.x1, g.y2 - g.y1) || 1;
  const nx = -(g.y2 - g.y1) / len;
  const ny = (g.x2 - g.x1) / len;
  return { mx, my, nx, ny, cx: mx + nx * g.bend * 2, cy: my + ny * g.bend * 2 };
};

/**
 * A line is a card: both ends are points relative to the card's top left, `bend` bulges it
 * sideways. Drag an end to move it, the middle dot to bend. The card's box follows the line.
 */
export const Line = ({ id, fields, selected }: { id: string; fields: Fields; selected: boolean }) => {
  const client = useClient();
  const { getZoom } = useReactFlow();
  const drag = useRef<{ part: string; x: number; y: number; g: LineGeo; pos: { x: number; y: number } } | null>(null);
  const g = geoOf(fields);
  const pos = (fields.pos ?? { x: 0, y: 0 }) as { x: number; y: number };
  const color = typeof fields.color === 'string' && fields.color ? fields.color : '#1E1E1E';
  const weight = num(fields.weight, 2);
  const { mx, my, cx, cy } = curve(g);
  const markerId = `arrow-${id}`;
  const w = Math.max(20, Math.max(g.x1, g.x2) + 10);
  const h = Math.max(20, Math.max(g.y1, g.y2) + 10);

  const down = (e: ReactPointerEvent<SVGCircleElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { part: e.currentTarget.dataset.part ?? '', x: e.clientX, y: e.clientY, g, pos };
  };
  const move = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.x) / getZoom();
    const dy = (e.clientY - d.y) / getZoom();
    let next = d.g;
    if (d.part === 'a') next = { ...d.g, x1: d.g.x1 + dx, y1: d.g.y1 + dy };
    if (d.part === 'b') next = { ...d.g, x2: d.g.x2 + dx, y2: d.g.y2 + dy };
    if (d.part === 'mid') {
      const c = curve(d.g);
      next = { ...d.g, bend: Math.round(d.g.bend + (dx * c.nx + dy * c.ny) / 2) };
      client.update(id, { bend: next.bend });
      return;
    }
    // keep both ends inside the box with 10 px to spare: the box moves, the ends are re-based
    const minX = Math.min(next.x1, next.x2) - 10;
    const minY = Math.min(next.y1, next.y2) - 10;
    const g2: LineGeo = { ...next, x1: Math.round(next.x1 - minX), y1: Math.round(next.y1 - minY), x2: Math.round(next.x2 - minX), y2: Math.round(next.y2 - minY) };
    const p2 = { x: Math.round(d.pos.x + minX), y: Math.round(d.pos.y + minY) };
    d.g = g2;
    d.pos = p2;
    d.x = e.clientX;
    d.y = e.clientY;
    client.update(id, { ...g2, pos: p2 });
  };
  const up = () => {
    drag.current = null;
    client.flush();
  };
  const toggle = (name: string) => client.setFields(id, { [name]: fields[name] !== true });

  return (
    <div className="line-box" style={{ width: w, height: h }} data-testid={`line-${id}`}>
      <svg className="line-svg">
        <defs>
          <marker id={markerId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" fill={color} />
          </marker>
        </defs>
        <path d={`M${g.x1} ${g.y1} Q${cx} ${cy} ${g.x2} ${g.y2}`} stroke="transparent" strokeWidth={16} fill="none" className="line-hit" />
        <path
          data-testid={`line-path-${id}`}
          d={`M${g.x1} ${g.y1} Q${cx} ${cy} ${g.x2} ${g.y2}`}
          stroke={color}
          strokeWidth={weight}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={fields.dashed === true ? `${weight * 4} ${weight * 3}` : undefined}
          markerStart={fields.startArrow === true ? `url(#${markerId})` : undefined}
          markerEnd={fields.endArrow === true ? `url(#${markerId})` : undefined}
        />
        {selected && (
          <>
            <circle className="line-handle nodrag" data-testid={`line-a-${id}`} cx={g.x1} cy={g.y1} r={5} data-part="a" onPointerDown={down} onPointerMove={move} onPointerUp={up} />
            <circle className="line-handle nodrag" data-testid={`line-b-${id}`} cx={g.x2} cy={g.y2} r={5} data-part="b" onPointerDown={down} onPointerMove={move} onPointerUp={up} />
            <circle className="line-handle line-mid nodrag" cx={(mx + cx) / 2} cy={(my + cy) / 2} r={4} data-part="mid" onPointerDown={down} onPointerMove={move} onPointerUp={up} />
          </>
        )}
      </svg>
      {typeof fields.label === 'string' && fields.label && !selected && (
        <span className="line-label" style={{ left: (mx + cx) / 2, top: (my + cy) / 2 }}>{fields.label}</span>
      )}
      {selected && (
        <div className="line-tools nodrag" data-testid={`line-tools-${id}`}>
          <button aria-pressed={fields.startArrow === true} aria-label="Arrow at start" onClick={() => toggle('startArrow')}>{'\u2190'}</button>
          <button aria-pressed={fields.endArrow === true} aria-label="Arrow at end" onClick={() => toggle('endArrow')}>{'\u2192'}</button>
          <button aria-pressed={fields.dashed === true} aria-label="Dashed" onClick={() => toggle('dashed')}>- -</button>
          <button aria-label="Line weight" onClick={() => client.setFields(id, { weight: weight >= 8 ? 1 : weight < 2 ? 2 : weight < 4 ? 4 : 8 })}>{weight}px</button>
          {LINE_COLORS.map((c) => (
            <button key={c} className={`pen-color ${color === c ? 'on' : ''}`} style={{ background: c }} aria-label={`Line color ${c}`} onClick={() => client.setFields(id, { color: c })} />
          ))}
          <TextField label="Line label" className="line-label-input" value={typeof fields.label === 'string' ? fields.label : ''} onChange={(v) => client.update(id, { label: v })} onBlur={() => client.flush()} />
        </div>
      )}
    </div>
  );
};

/** Fields of a new line, in the middle of the view. */
export const newLineFields = () => ({ x1: 10, y1: 10, x2: 170, y2: 50, bend: 0, endArrow: true, weight: 2, color: '#1E1E1E' });
