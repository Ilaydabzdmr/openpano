import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Logo } from '../../ui/Logo';
import { ProposalHighlight } from './ProposalHighlight';
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Position,
  type FinalConnectionState,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { Editor } from '@tiptap/react';

import { NotificationBell } from '../../ui/NotificationBell';
import { AvatarStack } from './AvatarStack';
import { authedFetch, signOut, useAuth } from '../../auth';
import { uploadImage } from '../../images';
import {
  createChildBoard,
  defaultData,
  defaultSize,
  deleteBoard,
  loadBoardContent,
  loadBoardMembers,
  loadBoardPath,
  loadCardCounts,
  loadBoardOwners,
  loadRootBoard,
  newId,
  renameBoard,
  seedBoardCards,
  uploadBoardFile,
} from '../api';
import { BoardActionsContext, targetKey, type BoardActions, type Target } from '../context';
import type { VcEvent } from '../../../../shared/protocol';
import { HistoryPanel } from './HistoryPanel';
import { BranchDecision } from './BranchDecision';
import { listProposals } from '../../home/proposalsApi';
import { SuggestBar } from './SuggestBar';
import { isSuggestBranch, suggestBranch } from '../../../../shared/roles';
import { SharePanel } from './SharePanel';
import { useBoardSync, type SaveState } from '../hooks/useBoardSync';
import { useHistory } from '../hooks/useHistory';
import {
  isStackable,
  type BoardContent,
  type BoardEdge,
  type BoardMeta,
  type BoardNode,
  type BoardPeer,
  type CardData,
  type CardKind,
  type ColumnData,
  type Label,
  type StackableData,
  type Stroke,
} from '../types';
import { InkContext } from '../ink';
import { clearPenHistory, getPenHistory, setPenHistory } from '../pen';
import { embedUrl } from './CardBody';
import { CardInfo, type InfoAt } from './CardInfo';
import { CardNode } from './CardNode';
import { BoardInk, Cursors } from './Cursors';
import { arrowCursorCss, cursorColor, cursorKindAt } from '../cursorShape';
import { CanvasMenu, type CanvasMenuAt } from './CanvasMenu';
import { DocumentModal, DrawLayer, StyledEdge } from './Extras';
import { textToDoc } from './RichText';
import { DRAG_MIME, Sidebar, type Selection, type SidebarOps } from './Sidebar';
import styles from './Board.module.css';

const nodeTypes = { card: CardNode };
const edgeTypes = { styled: StyledEdge };
const IMAGE_URL = /\.(png|jpe?g|gif|webp|avif)(\?.*)?$/i;
const UPLOADABLE_IMAGE = ['image/png', 'image/jpeg', 'image/webp'];
const ALL_KINDS: CardKind[] = ['note', 'heading', 'todo', 'link', 'image', 'column', 'board', 'comment', 'table', 'line', 'sketch', 'swatch', 'document', 'audio', 'map', 'video', 'file'];

const OPPOSITE: Record<Position, Position> = { top: Position.Bottom, bottom: Position.Top, left: Position.Right, right: Position.Left } as Record<Position, Position>;

export const GUEST_KEY = 'guest';
const boardUrl = (meta: { id: string }) => `/pano/${meta.id}`;

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && Boolean(target.closest('input, textarea, [contenteditable="true"]'));

const saveLabels: Record<SaveState, string> = {
  saved: 'Saved',
  saving: 'Saving…',
  error: 'Could not save, retrying',
};

type TopBarProps = {
  path: BoardMeta[];
  /** Verilirse başlık düzenlenebilir. */
  onRename?: (title: string) => void;
  actions?: ReactNode;
  status?: ReactNode;
};

const TopBar = ({ path, onRename, actions, status }: TopBarProps) => {
  const current = path[path.length - 1];
  const [draft, setDraft] = useState<{ id: string; value: string } | null>(null);
  const value = draft && current && draft.id === current.id ? draft.value : (current?.title ?? 'Board');
  return (
    <header className={styles.topbar}>
      <div className={styles.topRow}>
        <nav aria-label="Board path" className={styles.crumbs}>
          <Link to="/" className={`${styles.crumb} ${styles.brand}`}>
            <Logo size={20} />
            openpano
          </Link>
          {path.map((step, index) => (
            <span key={step.id} className={styles.crumbStep}>
              <span className={styles.crumbSep}>/</span>
              <span className={styles.crumbIcon} aria-hidden="true" />
              {index === path.length - 1 ? (
                <span aria-current="page" className={styles.crumbCurrent}>
                  {step.title}
                </span>
              ) : (
                <Link to={boardUrl(step)} className={styles.crumb}>
                  {step.title}
                </Link>
              )}
            </span>
          ))}
        </nav>
        <div className={styles.status}>{status}</div>
      </div>
      <div className={styles.titleRow}>
        <span />
        {onRename && current ? (
          <input
            className={styles.boardHeading}
            value={value}
            aria-label="Board name"
            size={Math.max(8, value.length + 1)}
            onChange={(e) => setDraft({ id: current.id, value: e.target.value })}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            onBlur={() => {
              const next = value.trim();
              setDraft(null);
              if (next && next !== current.title) onRename(next);
            }}
          />
        ) : (
          <h1 className={styles.boardHeading}>{current?.title ?? 'Board'}</h1>
        )}
        <div className={styles.actions}>{actions}</div>
      </div>
    </header>
  );
};

/** Dosyanın gideceği kart türü. */
const kindForFile = (file: File): CardKind => {
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('audio/')) return 'audio';
  if (file.type.startsWith('video/')) return 'video';
  return 'file';
};

type CanvasProps = { content: BoardContent; initialPath: BoardMeta[]; me: BoardPeer; branch: string };

