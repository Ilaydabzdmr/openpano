import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, useReactFlow, type EdgeProps } from '@xyflow/react';
import type { Editor } from '@tiptap/react';

import { useBrush } from '../hooks/useBrush';
import { getPen, penCursor, usePen } from '../pen';
import type { BoardEdge, DocumentData, Stroke } from '../types';
import { RichText } from './RichText';
import { TextStyleMenu } from './Sidebar';
import { StrokePath } from './StrokePath';
import styles from './Board.module.css';

/* ---------- Kartlar arası bağlantı ---------- */

export const StyledEdge = ({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, label, selected }: EdgeProps<BoardEdge>) => {
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const style = data?.style ?? {};
  const color = selected ? 'var(--accent)' : style.color || 'var(--edge)';
  const weight = style.weight ?? 1.5;
  const marker = `edge-arrow-${id}`;
  return (
    <>
      <defs>
        <marker id={marker} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" fill={color} />
        </marker>
      </defs>
      <BaseEdge
        id={id}
        path={path}
        interactionWidth={18}
        style={{ stroke: color, strokeWidth: weight, strokeDasharray: style.dashed ? `${weight * 4} ${weight * 3}` : undefined }}
        markerStart={style.startArrow ? `url(#${marker})` : undefined}
        markerEnd={style.endArrow === false ? undefined : `url(#${marker})`}
      />
      {label ? (
        <EdgeLabelRenderer>
          <div className={styles.edgeLabel} style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}>
            {label}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
};

/* ---------- Belge (tam ekran) ---------- */

export const DocumentModal = ({ data, onChange, onClose }: { data: DocumentData; onChange: (patch: Partial<DocumentData>) => void; onClose: () => void }) => {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [styleOpen, setStyleOpen] = useState(false);
  const [, setTick] = useState(0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  useEffect(() => {
    if (!editor) return;
    const bump = () => setTick((t) => t + 1);
    editor.on('transaction', bump);
    return () => {
      editor.off('transaction', bump);
    };
  }, [editor]);
  const btn = (label: string, active: boolean, run: () => void) => (
    <button type="button" className={active ? styles.on : ''} onMouseDown={(e) => e.preventDefault()} onClick={run}>
      {label}
    </button>
  );
  return (
    <div className={styles.docOverlay} role="dialog" aria-modal="true" aria-label={data.title}>
      <div className={styles.docSheet}>
        <header className={styles.docBar}>
          <button type="button" className={styles.docClose} onClick={onClose}>
            ← Back to board
          </button>
          {editor ? (
            <div className={styles.docTools}>
              <div className={styles.docStyleWrap}>
                {btn('Aa', styleOpen, () => setStyleOpen((o) => !o))}
                {styleOpen ? (
                  <div className={styles.docStylePop} onMouseDown={(e) => e.preventDefault()}>
                    <TextStyleMenu editor={editor} close={() => setStyleOpen(false)} />
                  </div>
                ) : null}
              </div>
              {btn('B', editor.isActive('bold'), () => editor.chain().focus().toggleBold().run())}
              {btn('I', editor.isActive('italic'), () => editor.chain().focus().toggleItalic().run())}
              {btn('U', editor.isActive('underline'), () => editor.chain().focus().toggleUnderline().run())}
              {btn('S', editor.isActive('strike'), () => editor.chain().focus().toggleStrike().run())}
              {btn('• Liste', editor.isActive('bulletList'), () => editor.chain().focus().toggleBulletList().run())}
              {btn('1. Liste', editor.isActive('orderedList'), () => editor.chain().focus().toggleOrderedList().run())}
              {btn('“ ”', editor.isActive('blockquote'), () => editor.chain().focus().toggleBlockquote().run())}
              {btn('—', false, () => editor.chain().focus().setHorizontalRule().run())}
            </div>
          ) : null}
        </header>
        <input className={styles.docTitle} value={data.title} placeholder="Untitled document" onChange={(e) => onChange({ title: e.target.value })} />
        <RichText
          doc={data.doc}
          text={data.text}
          editable
          placeholder="Start writing…"
          className={styles.docBody}
          onReady={setEditor}
          onChange={(doc, text) => onChange({ doc, text })}
        />
      </div>
    </div>
  );
};

/* ---------- Serbest çizim (Draw aracı) ---------- */

/** Tuvalin üstüne serilen çizim katmanı. Çizgiler tuval koordinatında tutulur. */
export const DrawLayer = ({
  strokes,
  setStrokes,
  onInk,
}: {
  strokes: Stroke[];
  setStrokes: (fn: (s: Stroke[]) => Stroke[]) => void;
  /** Bekleyen çizgiler + çizilmekte olan, her değişimde (başkaları canlı görsün diye). Kapanınca boş liste. */
  onInk?: (strokes: Stroke[]) => void;
}) => {
  const { screenToFlowPosition, getViewport } = useReactFlow();
  const { tool } = usePen();
  const brush = useBrush();
  const [live, setLive] = useState<Stroke | null>(null);
  const liveRef = useRef<Stroke | null>(null);
  useLayoutEffect(() => {
    liveRef.current = live;
  }, [live]);
  const shown = brush.draft ?? strokes;
  const inkRef = useRef(onInk);
  useLayoutEffect(() => {
    inkRef.current = onInk;
  });
  useEffect(() => {
    inkRef.current?.(live ? [...shown, live] : shown);
  }, [shown, live]);
  useEffect(() => () => inkRef.current?.([]), []);
  const vp = getViewport();

  const at = (e: ReactPointerEvent) => {
    const p = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    return [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10];
  };

  return (
    <div
      className={styles.drawLayer}
      style={{ cursor: penCursor(tool) }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        const [x, y] = at(e);
        const pen = getPen();
        if (pen.tool !== 'pen') {
          brush.start(strokes, x, y, vp.zoom);
          return;
        }
        setLive({ color: pen.color, size: pen.size, points: [x, y] });
      }}
      onPointerMove={(e) => {
        if (e.buttons !== 1) return;
        const [x, y] = at(e);
        if (getPen().tool !== 'pen') {
          brush.move(x, y, vp.zoom);
          return;
        }
        setLive((s) => (s ? { ...s, points: [...s.points, x, y] } : s));
      }}
      onPointerUp={() => {
        const done = liveRef.current;
        if (done) setStrokes((s) => [...s, done]);
        const change = brush.end();
        if (change) setStrokes(() => change.to);
        setLive(null);
      }}
    >
      <svg width="100%" height="100%">
        <g transform={`translate(${vp.x} ${vp.y}) scale(${vp.zoom})`}>
          {(live ? [...shown, live] : shown).map((s, i) => (
            <StrokePath key={i} stroke={s} />
          ))}
        </g>
      </svg>
      <p className={styles.drawHint}>{brush.missed ? 'No closed shape here. Close the outline, then click inside it' : 'Drawing mode: press “Done” on the left when finished'}</p>
    </div>
  );
};
