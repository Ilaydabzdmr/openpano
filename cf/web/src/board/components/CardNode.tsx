import { memo, useRef, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { Handle, NodeResizeControl, NodeResizer, Position, useReactFlow, type NodeProps } from '@xyflow/react';

import { renameBoard } from '../api';
import { parseBoardIcon } from '../boardIcons';
import { targetKey, useBoardActions, type Target } from '../context';
import { TRANSPARENT, isDark, resolveColor } from '../palette';
import type { BoardLinkData, BoardNode, CardData, ColumnData, CommonData, LineData, StackableData } from '../types';
import { DrawingBody, StackableBody } from './CardBody';
import styles from './Board.module.css';

const SIDES = [Position.Top, Position.Right, Position.Bottom, Position.Left];

/** Kart zemini ve yazı rengi. */
export const cardStyle = (data: CommonData): CSSProperties => {
  const bg = resolveColor(data.color);
  if (bg === TRANSPARENT) return { background: 'transparent', boxShadow: 'none' };
  if (!bg) return {};
  return { background: bg, color: isDark(bg) ? '#FFFFFF' : 'var(--pastel-ink)' };
};

const countLabel = (n: number) => (n === 0 ? 'Empty' : `${n} cards`);

/** Kartın altındaki açıklama, etiketler, tepkiler ve yorum sayısı. */
const CardFooter = ({ data, target }: { data: CommonData & { kind: string }; target: Target }) => {
  const { patch, me, openPanel, setFocusedItem } = useBoardActions();
  const reactions = Object.entries(data.reactions ?? {}).filter(([, who]) => who.length > 0);
  const comments = data.comments?.length ?? 0;
  const showCaption = data.showCaption || Boolean(data.caption);
  if (!showCaption && !data.labels?.length && !reactions.length && !comments) return null;
  return (
    <div className={styles.footer}>
      {showCaption ? (
        <input
          className={`${styles.caption} nodrag`}
          value={data.caption ?? ''}
          placeholder="Add a description"
          aria-label="Description"
          onChange={(e) => patch(target, { caption: e.target.value })}
        />
      ) : null}
      {data.labels?.length || reactions.length || comments ? (
        <div className={styles.chips}>
          {data.labels?.map((label) => (
            <span key={label.id} className={styles.labelChip} style={{ background: label.color }}>
              {label.name}
            </span>
          ))}
          {reactions.map(([emoji, who]) => {
            const mine = who.some((w) => w.key === me.key);
            return (
              <button
                key={emoji}
                type="button"
                className={`${styles.reactionChip} ${mine ? styles.reactionMine : ''} nodrag`}
                title={who.map((w) => w.name).join(', ')}
                onClick={() =>
                  patch(target, (d) => {
                    const current = d.reactions?.[emoji] ?? [];
                    const next = current.some((w) => w.key === me.key) ? current.filter((w) => w.key !== me.key) : [...current, { key: me.key, name: me.name }];
                    return { reactions: { ...d.reactions, [emoji]: next } };
                  })
                }
              >
                {emoji} <span>{who.length}</span>
              </button>
            );
          })}
          {comments ? (
            <button
              type="button"
              className={`${styles.commentChip} nodrag`}
              onClick={() => {
                if (target.itemId) setFocusedItem(target);
                openPanel('comment');
              }}
            >
              💬 {comments}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};

/** Sütundaki ya da tuvaldeki bir kartın içi + altı. */
export const CardFace = ({ data, target, selected }: { data: StackableData; target: Target; selected?: boolean }) => {
  const { patch } = useBoardActions();
  return (
    <>
      {data.strip ? <div className={styles.strip} style={{ background: data.strip }} /> : null}
      <StackableBody data={data} target={target} selected={selected} onChange={(p) => patch(target, p)} />
      <CardFooter data={data} target={target} />
    </>
  );
};

const ColumnBody = ({ id, data }: { id: string; data: ColumnData }) => {
  const { updateNodeData } = useReactFlow<BoardNode>();
  const { popOutOfColumn, focusedItem, setFocusedItem, setEditing, editing } = useBoardActions();

  return (
    <div className={styles.column}>
      <div className={styles.columnHead}>
        <input
          className={`${styles.columnTitle} nodrag`}
          value={data.title}
          placeholder="Untitled"
          aria-label="Column title"
          onChange={(e) => updateNodeData(id, { title: e.target.value })}
        />
        <span className={styles.meta}>{countLabel(data.items.length)}</span>
        <button
          type="button"
          className={`${styles.collapse} nodrag`}
          title={data.collapsed ? 'Expand' : 'Collapse'}
          aria-label={data.collapsed ? 'Expand column' : 'Collapse column'}
          onClick={() => updateNodeData(id, { collapsed: !data.collapsed })}
        >
          {data.collapsed ? '+' : '–'}
        </button>
      </div>
      {data.collapsed ? null : (
        <div className={styles.columnItems}>
          {data.items.length === 0 ? <div className={styles.columnEmpty}>Drag cards here</div> : null}
          {data.items.map((item) => {
            const target = { nodeId: id, itemId: item.id };
            const key = targetKey(target);
            const focused = focusedItem && targetKey(focusedItem) === key;
            return (
              <div
                key={item.id}
                className={`${styles.stacked} ${focused ? styles.stackedFocus : ''}`}
                style={cardStyle(item.data)}
                onPointerDown={() => {
                  if (!focused) setFocusedItem(target);
                }}
                onDoubleClick={() => {
                  if (['note', 'heading', 'sketch'].includes(item.data.kind) && editing !== key) setEditing(key);
                }}
              >
                <div className={styles.stackedActions}>
                  <button type="button" className="nodrag" title="Move out to canvas" aria-label="Move out to canvas" onClick={() => popOutOfColumn(id, item.id)}>
                    ↗
                  </button>
                </div>
                <CardFace data={item.data} target={target} selected={Boolean(focused)} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export const BoardGlyph = () => (
  <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true">
    <rect x="4" y="4" width="7" height="7" rx="1.5" />
    <rect x="13" y="4" width="7" height="7" rx="1.5" />
    <rect x="4" y="13" width="7" height="7" rx="1.5" />
    <rect x="13" y="13" width="7" height="7" rx="1.5" opacity=".45" />
  </svg>
);

/** Pano kartının kapağı: görsel > seçilen simge > varsayılan pano simgesi. */
const BoardCover = ({ icon, cover }: { icon?: string; cover?: string }) => {
  if (cover) return <img className={styles.boardCoverImg} src={cover} alt="" draggable={false} />;
  const parsed = parseBoardIcon(icon);
  if (!parsed) return <BoardGlyph />;
  if (parsed.type === 'icon')
    return (
      <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={parsed.icon.d} />
      </svg>
    );
  if (parsed.type === 'text') return <span className={styles.boardCoverText}>{parsed.text}</span>;
  return <span className={styles.boardCoverEmoji}>{parsed.emoji}</span>;
};

const BoardLinkBody = ({ id, data }: { id: string; data: BoardLinkData }) => {
  const { updateNodeData } = useReactFlow<BoardNode>();
  const { openBoard, boardCounts, boardOwners, members, me } = useBoardActions();
  const count = boardCounts[data.boardId];
  const owner = boardOwners[data.boardId] ?? null;
  const ownerName = owner ? (owner === me.key ? 'Your board' : `${members.find((m) => m.key === owner)?.name ?? 'A member'}'s board`) : null;
  const bg = resolveColor(data.color) || 'var(--accent)';
  // Simge tutulup sürüklenebilsin: tık yalnız fare kıpırdamadıysa panoyu açar.
  const down = useRef<{ x: number; y: number } | null>(null);
  return (
    <div className={styles.boardLink} onDoubleClick={() => openBoard(data.boardId)} title="Click to open, drag to move">
      <button
        type="button"
        className={`${styles.boardTile} ${data.cover ? styles.boardTileCover : ''}`}
        style={{ background: bg, color: bg === 'var(--accent)' ? 'var(--on-accent)' : isDark(bg) ? '#fff' : 'var(--pastel-ink)' }}
        onPointerDown={(e) => {
          down.current = { x: e.clientX, y: e.clientY };
        }}
        onClick={(e) => {
          const start = down.current;
          down.current = null;
          if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) return;
          openBoard(data.boardId);
        }}
        aria-label={`Open board ${data.title}`}
      >
        <BoardCover icon={data.icon} cover={data.cover} />
        {ownerName ? (
          <span className={styles.boardLock} title={`${ownerName}: others ask to join`}>
            <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden="true">
              <path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
            </svg>
          </span>
        ) : null}
      </button>
      <input
        className={`${styles.boardTitle} nodrag`}
        value={data.title}
        aria-label="Board name"
        onChange={(e) => updateNodeData(id, { title: e.target.value })}
        onBlur={(e) =>
          void renameBoard(data.boardId, e.target.value.trim() || 'Untitled board').catch((error: unknown) => console.error('Board rename failed:', error))
        }
      />
      <span className={styles.meta}>{ownerName ?? (count === undefined ? ' ' : countLabel(count))}</span>
    </div>
  );
};

/* ---------- Serbest çizgi ---------- */

/** Uç noktalarını ve eğimini sürükleyerek değiştirilen çizgi. Kart kutusu çizgiyi saran alan. */
const LineBody = ({ id, data, selected }: { id: string; data: LineData; selected: boolean }) => {
  const { getZoom, updateNode } = useReactFlow<BoardNode>();
  const drag = useRef<{ part: 'a' | 'b' | 'mid'; x: number; y: number; start: LineData } | null>(null);
  const color = resolveColor(data.color) || 'var(--text)';
  const weight = data.weight ?? 2;
  const mx = (data.x1 + data.x2) / 2;
  const my = (data.y1 + data.y2) / 2;
  const len = Math.hypot(data.x2 - data.x1, data.y2 - data.y1) || 1;
  const nx = -(data.y2 - data.y1) / len;
  const ny = (data.x2 - data.x1) / len;
  const cx = mx + nx * data.bend * 2;
  const cy = my + ny * data.bend * 2;
  const pathD = `M${data.x1} ${data.y1} Q${cx} ${cy} ${data.x2} ${data.y2}`;
  const markerId = `arrow-${id}`;

  const onDown = (e: ReactPointerEvent<SVGCircleElement>) => {
    const part = e.currentTarget.dataset.part as 'a' | 'b' | 'mid';
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { part, x: e.clientX, y: e.clientY, start: data };
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const zoom = getZoom();
    const dx = (e.clientX - d.x) / zoom;
    const dy = (e.clientY - d.y) / zoom;
    updateNode(id, (node) => {
      const s = d.start;
      let next: LineData = { ...s };
      if (d.part === 'a') next = { ...s, x1: s.x1 + dx, y1: s.y1 + dy };
      if (d.part === 'b') next = { ...s, x2: s.x2 + dx, y2: s.y2 + dy };
      if (d.part === 'mid') {
        const proj = dx * nx + dy * ny;
        return { data: { ...s, bend: Math.round(s.bend + proj / 2) } };
      }
      // Kutuyu yeniden hesapla: uçlar kutunun içinde 10px boşlukla kalsın.
      const minX = Math.min(next.x1, next.x2) - 10;
      const minY = Math.min(next.y1, next.y2) - 10;
      const shifted: LineData = { ...next, x1: next.x1 - minX, y1: next.y1 - minY, x2: next.x2 - minX, y2: next.y2 - minY };
      d.start = shifted;
      d.x = e.clientX;
      d.y = e.clientY;
      return {
        position: { x: node.position.x + minX, y: node.position.y + minY },
        width: Math.max(20, Math.abs(next.x2 - next.x1) + 20),
        height: Math.max(20, Math.abs(next.y2 - next.y1) + 20),
        data: shifted,
      };
    });
  };
  const onUp = () => {
    drag.current = null;
  };

  return (
    <div className={styles.lineBox}>
      <svg className={styles.lineSvg}>
        <defs>
          <marker id={markerId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" fill={color} />
          </marker>
        </defs>
        <path d={pathD} stroke="transparent" strokeWidth={16} fill="none" className={styles.lineHit} />
        <path
          d={pathD}
          stroke={color}
          strokeWidth={weight}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={data.dashed ? `${weight * 4} ${weight * 3}` : undefined}
          markerStart={data.startArrow ? `url(#${markerId})` : undefined}
          markerEnd={data.endArrow ? `url(#${markerId})` : undefined}
        />
        {selected ? (
          <>
            <circle className={`${styles.lineHandle} nodrag`} cx={data.x1} cy={data.y1} r={5} data-part="a" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} />
            <circle className={`${styles.lineHandle} nodrag`} cx={data.x2} cy={data.y2} r={5} data-part="b" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} />
            <circle className={`${styles.lineHandle} ${styles.lineMid} nodrag`} cx={(mx + cx) / 2} cy={(my + cy) / 2} r={4} data-part="mid" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} />
          </>
        ) : null}
      </svg>
      {data.label ? (
        <span className={styles.lineLabel} style={{ left: (mx + cx) / 2, top: (my + cy) / 2 }}>
          {data.label}
        </span>
      ) : null}
    </div>
  );
};

const freeResize = (data: CardData) => ['note', 'image', 'sketch', 'video', 'map', 'heading', 'drawing', 'swatch'].includes(data.kind);
const EDITABLE_ON_DOUBLE_CLICK = new Set(['note', 'heading', 'sketch', 'map', 'video']);

export const CardNode = memo(({ id, data, selected }: NodeProps<BoardNode>) => {
  const { dropTargetId, editing, setEditing } = useBoardActions();
  const target = { nodeId: id };

  if (data.kind === 'line') return <LineBody id={id} data={data} selected={selected} />;

  const isBoard = data.kind === 'board';
  const bare = isBoard || data.kind === 'drawing';

  return (
    <>
      {bare || data.locked ? null : freeResize(data) ? (
        <NodeResizer isVisible={selected} minWidth={120} minHeight={40} lineClassName={styles.resizeLine} handleClassName={styles.resizeHandle} />
      ) : (
        <NodeResizeControl position="right" resizeDirection="horizontal" minWidth={160} className={styles.sideResize} />
      )}

      {data.kind === 'drawing'
        ? null
        : SIDES.map((side) => <Handle key={side} id={side} type="source" position={side} className={styles.handle} />)}

      <div
        className={[
          styles.card,
          bare ? styles.boardCard : '',
          data.kind === 'column' ? styles.columnCard : '',
          data.kind === 'heading' ? styles.headingCard : '',
          dropTargetId === id ? styles.dropTarget : '',
          selected ? styles.selected : '',
          editing === id ? styles.editingCard : '',
        ].join(' ')}
        style={bare ? undefined : cardStyle(data)}
        onDoubleClick={() => {
          if (EDITABLE_ON_DOUBLE_CLICK.has(data.kind) && editing !== id) setEditing(id);
        }}
      >
        {data.kind === 'column' ? (
          <>
            {data.strip ? <div className={styles.strip} style={{ background: data.strip }} /> : null}
            <ColumnBody id={id} data={data} />
          </>
        ) : data.kind === 'board' ? (
          <BoardLinkBody id={id} data={data} />
        ) : data.kind === 'drawing' ? (
          <DrawingBody data={data} />
        ) : (
          <CardFace data={data} target={target} selected={selected} />
        )}
      </div>
    </>
  );
});

CardNode.displayName = 'CardNode';