const Canvas = ({ content, initialPath, me, branch }: CanvasProps) => {
  const isOwner = useAuth().user?.owner === true;
  const guest = me.key === GUEST_KEY;
  const navigate = useNavigate();
  const location = useLocation();
  const { screenToFlowPosition, getIntersectingNodes, deleteElements, updateNodeData } = useReactFlow<BoardNode, BoardEdge>();
  const [nodes, setNodes, onNodesChange] = useNodesState<BoardNode>(content.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<BoardEdge>(content.edges);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [path, setPath] = useState(initialPath);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditingState] = useState<string | null>(null);
  const [info, setInfo] = useState<InfoAt | null>(null);
  const closeInfo = useCallback(() => setInfo(null), []);
  /** Sağ tık > Edit: çift tıkla aynı yol. Pano kartı panoyu açar, belge kartı belgeyi; öbürleri düzenleme kipine girer. */
  const editCard = (id: string) => {
    const node = nodesRef.current.find((n) => n.id === id);
    if (!node) return;
    setNodes((list) => list.map((n) => ({ ...n, selected: n.id === id })));
    if (node.data.kind === 'board') navigate(`/pano/${node.data.boardId}`);
    else if (node.data.kind === 'document') setDocTarget({ nodeId: id });
    else setEditing(id);
  };
  const [canvasMenu, setCanvasMenu] = useState<CanvasMenuAt | null>(null);
  const closeCanvasMenu = useCallback(() => setCanvasMenu(null), []);
  const [activeEditor, setActiveEditor] = useState<Editor | null>(null);
  const [focusedItem, setFocusedItem] = useState<Target | null>(null);
  const [todoFocus, setTodoFocus] = useState<{ key: string; itemId: string } | null>(null);
  const [cellFocus, setCellFocus] = useState<{ key: string; r: number; c: number } | null>(null);
  const [menuState, setMenuState] = useState<{ key: string; name: string } | null>(null);
  const [drawMode, setDrawModeState] = useState(false);
  const [drawStrokes, setDrawStrokes] = useState<Stroke[]>([]);
  // Çizim modunun kendi geri alma geçmişi (her çizgi / silme bir adım).
  const drawRef = useRef<Stroke[]>([]);
  const drawPast = useRef<Stroke[][]>([]);
  const drawFuture = useRef<Stroke[][]>([]);
  const [docTarget, setDocTarget] = useState<Target | null>(null);
  const [members, setMembers] = useState<BoardPeer[]>([]);
  const [trashHot, setTrashHot] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const pressedRef = useRef(false);
  // Yalnız panoda başka biri varken hesaplanır; screenToFlowPosition yerleşim okuduğu için fare hareketinde ucuz tutulur.
  const arrowStyle = useMemo(() => ({ '--cursor-arrow': arrowCursorCss(cursorColor(me.key)) }) as CSSProperties, [me.key]);
  const emitCursor = (e: { clientX: number; clientY: number; target: EventTarget | null }, pressed: boolean) => {
    const p = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    sendCursor(Math.round(p.x), Math.round(p.y), cursorKindAt(e.target, { drawMode, pressed }));
  };
  const trashRef = useRef<HTMLButtonElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<Target | null>(null);
  const boardId = content.meta.id;

  const history = useHistory(nodes, edges, setNodes, setEdges);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [vcEvent, setVcEvent] = useState<{ n: number; event: VcEvent } | null>(null);
  const { role, revoked, saveState, peers, connected, cursors, sendCursor, hasOthers, inks, sendInk, getYDoc, canSeedY, yEpoch } = useBoardSync({
    branch,
    onVc: (event) => setVcEvent((cur) => ({ n: (cur?.n ?? 0) + 1, event })),
    initial: content,
    nodes,
    edges,
    setNodes,
    setEdges,
    me,
    onRemoteApplied: history.markRemote,
    onBoardChange: (meta) => {
      if (!meta) {
        setNotice('This board was deleted by someone else.');
        return;
      }
      setPath((current) => current.map((step) => (step.id === meta.id ? meta : step)));
    },
  });
  const projectId = path[0]?.id ?? content.meta.id;
  const canManage = role === 'owner' || role === 'maintainer';
  // Açık projede üye olmayan girişli ziyaretçi mi? (üyelik proje sayfasından: üye değilse role null)
  const [visitor, setVisitor] = useState(false);
  useEffect(() => {
    if (guest || role !== 'viewer' || branch !== 'main') return;
    let live = true;
    authedFetch(`/api/p/${encodeURIComponent(projectId)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ role: string | null }>) : null))
      .then((d) => live && setVisitor(d?.role === null))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [guest, role, branch, projectId]);
  // Dal bilgisiz eski bildirimler panoya düşer; sahip/bakımcıya açık önerilere kısayol.
  const [openSuggestions, setOpenSuggestions] = useState<string[]>([]);
  useEffect(() => {
    if (!canManage || guest || branch !== 'main' || path[0]?.id !== boardId) return setOpenSuggestions([]);
    let live = true;
    void listProposals(projectId, 'open').then((l) => live && setOpenSuggestions(l.ok ? l.data.proposals.filter((p) => isSuggestBranch(p.branch)).map((p) => p.branch) : []));
    return () => {
      live = false;
    };
  }, [canManage, guest, branch, boardId, projectId, path]);
  const suggesting = !guest && branch === suggestBranch(me.key);
  useEffect(() => {
    if (!canManage || guest) return;
    let live = true;
    authedFetch(`/api/p/${encodeURIComponent(projectId)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ pendingRequests?: number }>) : null))
      .then((d) => live && setPendingCount(d?.pendingRequests ?? 0))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [canManage, guest, projectId, shareOpen]);

  useEffect(() => {
    loadBoardMembers()
      .then((list) => setMembers(list.length ? list : [me]))
      .catch(() => setMembers([me]));
  }, [me]);

  // Silinen pano kartının alt panosu hemen silinmez: geri alınırsa içeriği kaybolmasın.
  // Panodan çıkınca hâlâ silinmiş olanlar veritabanından kaldırılır.
  const pendingBoardDeletes = useRef(new Set<string>());
  useEffect(() => {
    for (const node of nodes) if (node.data.kind === 'board') pendingBoardDeletes.current.delete(node.data.boardId);
  }, [nodes]);
  useEffect(() => {
    const pending = pendingBoardDeletes.current;
    return () => {
      for (const id of pending) void deleteBoard(id).catch((error: unknown) => console.error('Board delete failed:', error));
    };
  }, []);

  useEffect(() => {
    const text = (location.state as { notice?: string } | null)?.notice;
    if (text) setNotice(text);
  }, [location.key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // Pano kartlarının altında "3 kart" yazısı için alt panoların kart sayıları.
  const childBoards = useMemo(() => nodes.flatMap((n) => (n.data.kind === 'board' ? [{ id: n.data.boardId, title: n.data.title }] : [])), [nodes]);
  const childBoardIds = useMemo(() => childBoards.map((b) => b.id).sort().join(','), [childBoards]);
  const [boardCounts, setBoardCounts] = useState<Record<string, number>>({});
  const [boardOwners, setBoardOwners] = useState<Record<string, string | null>>({});
  useEffect(() => {
    if (!childBoardIds) return;
    let active = true;
    loadCardCounts(childBoardIds.split(','))
      .then((counts) => active && setBoardCounts(counts))
      .catch((error: unknown) => console.error('Card counts failed:', error));
    loadBoardOwners(childBoardIds.split(','))
      .then((owners) => active && setBoardOwners(owners))
      .catch((error: unknown) => console.error('Board owners failed:', error));
    return () => {
      active = false;
    };
  }, [childBoardIds]);

  const boardLabels = useMemo(() => {
    const seen = new Map<string, Label>();
    const collect = (data: CardData) => data.labels?.forEach((l) => !seen.has(l.name) && seen.set(l.name, l));
    for (const n of nodes) {
      collect(n.data);
      if (n.data.kind === 'column') n.data.items.forEach((i) => collect(i.data));
    }
    return [...seen.values()];
  }, [nodes]);

  /* ---------- Veri erişimi ---------- */

  const nodesRef = useRef(nodes);
  useLayoutEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);

  /** Düzenleme biter: Milanote gibi boş kalan not/başlık kendiliğinden silinir. */
  const setEditing = useCallback(
    (next: string | null | ((cur: string | null) => string | null)) => {
      setEditingState((cur) => {
        const value = typeof next === 'function' ? next(cur) : next;
        if (cur && cur !== value && !cur.includes(':')) {
          const node = nodesRef.current.find((n) => n.id === cur);
          if (node && (node.data.kind === 'note' || node.data.kind === 'heading') && !node.data.text.trim()) {
            queueMicrotask(() => setNodes((list) => list.filter((n) => n.id !== cur)));
          }
        }
        return value;
      });
    },
    [setNodes],
  );

  const getData = useCallback((target: Target): CardData | null => {
    const node = nodesRef.current.find((n) => n.id === target.nodeId);
    if (!node) return null;
    if (!target.itemId) return node.data;
    if (node.data.kind !== 'column') return null;
    return node.data.items.find((i) => i.id === target.itemId)?.data ?? null;
  }, []);

  const patch = useCallback<BoardActions['patch']>(
    (target, p) => {
      if (!target.itemId) {
        updateNodeData(target.nodeId, (node) => (typeof p === 'function' ? p(node.data) : p));
        return;
      }
      updateNodeData(target.nodeId, (node) => ({
        items: (node.data as ColumnData).items.map((item) =>
          item.id === target.itemId ? { ...item, data: { ...item.data, ...(typeof p === 'function' ? p(item.data) : p) } as StackableData } : item,
        ),
      }));
    },
    [updateNodeData],
  );

  /* ---------- Kart ekleme ---------- */

  const viewportCenter = useCallback(() => {
    const box = wrapperRef.current?.getBoundingClientRect();
    return screenToFlowPosition(box ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : { x: 400, y: 300 });
  }, [screenToFlowPosition]);

  const placeNode = useCallback(
    (kind: CardKind, data: CardData, at: { x: number; y: number }, id: string = newId(), size?: { width: number; height?: number }) => {
      const { width, height } = size ?? defaultSize[kind];
      // Başka bir kartın üstüne düşmesin: boş yer bulana kadar çapraz kaydır.
      const position = { x: at.x - width / 2, y: at.y - (height ?? 80) / 2 };
      for (let i = 0; i < 12 && kind !== 'drawing'; i += 1) {
        if (getIntersectingNodes({ ...position, width, height: height ?? 120 }).length === 0) break;
        position.x += 32;
        position.y += 32;
      }
      const stamped = { ...data, createdBy: me.name, createdAt: new Date().toISOString() } as CardData;
      const node: BoardNode = { id, type: 'card', position, width, ...(height ? { height } : {}), data: stamped, selected: true };
      setNodes((current) => [...current.map((n) => ({ ...n, selected: false })), node]);
      setFocusedItem(null);
      if (kind === 'note' || kind === 'heading' || kind === 'comment') setEditing(id);
      return id;
    },
    [getIntersectingNodes, me.name, setNodes],
  );

  const addCard = useCallback(
    async (kind: CardKind, position?: { x: number; y: number }) => {
      const at = position ?? viewportCenter();
      if (kind !== 'board') {
        placeNode(kind, defaultData(kind), at);
        return;
      }
      try {
        const child = await createChildBoard(boardId, 'New board');
        placeNode('board', { kind: 'board', color: '', title: child.title, boardId: child.id }, at);
      } catch (error) {
        console.error('Board create failed:', error);
        setNotice('Could not open a new board.');
      }
    },
    [boardId, placeNode, viewportCenter],
  );

  const uploadInto = useCallback(
    (target: Target, file: File) => {
      const data = getData(target);
      if (!data) return;
      patch(target, { uploading: true, error: undefined } as Partial<CardData>);
      const useImageApi = data.kind === 'image' && UPLOADABLE_IMAGE.includes(file.type) && file.size <= 5 * 1024 * 1024;
      const job = useImageApi
        ? uploadImage(file, { kind: 'boards' }).then(({ url }) => ({ url, name: file.name, size: file.size, contentType: file.type }))
        : uploadBoardFile(file);
      job
        .then((up) =>
          patch(target, (d) =>
            d.kind === 'image'
              ? ({ url: up.url, uploading: false } as Partial<CardData>)
              : ({ url: up.url, name: up.name, size: up.size, contentType: up.contentType, uploading: false } as Partial<CardData>),
          ),
        )
        .catch((error: unknown) => patch(target, { uploading: false, error: error instanceof Error ? error.message : 'Upload failed.' } as Partial<CardData>));
    },
    [getData, patch],
  );

  const addFiles = useCallback(
    (files: File[], at: { x: number; y: number }) => {
      files.forEach((file, index) => {
        const kind = kindForFile(file);
        const id = placeNode(kind, defaultData(kind as Exclude<CardKind, 'board'>), { x: at.x + index * 32, y: at.y + index * 32 });
        // placeNode setNodes'u sıraya koyar; yükleme bir sonraki karede başlasın.
        requestAnimationFrame(() => uploadInto({ nodeId: id }, file));
      });
    },
    [placeNode, uploadInto],
  );

  /* ---------- Seçim ---------- */

  const selectedNodes = useMemo(() => nodes.filter((n) => n.selected), [nodes]);
  const selectedEdges = useMemo(() => edges.filter((e) => e.selected), [edges]);

  const selection = useMemo<Selection>(() => {
    if (selectedNodes.length > 1) return { type: 'multi', count: selectedNodes.length };
    if (selectedNodes.length === 1) {
      const node = selectedNodes[0];
      if (focusedItem && focusedItem.nodeId === node.id && node.data.kind === 'column') {
        const item = node.data.items.find((i) => i.id === focusedItem.itemId);
        if (item) return { type: 'card', node, target: focusedItem, data: item.data };
      }
      return { type: 'card', node, target: { nodeId: node.id }, data: node.data };
    }
    if (selectedEdges.length === 1) return { type: 'edge', edge: selectedEdges[0] };
    return { type: 'none' };
  }, [focusedItem, selectedEdges, selectedNodes]);

  // Açık menü seçime bağlı: seçim değişince kendiliğinden kapanır.
  const selectionKey = selection.type === 'card' ? targetKey(selection.target) : selection.type === 'edge' ? selection.edge.id : `${selection.type}:${drawMode}`;
  const menu = menuState?.key === selectionKey ? menuState.name : null;
  const setMenu = useCallback((name: string | null) => setMenuState(name ? { key: selectionKey, name } : null), [selectionKey]);

  // Seçim değişince düzenleme ve odak temizlenir (React Flow olayı, efekt değil).
  const onSelectionChange = useCallback(({ nodes: picked }: { nodes: BoardNode[] }) => {
    const ids = new Set(picked.map((n) => n.id));
    setEditing((cur) => (cur && !ids.has(cur.split(':')[0]) ? null : cur));
    setFocusedItem((cur) => (cur && !ids.has(cur.nodeId) ? null : cur));
    setCellFocus((cur) => (cur && !ids.has(cur.key.split(':')[0]) ? null : cur));
  }, []);

  const deselect = useCallback(() => {
    setNodes((current) => current.map((n) => (n.selected ? { ...n, selected: false } : n)));
    setEdges((current) => current.map((e) => (e.selected ? { ...e, selected: false } : e)));
    setEditing(null);
    setFocusedItem(null);
  }, [setEdges, setNodes]);

  /* ---------- Kart işlemleri ---------- */

  const removeTarget = useCallback(
    (target: Target) => {
      if (target.itemId) {
        updateNodeData(target.nodeId, (node) => ({ items: (node.data as ColumnData).items.filter((i) => i.id !== target.itemId) }));
        setFocusedItem(null);
      } else {
        void deleteElements({ nodes: [{ id: target.nodeId }] });
      }
      setMenu(null);
    },
    [deleteElements, updateNodeData],
  );

  const popOutOfColumn = useCallback(
    (columnNodeId: string, itemId: string) =>
      setNodes((current) => {
        const column = current.find((n) => n.id === columnNodeId);
        if (!column || column.data.kind !== 'column') return current;
        const item = column.data.items.find((i) => i.id === itemId);
        if (!item) return current;
        const width = column.width ?? column.measured?.width ?? 280;
        const popped: BoardNode = {
          id: item.id,
          type: 'card',
          position: { x: column.position.x + width + 32, y: column.position.y },
          width: defaultSize[item.data.kind].width,
          data: item.data,
          selected: true,
        };
        return [
          ...current.map((n) =>
            n.id === columnNodeId && n.data.kind === 'column'
              ? { ...n, selected: false, data: { ...n.data, items: n.data.items.filter((i) => i.id !== itemId) } }
              : { ...n, selected: false },
          ),
          popped,
        ];
      }),
    [setNodes],
  );

  const duplicate = useCallback(
    (target: Target) => {
      const data = getData(target);
      if (!data) return;
      const copy = { ...structuredClone(data), createdBy: me.name, createdAt: new Date().toISOString() } as CardData;
      if (copy.kind === 'board') {
        setNotice('A board card cannot be copied; create a new board instead.');
        return;
      }
      if (target.itemId) {
        updateNodeData(target.nodeId, (node) => {
          const items = [...(node.data as ColumnData).items];
          const index = items.findIndex((i) => i.id === target.itemId);
          items.splice(index + 1, 0, { id: newId(), data: copy as StackableData });
          return { items };
        });
        return;
      }
      const node = nodesRef.current.find((n) => n.id === target.nodeId);
      if (!node) return;
      const clone: BoardNode = { id: newId(), type: 'card', position: { x: node.position.x + 30, y: node.position.y + 30 }, width: node.width, height: node.height, data: copy, selected: true };
      setNodes((current) => [...current.map((n) => ({ ...n, selected: false })), clone]);
    },
    [getData, me.name, setNodes, updateNodeData],
  );

  const ops = useMemo<SidebarOps>(
    () => ({
      addTool: (kind) => void addCard(kind),
      pickImages: () => imageInputRef.current?.click(),
      pickFiles: () => fileInputRef.current?.click(),
      replaceFile: (target) => {
        replaceTarget.current = target;
        replaceInputRef.current?.click();
      },
      remove: removeTarget,
      duplicate,
      popOut: (target) => target.itemId && popOutOfColumn(target.nodeId, target.itemId),
      front: (nodeId) => {
        const max = Math.max(0, ...nodesRef.current.map((n) => n.data.z ?? 0));
        updateNodeData(nodeId, { z: max + 1 });
      },
      back: (nodeId) => {
        const min = Math.min(0, ...nodesRef.current.map((n) => n.data.z ?? 0));
        updateNodeData(nodeId, { z: min - 1 });
      },
      toggleLock: (nodeId) => updateNodeData(nodeId, (node) => ({ locked: !node.data.locked })),
      convertToDocument: (target) =>
        patch(target, (d) => {
          if (d.kind !== 'note') return {};
          const firstLine = d.text.split('\n')[0]?.trim() || 'Untitled document';
          return { kind: 'document', title: firstLine.slice(0, 80), doc: d.doc ?? textToDoc(d.text), text: d.text } as Partial<CardData>;
        }),
      convertToBoard: (nodeId) => {
        const node = nodesRef.current.find((n) => n.id === nodeId);
        if (!node || node.data.kind !== 'column') return;
        const column = node.data;
        void (async () => {
          try {
            const child = await createChildBoard(boardId, column.title || 'New board');
            const cards: BoardNode[] = column.items.map((item, i) => ({
              id: item.id,
              type: 'card',
              position: { x: (i % 4) * 300, y: Math.floor(i / 4) * 260 },
              width: defaultSize[item.data.kind].width,
              data: item.data,
            }));
            await seedBoardCards(child.id, cards);
            setNodes((current) =>
              current.map((n) =>
                n.id === nodeId
                  ? { ...n, width: defaultSize.board.width, height: undefined, data: { kind: 'board', color: column.color, title: child.title, boardId: child.id } }
                  : n,
              ),
            );
          } catch (error) {
            console.error('Convert to board failed:', error);
            setNotice('Could not turn the column into a board.');
          }
        })();
      },
      patchEdge: (id, p) =>
        setEdges((current) =>
          current.map((e) => (e.id === id ? { ...e, ...(p.label !== undefined ? { label: p.label || undefined } : {}), ...(p.style ? { data: { ...e.data, style: p.style } } : {}) } : e)),
        ),
      removeEdge: (id) => setEdges((current) => current.filter((e) => e.id !== id)),
      deselect,
      removeSelected: () => void deleteElements({ nodes: selectedNodes.map((n) => ({ id: n.id })), edges: selectedEdges.map((e) => ({ id: e.id })) }),
    }),
    [addCard, boardId, deleteElements, deselect, duplicate, patch, popOutOfColumn, removeTarget, selectedEdges, selectedNodes, setEdges, setNodes, updateNodeData],
  );

  /* ---------- Çizim modu ---------- */

  const resetDraw = useCallback((next: Stroke[]) => {
    drawRef.current = next;
    drawPast.current = [];
    drawFuture.current = [];
    setDrawStrokes(next);
  }, []);

  /** Çizim modunda çizgileri değiştirir; değişen her hâl geri alınabilir bir adımdır. */
  const editDraw = useCallback((fn: (s: Stroke[]) => Stroke[]) => {
    const prev = drawRef.current;
    const next = fn(prev);
    if (next.length === prev.length && next.every((st, i) => st === prev[i])) return;
    drawPast.current.push(prev);
    drawFuture.current = [];
    drawRef.current = next;
    setDrawStrokes(next);
  }, []);

  const drawHistory = useMemo(
    () => ({
      undo: () => {
        const prev = drawPast.current.pop();
        if (!prev) return;
        drawFuture.current.push(drawRef.current);
        drawRef.current = prev;
        setDrawStrokes(prev);
      },
      redo: () => {
        const next = drawFuture.current.pop();
        if (!next) return;
        drawPast.current.push(drawRef.current);
        drawRef.current = next;
        setDrawStrokes(next);
      },
    }),
    [],
  );

  useEffect(() => {
    if (!drawMode) return;
    setPenHistory(drawHistory);
    return () => clearPenHistory(drawHistory);
  }, [drawHistory, drawMode]);

  const setDrawMode = useCallback(
    (on: boolean) => {
      if (on) {
        deselect();
        resetDraw([]);
        setDrawModeState(true);
        return;
      }
      setDrawModeState(false);
      const strokes = drawRef.current;
      resetDraw([]);
      if (strokes.length) {
        const pad = 12;
        const edge = (axis: number, pick: (a: number, b: number) => number, start: number) =>
          strokes.reduce((acc, s) => s.points.reduce((m, v, i) => (i % 2 === axis ? pick(m, v) : m), acc), start);
        const minX = edge(0, Math.min, Infinity) - pad;
        const minY = edge(1, Math.min, Infinity) - pad;
        const width = Math.max(40, edge(0, Math.max, -Infinity) + pad - minX);
        const height = Math.max(40, edge(1, Math.max, -Infinity) + pad - minY);
        const local = strokes.map((s) => ({ ...s, points: s.points.map((v, i) => Math.round((v - (i % 2 === 0 ? minX : minY)) * 10) / 10) }));
        placeNode('drawing', { kind: 'drawing', color: 'transparent', strokes: local }, { x: minX + width / 2, y: minY + height / 2 }, newId(), { width, height });
      }
    },
    [deselect, placeNode, resetDraw],
  );

  /* ---------- Sürükle-bırak ---------- */

  const findColumnUnder = (node: Node) => {
    if (!isStackable((node as BoardNode).data)) return null;
    return getIntersectingNodes(node).find((n) => n.id !== node.id && n.data.kind === 'column') ?? null;
  };

  const overTrash = (event: MouseEvent | TouchEvent) => {
    const point = 'touches' in event ? (event.changedTouches[0] ?? event.touches[0]) : event;
    if (!point) return false;
    const box = trashRef.current?.getBoundingClientRect();
    return Boolean(box && point.clientX >= box.left - 8 && point.clientX <= box.right + 8 && point.clientY >= box.top - 8 && point.clientY <= box.bottom + 8);
  };

  const onNodeDrag = (event: MouseEvent | TouchEvent, node: BoardNode) => {
    setDropTargetId(findColumnUnder(node)?.id ?? null);
    setTrashHot(overTrash(event));
  };

  const onNodeDragStop = (event: MouseEvent | TouchEvent, node: BoardNode) => {
    setTrashHot(false);
    if (overTrash(event)) {
      void deleteElements({ nodes: [{ id: node.id }] });
      return;
    }
    const column = findColumnUnder(node);
    setDropTargetId(null);
    if (!column || !isStackable(node.data)) return;
    const data = node.data;
    setNodes((current) =>
      current
        .filter((n) => n.id !== node.id)
        .map((n) => (n.id === column.id && n.data.kind === 'column' ? { ...n, data: { ...n.data, items: [...n.data.items, { id: node.id, data }] } } : n)),
    );
    setEdges((current) => current.filter((e) => e.source !== node.id && e.target !== node.id));
  };

  const onConnect = (connection: Connection) => setEdges((current) => addEdge({ ...connection, id: newId(), type: 'styled', data: { style: { endArrow: true } } }, current));

  // Kenardaki noktadan çekilen çizgi boşluğa bırakılınca orada yeni bir not açılır ve ona bağlanır.
  const onConnectEnd = (event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
    if (guest || state.isValid || !state.fromNode) return;
    const target = event.target as HTMLElement | null;
    // Çizgi başka bir kartın GÖVDESİNE bırakıldı (nokta üstüne değil): karta, kaynağa bakan kenarından bağlanır.
    const overNode = target?.closest<HTMLElement>('.react-flow__node');
    const overId = overNode?.dataset.id;
    if (overNode && overId && overId !== state.fromNode.id) {
      const from = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(state.fromNode.id)}"]`);
      if (!from || !nodesRef.current.some((n) => n.id === overId && n.data.kind !== 'drawing')) return;
      const a = from.getBoundingClientRect();
      const b = overNode.getBoundingClientRect();
      const dx = b.left + b.width / 2 - (a.left + a.width / 2);
      const dy = b.top + b.height / 2 - (a.top + a.height / 2);
      const facing = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? Position.Left : Position.Right) : dy > 0 ? Position.Top : Position.Bottom;
      onConnect({ source: state.fromNode.id, sourceHandle: (state.fromHandle?.id as string | null) ?? null, target: overId, targetHandle: facing });
      return;
    }
    if (!target?.classList.contains('react-flow__pane')) return;
    const point = 'changedTouches' in event ? event.changedTouches[0] : event;
    if (!point) return;
    const side = (state.fromHandle?.id ?? state.fromHandle?.position ?? Position.Right) as Position;
    const id = placeNode('note', defaultData('note'), screenToFlowPosition({ x: point.clientX, y: point.clientY }));
    setEdges((current) =>
      addEdge({ source: state.fromNode!.id, sourceHandle: side, target: id, targetHandle: OPPOSITE[side], id: newId(), type: 'styled', data: { style: { endArrow: true } } }, current),
    );
  };

  const onNodesDelete = (deleted: BoardNode[]) => {
    for (const node of deleted) if (node.data.kind === 'board') pendingBoardDeletes.current.add(node.data.boardId);
  };

  const onDrop = (event: DragEvent) => {
    const at = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const files = [...event.dataTransfer.files];
    if (files.length) {
      event.preventDefault();
      addFiles(files, at);
      return;
    }
    const kind = event.dataTransfer.getData(DRAG_MIME) as CardKind;
    if (!ALL_KINDS.includes(kind)) return;
    event.preventDefault();
    void addCard(kind, at);
  };

  /* ---------- Klavye ve yapıştırma ---------- */

  const { undo, redo } = history;
  const keyState = useRef({ focusedItem, selectedNodes, selectedEdges, editing, removeTarget, duplicate, deselect });
  useLayoutEffect(() => {
    keyState.current = { focusedItem, selectedNodes, selectedEdges, editing, removeTarget, duplicate, deselect };
  }, [deselect, duplicate, editing, focusedItem, removeTarget, selectedEdges, selectedNodes]);

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (isTyping(event.target)) return;
      const files = [...(event.clipboardData?.files ?? [])];
      if (files.length) {
        event.preventDefault();
        addFiles(files, viewportCenter());
        return;
      }
      const text = event.clipboardData?.getData('text/plain').trim();
      if (!text) return;
      event.preventDefault();
      const at = viewportCenter();
      if (/^https?:\/\/\S+$/.test(text)) {
        if (IMAGE_URL.test(text)) placeNode('image', { kind: 'image', color: '', url: text, caption: '' }, at);
        else if (embedUrl(text)) placeNode('video', { kind: 'video', color: '', url: text, name: '' }, at);
        else placeNode('link', { kind: 'link', color: '', url: text, title: '', showPreview: true, showInfo: true }, at);
      } else if (/^#[0-9a-f]{6}$/i.test(text)) {
        placeNode('swatch', { kind: 'swatch', color: '', hex: text.toUpperCase(), name: text.toUpperCase(), display: 'hex' }, at);
      } else {
        placeNode('note', { kind: 'note', color: '', text, doc: textToDoc(text) }, at);
        setEditing(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      const s = keyState.current;
      if (event.key === 'Escape') {
        if (s.editing) {
          setEditing(null);
          (document.activeElement as HTMLElement | null)?.blur();
        } else s.deselect();
        return;
      }
      if (isTyping(event.target)) return;
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        if (s.focusedItem) s.removeTarget(s.focusedItem);
        else void deleteElements({ nodes: s.selectedNodes.map((n) => ({ id: n.id })), edges: s.selectedEdges.map((e) => ({ id: e.id })) });
        return;
      }
      if (event.key === 'Enter' && s.selectedNodes.length === 1 && !s.editing) {
        const n = s.selectedNodes[0];
        if (['note', 'heading'].includes(n.data.kind)) {
          event.preventDefault();
          setEditing(s.focusedItem ? targetKey(s.focusedItem) : n.id);
        }
        return;
      }
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      // Çizim modu ya da açık eskiz kartı varsa Ctrl+Z çizgiyi geri alır.
      const pen = getPenHistory();
      if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        if (pen) pen.undo();
        else undo();
      } else if ((key === 'z' && event.shiftKey) || key === 'y') {
        event.preventDefault();
        if (pen) pen.redo();
        else redo();
      } else if (key === 'd' && s.selectedNodes.length === 1) {
        event.preventDefault();
        s.duplicate(s.focusedItem ?? { nodeId: s.selectedNodes[0].id });
      }
    };
    window.addEventListener('paste', onPaste);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('keydown', onKey);
    };
  }, [addFiles, deleteElements, placeNode, redo, undo, viewportCenter]);

  /* ---------- Bağlam ---------- */

  const inkApi = useMemo(() => ({ inks, sendInk }), [inks, sendInk]);

  const actions = useMemo<BoardActions>(
    () => ({
      getYDoc,
      canSeedY,
      yEpoch,
      me,
      members,
      dropTargetId,
      boardCounts,
      boardOwners,
      // Pano sahipliği ve kapı (kapı çalma) M7 parça 2-3'te; şimdilik kimse atayamaz.
      canManageBoard: () => false,
      setBoardOwner: () => undefined,
      uploadInto,
      patch,
      getData,
      openBoard: (childId) => navigate(`/pano/${childId}`),
      removeCard: (nodeId) => void deleteElements({ nodes: [{ id: nodeId }] }),
      popOutOfColumn,
      editing,
      setEditing,
      activeEditor,
      setActiveEditor,
      focusedItem,
      setFocusedItem,
      todoFocus,
      setTodoFocus,
      cellFocus,
      setCellFocus,
      boardLabels,
      childBoards,
      openDocument: setDocTarget,
      openPanel: setMenu,
    }),
    [getYDoc, canSeedY, yEpoch, activeEditor, boardCounts, boardLabels, boardOwners, cellFocus, childBoards, deleteElements, dropTargetId, editing, focusedItem, getData, me, members, navigate, patch, popOutOfColumn, todoFocus, uploadInto],
  );

  // Görünüm: katman sırası ve kilit karttaki veriden gelir.
  const viewNodes = useMemo(
    () =>
      nodes.map((n) => {
        const z = n.data.z ?? 0;
        const draggable = !n.data.locked && editing !== n.id;
        return n.zIndex === z && n.draggable === draggable ? n : { ...n, zIndex: z, draggable };
      }),
    [editing, nodes],
  );
  const viewEdges = useMemo(() => edges.map((e) => (e.type === 'styled' ? e : { ...e, type: 'styled' })), [edges]);

  const others = peers.filter((p) => p.key !== me.key);
  const docNode = docTarget ? nodes.find((n) => n.id === docTarget.nodeId) : undefined;
  const docData = !docNode || !docTarget ? null : !docTarget.itemId ? docNode.data : docNode.data.kind === 'column' ? (docNode.data.items.find((i) => i.id === docTarget.itemId)?.data ?? null) : null;

  return (
    <BoardActionsContext.Provider value={actions}>
    <InkContext.Provider value={inkApi}>
      <TopBar
        path={path}
        onRename={(title) => {
          setPath((current) => current.map((step) => (step.id === boardId ? { ...step, title } : step)));
          void renameBoard(boardId, title).catch((error: unknown) => {
            console.error('Board rename failed:', error);
            setNotice('Could not save the board name.');
          });
        }}
        status={
          <>
            <span className={saveState === 'error' || !connected ? styles.saveProblem : undefined} aria-live="polite">
              {connected ? saveLabels[saveState] : 'Connecting…'}
            </span>
            {guest ? (
              <Link className={styles.linkButton} to={`/giris?sonra=${encodeURIComponent(location.pathname + location.search)}`}>
                Log in
              </Link>
            ) : (
              <button type="button" className={styles.linkButton} title="Log out" onClick={signOut}>
                {me.name} · log out
              </button>
            )}
            {isOwner ? (
              <a className={styles.linkButton} href="/inbox" title="Inbox">
                inbox
              </a>
            ) : null}
          </>
        }
        actions={
          <>
            {content.meta.ownerId ? (
              <span className={styles.ownerBadge} title="Owner of this board">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                  <path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
                </svg>
                {content.meta.ownerId === me.key ? 'Your board' : `${members.find((m) => m.key === content.meta.ownerId)?.name ?? 'A member'}'s board`}
              </span>
            ) : null}
            {others.length > 0 ? (
              <div className={styles.peers} title={`${others.map((p) => p.name).join(', ')} is on this board`}>
                <AvatarStack people={others.map((p) => ({ name: p.name, src: p.avatarUrl }))} max={4} moreLabel={(n) => `+${n}`} />
              </div>
            ) : null}
            {visitor && role === 'viewer' && branch === 'main' && path[0]?.id === boardId ? <SuggestBar boardId={boardId} projectId={projectId} branch={branch} mode="top" /> : null}
            {guest ? null : <NotificationBell />}
            {openSuggestions.length > 0 ? (
              <button type="button" className={styles.textButton} data-testid="open-suggestions" onClick={() => navigate(`/pano/${boardId}?dal=${encodeURIComponent(openSuggestions[0]!)}`)}>
                {openSuggestions.length} open suggestion{openSuggestions.length > 1 ? 's' : ''}
              </button>
            ) : null}
            {branch !== 'main' && !suggesting && path[0]?.id === boardId ? <BranchDecision boardId={boardId} projectId={projectId} branch={branch} /> : null}
            <button type="button" className={styles.textButton} onClick={() => setHistoryOpen((o) => !o)} aria-pressed={historyOpen} title="Version history and branches">
              History
            </button>
            {guest ? null : (
              <>
                <button type="button" className={styles.textButton} onClick={() => setShareOpen((o) => !o)} aria-pressed={shareOpen} title="Members, invite links and join requests">
                  Share
                  {pendingCount > 0 ? <span className={styles.pendingDot} role="img" aria-label={`${pendingCount} pending requests`} /> : null}
                </button>
                <button type="button" className={styles.textButton} onClick={undo} disabled={!history.canUndo} title="Undo (Ctrl+Z)">
                  Undo
                </button>
                <button type="button" className={styles.textButton} onClick={redo} disabled={!history.canRedo} title="Redo (Ctrl+Shift+Z)">
                  Redo
                </button>
              </>
            )}
          </>
        }
      />

      {suggesting && path[0]?.id === boardId ? <SuggestBar boardId={boardId} projectId={projectId} branch={branch} mode="send" /> : null}
      {branch !== 'main' && !suggesting ? (
        <div className={styles.branchBanner} role="status">
          <span>
            {isSuggestBranch(branch) ? (
              'Reviewing a suggestion. Changes here do not affect Main.'
            ) : (
              <>
                You are on branch <strong>{branch}</strong>. Changes here do not affect Main.
              </>
            )}
          </span>
          <span style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            <button type="button" className={styles.textButton} onClick={() => navigate(`/pano/${boardId}`)}>
              Back to Main
            </button>
          </span>
        </div>
      ) : null}
      {path[0]?.id === boardId ? <ProposalHighlight projectId={boardId} /> : null}
      <div className={styles.body}>
        {guest ? null : (
        <Sidebar
          selection={selection}
          menu={menu}
          setMenu={setMenu}
          drawMode={drawMode}
          setDrawMode={setDrawMode}
          ops={ops}
          trashRef={trashRef}
          trashHot={trashHot}
        />
        )}
        <input
          ref={imageInputRef}
          type="file"
          hidden
          multiple
          accept="image/png,image/jpeg,image/webp,image/gif"
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            if (files.length) addFiles(files, viewportCenter());
            e.target.value = '';
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          hidden
          multiple
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            if (files.length) addFiles(files, viewportCenter());
            e.target.value = '';
          }}
        />
        <input
          ref={replaceInputRef}
          type="file"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file && replaceTarget.current) uploadInto(replaceTarget.current, file);
            e.target.value = '';
          }}
        />

        <div
          ref={wrapperRef}
          className={styles.canvas}
          style={arrowStyle}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes(DRAG_MIME) || e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
            }
          }}
          onDrop={onDrop}
          onContextMenuCapture={(e) => {
            // Tarayıcının kendi menüsü panoda çıkmasın; yalnız yazı alanlarında (yapıştır vb.) kalsın.
            if ((e.target as HTMLElement).closest('[contenteditable="true"], input, textarea')) return;
            e.preventDefault();
          }}
          onPointerDownCapture={(e) => {
            pressedRef.current = true;
            if (hasOthers()) emitCursor(e, true);
            // Basılıyken harita/video iframe'leri fareyi yutmasın: bırakma (pointerup) iframe'e
            // düşerse React Flow sürüklemenin bittiğini duymaz ve kart elde kalır.
            const el = wrapperRef.current;
            if (!el) return;
            el.classList.add(styles.pointerActive);
            const release = () => {
              pressedRef.current = false;
              el.classList.remove(styles.pointerActive);
              window.removeEventListener('pointerup', release, true);
              window.removeEventListener('pointercancel', release, true);
              window.removeEventListener('blur', release);
            };
            window.addEventListener('pointerup', release, true);
            window.addEventListener('pointercancel', release, true);
            window.addEventListener('blur', release);
          }}
          onPointerMove={(e) => {
            if (e.pointerType === 'touch') return;
            if (hasOthers()) emitCursor(e, pressedRef.current);
          }}
          onPointerUp={(e) => {
            if (e.pointerType === 'touch') return;
            if (hasOthers()) emitCursor(e, false);
          }}
          onPointerLeave={() => sendCursor(null, null)}
          onDoubleClick={(e) => {
            if (!guest && (e.target as HTMLElement).classList.contains('react-flow__pane')) {
              void addCard('note', screenToFlowPosition({ x: e.clientX, y: e.clientY }));
            }
          }}
        >
          <ReactFlow<BoardNode, BoardEdge>
            nodes={viewNodes}
            edges={viewEdges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            className="light"
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onConnectEnd={onConnectEnd}
            connectionRadius={36}
            onNodeDrag={onNodeDrag}
            onNodeDragStop={onNodeDragStop}
            onNodesDelete={onNodesDelete}
            onSelectionChange={onSelectionChange}
            onNodeContextMenu={(e, node) => {
              // Yazı düzenlenirken tarayıcının kendi menüsü kalsın (kopyala, yapıştır, yazım denetimi).
              const t = e.target as HTMLElement;
              if (t.closest('[contenteditable="true"], input, textarea')) return;
              e.preventDefault();
              setCanvasMenu(null);
              setInfo({ cardId: node.id, x: e.clientX, y: e.clientY });
            }}
            onEdgeContextMenu={(e, edge) => {
              e.preventDefault();
              setInfo(null);
              setCanvasMenu({ kind: 'edge', id: edge.id, x: e.clientX, y: e.clientY });
            }}
            onPaneContextMenu={(e) => {
              e.preventDefault();
              setInfo(null);
              const ev = e as unknown as MouseEvent;
              setCanvasMenu({ kind: 'pane', x: ev.clientX, y: ev.clientY, flow: screenToFlowPosition({ x: ev.clientX, y: ev.clientY }) });
            }}
            onPaneClick={() => {
              setEditing(null);
              setFocusedItem(null);
              setCellFocus(null);
            }}
            connectionMode={ConnectionMode.Loose}
            deleteKeyCode={null}
            nodesDraggable={!guest}
            nodesConnectable={!guest && role !== 'viewer' && role !== 'commenter'}
            zoomOnDoubleClick={false}
            elevateNodesOnSelect={false}
            minZoom={0.2}
            maxZoom={2}
            fitView={content.nodes.length > 0}
            fitViewOptions={{ maxZoom: 1, padding: 0.2 }}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} className={styles.dots} />
            <Controls showInteractive={false} position="bottom-right" className={styles.controls} />
            <Cursors cursors={cursors} />
            <BoardInk inks={inks} />
          </ReactFlow>
          {drawMode ? <DrawLayer strokes={drawStrokes} setStrokes={editDraw} onInk={(st) => sendInk('board', st)} /> : null}
          {info ? <CardInfo
              at={info}
              boardId={boardId}
              branch={branch}
              onClose={closeInfo}
              onEdit={guest || role === 'viewer' || role === 'commenter' ? undefined : () => editCard(info.cardId)}
              onDelete={guest || role === 'viewer' || role === 'commenter' ? undefined : () => void deleteElements({ nodes: [{ id: info.cardId }] })}
            /> : null}
          {canvasMenu ? (
            <CanvasMenu
              at={canvasMenu}
              readOnly={guest || role === 'viewer' || role === 'commenter'}
              edgeStyle={canvasMenu.kind === 'edge' ? (edges.find((x) => x.id === canvasMenu.id)?.data?.style ?? {}) : {}}
              onClose={closeCanvasMenu}
              onRemove={() => canvasMenu.kind === 'edge' && ops.removeEdge(canvasMenu.id)}
              onStyle={(style) => canvasMenu.kind === 'edge' && ops.patchEdge(canvasMenu.id, { style })}
              onAddNote={() => canvasMenu.kind === 'pane' && void addCard('note', canvasMenu.flow)}
            />
          ) : null}
          {nodes.length === 0 && !drawMode ? (
            <p className={styles.emptyHint}>Drag a card from the left, double-click an empty spot, paste something or drop a file.</p>
          ) : null}
          {notice ? (
            <p className={styles.notice} role="status">
              {notice}
            </p>
          ) : null}
        </div>
      </div>
      {docTarget && docData?.kind === 'document' ? (
        <DocumentModal data={docData} onChange={(p) => patch(docTarget, p)} onClose={() => setDocTarget(null)} />
      ) : null}
      {guest ? (
        <p className={styles.historyNote} role="status" style={{ position: 'fixed', left: 12, bottom: 12, zIndex: 20 }}>
          You are viewing this project read-only.{' '}
          <Link to={`/p/${path[0]?.id ?? boardId}`}>Project page</Link>
        </p>
      ) : visitor && role === 'viewer' && branch === 'main' && path[0]?.id === boardId ? (
        <SuggestBar boardId={boardId} projectId={projectId} branch={branch} mode="start" />
      ) : role === 'viewer' || role === 'commenter' ? (
        <p className={styles.historyNote} role="status" style={{ position: 'fixed', left: 12, bottom: 12, zIndex: 20 }}>
          You can only read this board ({role === 'viewer' ? 'viewer' : 'commenter'}).
        </p>
      ) : null}
      {revoked ? (
        <div role="alertdialog" aria-label="Access ended" className={styles.historyPanel}>
          <p>You were removed from this project.</p>
          <button type="button" className={styles.historyPrimary} onClick={() => navigate('/')}>
            Back to home
          </button>
        </div>
      ) : null}
      {shareOpen ? <SharePanel projectId={projectId} role={role} onClose={() => setShareOpen(false)} /> : null}
      {historyOpen ? (
        <HistoryPanel
          boardId={boardId}
          projectId={projectId}
          isRoot={path[0]?.id === boardId}
          branch={branch}
          vcEvent={vcEvent}
          onClose={() => setHistoryOpen(false)}
          onSwitch={(name) => navigate(name === 'main' ? `/pano/${boardId}` : `/pano/${boardId}?dal=${encodeURIComponent(name)}`)}
        />
      ) : null}
    </InkContext.Provider>
    </BoardActionsContext.Provider>
  );
};

type LoadState =
  | { status: 'loading' }
  | { status: 'missing' }
  | { status: 'error' }
  | { status: 'ready'; content: BoardContent; path: BoardMeta[] };

const Message = ({ path = [], children }: { path?: BoardMeta[]; children: ReactNode }) => (
  <div className={styles.shell}>
    <TopBar path={path} />
    <div className={styles.missing}>{children}</div>
  </div>
);

/** Pano ekranı: oturum kontrolü ve pano yükleme, sonra tuval. */
export const BoardWorkspace = ({ boardId, branch = 'main' }: { boardId?: string; branch?: string }) => {
  const { user, loading } = useAuth();
  const userId = user?.id;
  const requestKey = `${userId ?? ''}:${boardId ?? ''}:${branch}`;
  const [loaded, setLoaded] = useState<{ key: string; state: LoadState }>({ key: '', state: { status: 'loading' } });
  // Yeni pano ya da kullanıcı: sonuç gelene kadar "yükleniyor".
  const state: LoadState = loaded.key === requestKey ? loaded.state : { status: 'loading' };

  useEffect(() => {
    let active = true;
    (async () => {
      const id = boardId ?? (userId ? (await loadRootBoard())?.id : undefined);
      if (!id) return { status: 'missing' } as const;
      const [content, path] = await Promise.all([loadBoardContent(id, branch), loadBoardPath(id)]);
      if (!content) return { status: 'missing' } as const;
      return { status: 'ready', content, path } as const;
    })()
      .then((next) => active && setLoaded({ key: requestKey, state: next }))
      .catch((error: unknown) => {
        console.error('Board load failed:', error);
        if (active) setLoaded({ key: requestKey, state: { status: 'error' } });
      });
    return () => {
      active = false;
    };
  }, [boardId, branch, userId, requestKey]);

  const title = state.status === 'ready' ? state.content.meta.title : 'Board';
  useEffect(() => {
    document.title = `${title} · openpano`;
  }, [title]);

  const me = useMemo<BoardPeer>(() => (user ? { key: user.id, name: user.name, avatarUrl: user.avatarUrl } : { key: GUEST_KEY, name: 'Guest', avatarUrl: undefined }), [user]);

  if (loading) return <Message>Checking your session…</Message>;
  if (state.status === 'loading') return <Message>Loading board…</Message>;
  if (state.status === 'error') return <Message>The board could not be loaded. Refresh the page and try again.</Message>;
  if (state.status === 'missing') {
    return (
      <Message>
        <p>This board was not found or was deleted.</p>
        <Link to="/">Back to home</Link>
      </Message>
    );
  }

  return (
    <div className={styles.shell}>
      <ReactFlowProvider key={state.content.meta.id}>
        <Canvas content={state.content} initialPath={state.path} me={me} branch={branch} />
      </ReactFlowProvider>
    </div>
  );
};
