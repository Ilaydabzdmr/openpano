import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Editor } from '@tiptap/react';

import { newId } from '../api';
import { targetKey, useBoardActions, type Target } from '../context';
import { HIGHLIGHTS, LABEL_COLORS, TEXT_COLORS, resolveColor } from '../palette';
import { PEN_COLORS, PEN_SIZES, getPenHistory, pickColor, pickSize, setPen, usePen } from '../pen';
import type { BoardEdge, BoardLinkData, BoardNode, CardData, CardKind, CellType, EdgeStyle, LineData, MapData, TableData, TodoData } from '../types';
import { BoardIconPicker } from './BoardIconPicker';
import { CommentThread, Icon, MapSearch, timeAgo } from './CardBody';
import { ColorPicker, DuePicker, EmojiPicker, PeoplePicker } from './Pickers';
import { FullColorPicker } from './FullColor';
import styles from './Board.module.css';

export const DRAG_MIME = 'application/x-pano-board-kind';

/* ---------- İkonlar ---------- */

const P = {
  note: 'M5 7h14M5 11h14M5 15h9',
  link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
  todo: 'M4 7l1.5 1.5L8 6M11 7.5h9M4 14l1.5 1.5L8 13M11 14.5h9',
  line: 'M5 19L19 5M13 5h6v6',
  column: 'M6 4h12v16H6zM6 8h12',
  comment: 'M4 5h16v11H9l-4 3v-3H4zM8 9h8M8 12h6',
  table: 'M4 5h16v14H4zM4 10h16M4 14.5h16M10 5v14M15 5v14',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  image: 'M4 5h16v14H4zM4 15l4-4 4 4 3-3 5 5M15.5 9h.01',
  upload: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5',
  draw: 'M4 20l4-1 11-11-3-3L5 16zM14 6l3 3',
  trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13',
  back: 'M19 12H5M11 6l-6 6 6 6',
  color: 'M4 4h16v16H4z',
  label: 'M3 12l9-9h8v8l-9 9zM15.5 8.5h.01',
  reaction: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 14a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01',
  addComment: 'M4 5h16v11H9l-4 3v-3H4zM12 8v5M9.5 10.5h5',
  rename: 'M4 5h16v14H4zM8 9h4M10 9v6M15 8v8',
  caption: 'M4 5h16v14H4zM7 15h10',
  preview: 'M4 5h16v14H4zM4 15l4-4 4 4 3-3 5 5',
  info: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
  title: 'M5 5h14M5 5v3M19 5v3M5 12h14M5 16h10',
  due: 'M5 6h14v14H5zM5 10h14M9 4v4M15 4v4',
  assign: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM5 20a7 7 0 0 1 14 0',
  insert: 'M4 6h16M4 10h9M4 14h9M4 18h16M17 10v5M14.5 12.5h5',
  indent: 'M4 6h16M10 10h10M10 14h10M4 18h16M4 9l3 3-3 3',
  outdent: 'M4 6h16M10 10h10M10 14h10M4 18h16M7 9l-3 3 3 3',
  textStyle: 'M5 6h14M12 6v13',
  bold: 'M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z',
  italic: 'M10 5h8M6 19h8M14 5l-4 14',
  strike: 'M5 12h14M16 7a4 3 0 0 0-8 0c0 4 8 2 8 6a4 3 0 0 1-8 0',
  underline: 'M7 4v7a5 5 0 0 0 10 0V4M5 20h14',
  bullet: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  ordered: 'M10 6h10M10 12h10M10 18h10M4 5l1.5-1v5M4 14h3l-3 3.5h3',
  alignLeft: 'M4 6h16M4 10h10M4 14h16M4 18h10',
  alignCenter: 'M4 6h16M7 10h10M4 14h16M7 18h10',
  alignRight: 'M4 6h16M10 10h10M4 14h16M10 18h10',
  code: 'M9 8l-4 4 4 4M15 8l4 4-4 4',
  start: 'M20 12H5M10 7l-5 5 5 5',
  end: 'M4 12h15M14 7l5 5-5 5',
  dashed: 'M4 20l2-2M9 15l2-2M14 10l2-2M19 5l1-1',
  weight: 'M4 6h16M4 11h16M4 17h16',
  cellType: 'M4 5h16v14H4zM9 9h6M12 9v7',
  formula: 'M14 5h-2a2 2 0 0 0-2 2v10a2 2 0 0 1-2 2H6M7 11h6M15 12l5 5M20 12l-5 5',
  addCol: 'M4 5h10v14H4zM9 5v14M18 9v6M15 12h6',
  addRow: 'M4 4h16v10H4zM4 9h16M12 17v4M9 19h6',
  display: 'M4 7h16M4 12h10M4 17h7',
  replace: 'M4 12a8 8 0 0 1 14-5l2 2M20 12a8 8 0 0 1-14 5l-2-2M20 4v5h-5M4 20v-5h5',
  download: 'M12 4v12M7 11l5 5 5-5M5 20h14',
  open: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  boardIcon: 'M4 4h16v16H4zM12 7.5l1.3 2.7 3 .4-2.2 2.1.5 3L12 14.3l-2.6 1.4.5-3-2.2-2.1 3-.4z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  zoomIn: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4M8 11h6M11 8v6',
  zoomOut: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4M8 11h6',
  eraser: 'M8 20l-4-4 10-10 6 6-10 8zM8 20h12',
  fill: 'M10 3l9 9-7.5 7.5a2 2 0 0 1-2.8 0L3.5 14.300a2 2 0 0 1 0-2.800L11 4M4 13h14M20.500 16s-1.500 2-1.500 3a1.500 1.500 0 0 0 3 0c0-1-1.500-3-1.500-3z',
  blend: 'M9 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM15 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12z',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
  check: 'M5 12l5 5 9-10',
  doc: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M8.5 13h7M8.5 16.5h5',
};

const BoardTileIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
    <rect x="5" y="5" width="6" height="6" rx="1.5" />
    <rect x="13" y="5" width="6" height="6" rx="1.5" opacity=".7" />
    <rect x="5" y="13" width="6" height="6" rx="1.5" opacity=".7" />
    <rect x="13" y="13" width="6" height="6" rx="1.5" />
  </svg>
);

/* ---------- Araç listesi (Milanote ile aynı sıra) ---------- */

type Tool = { kind: CardKind | 'more' | 'addImage' | 'upload' | 'draw'; label: string; icon: ReactNode; className?: string };

const TOOLS: Tool[] = [
  { kind: 'note', label: 'Note', icon: <Icon d={P.note} /> },
  { kind: 'link', label: 'Link', icon: <Icon d={P.link} /> },
  { kind: 'todo', label: 'To-do', icon: <Icon d={P.todo} /> },
  { kind: 'line', label: 'Line', icon: <Icon d={P.line} />, className: styles.toolBare },
  { kind: 'board', label: 'Board', icon: <BoardTileIcon />, className: styles.toolBoard },
  { kind: 'column', label: 'Column', icon: <Icon d={P.column} /> },
  { kind: 'comment', label: 'Comment', icon: <Icon d={P.comment} />, className: styles.toolComment },
  { kind: 'table', label: 'Table', icon: <Icon d={P.table} /> },
  { kind: 'more', label: '', icon: <Icon d={P.more} size={20} />, className: styles.toolMore },
];

const LOWER_TOOLS: Tool[] = [
  { kind: 'addImage', label: 'Add image', icon: <Icon d={P.image} /> },
  { kind: 'upload', label: 'Upload', icon: <Icon d={P.upload} /> },
  { kind: 'draw', label: 'Draw', icon: <Icon d={P.draw} /> },
];

const MORE_TOOLS: { kind: CardKind; label: string; tile: ReactNode }[] = [
  { kind: 'sketch', label: 'Sketch', tile: <span className={`${styles.moreTile} ${styles.mtSketch}`}><Icon d="M6 16c2-6 4-8 5-6s-1 5 1 5 3-6 6-7" /></span> },
  { kind: 'swatch', label: 'Color', tile: <span className={`${styles.moreTile} ${styles.mtColor}`}><i /><i /></span> },
  { kind: 'document', label: 'Document', tile: <span className={`${styles.moreTile} ${styles.mtDoc}`}><Icon d={P.doc} /></span> },
  { kind: 'audio', label: 'Audio', tile: <span className={`${styles.moreTile} ${styles.mtAudio}`}><Icon d="M4 12h2M8 8v8M12 5v14M16 9v6M20 11v2" /></span> },
  { kind: 'map', label: 'Map', tile: <span className={`${styles.moreTile} ${styles.mtMap}`}><Icon d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11zM12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z" /></span> },
  { kind: 'video', label: 'Video', tile: <span className={`${styles.moreTile} ${styles.mtVideo}`}><Icon d="M9 7l8 5-8 5z" fill /></span> },
  { kind: 'heading', label: 'Heading', tile: <span className={`${styles.moreTile} ${styles.mtHeading}`}>T</span> },
];

/* ---------- Seçim ---------- */

export type Selection =
  | { type: 'none' }
  | { type: 'multi'; count: number }
  | { type: 'card'; node: BoardNode; target: Target; data: CardData }
  | { type: 'edge'; edge: BoardEdge };

export type SidebarOps = {
  addTool: (kind: CardKind) => void;
  pickImages: () => void;
  pickFiles: () => void;
  replaceFile: (target: Target) => void;
  remove: (target: Target) => void;
  duplicate: (target: Target) => void;
  popOut: (target: Target) => void;
  front: (nodeId: string) => void;
  back: (nodeId: string) => void;
  toggleLock: (nodeId: string) => void;
  convertToDocument: (target: Target) => void;
  convertToBoard: (nodeId: string) => void;
  patchEdge: (id: string, patch: { style?: EdgeStyle; label?: string }) => void;
  removeEdge: (id: string) => void;
  deselect: () => void;
  removeSelected: () => void;
};

type Props = {
  selection: Selection;
  menu: string | null;
  setMenu: (menu: string | null) => void;
  drawMode: boolean;
  setDrawMode: (on: boolean) => void;
  ops: SidebarOps;
  trashRef: React.RefObject<HTMLButtonElement | null>;
  trashHot: boolean;
};

/* ---------- Ortak parçalar ---------- */

type BtnProps = {
  icon: ReactNode;
  label: string;
  ariaLabel?: string;
  onClick?: () => void;
  active?: boolean;
  disabled?: boolean;
  menuName?: string;
  menu?: string | null;
  setMenu?: (m: string | null) => void;
  children?: ReactNode;
  wide?: boolean;
};

const SideButton = ({ icon, label, ariaLabel, onClick, active, disabled, menuName, menu, setMenu, children, wide }: BtnProps) => {
  const ref = useRef<HTMLDivElement>(null);
  const open = Boolean(menuName && menu === menuName);
  return (
    <div className={styles.sideSlot} ref={ref}>
      <button
        type="button"
        className={`${styles.sideButton} ${active || open ? styles.sideOn : ''}`}
        disabled={disabled}
        title={ariaLabel ?? label}
        aria-label={ariaLabel ?? label}
        aria-expanded={menuName ? open : undefined}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (menuName && setMenu) setMenu(open ? null : menuName);
          onClick?.();
        }}
      >
        <span className={styles.sideIcon}>{icon}</span>
        {label ? <span className={styles.sideLabel}>{label}</span> : null}
      </button>
      {open && children ? (
        <div className={`${styles.popover} ${wide ? styles.popoverWide : ''}`} onMouseDown={(e) => {
            // Odak nottan kaçmasın; yazı alanlarında ve sürüklenen araçlarda varsayılan davranış kalsın.
            const el = e.target as HTMLElement;
            if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.closest('[draggable="true"]')) return;
            e.preventDefault();
          }}>
          {children}
        </div>
      ) : null}
    </div>
  );
};

const MenuItem = ({ children, onClick, danger, hint }: { children: ReactNode; onClick: () => void; danger?: boolean; hint?: string }) => (
  <button type="button" className={`${styles.menuItem} ${danger ? styles.menuDanger : ''}`} onClick={onClick}>
    <span>{children}</span>
    {hint ? <kbd>{hint}</kbd> : null}
  </button>
);

/* ---------- Metin araçları (not düzenlenirken) ---------- */

const useEditorTick = (editor: Editor | null) => {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!editor) return;
    const bump = () => setTick((t) => t + 1);
    editor.on('transaction', bump);
    editor.on('selectionUpdate', bump);
    return () => {
      editor.off('transaction', bump);
      editor.off('selectionUpdate', bump);
    };
  }, [editor]);
};

export const TextStyleMenu = ({ editor, close }: { editor: Editor; close: () => void }) => {
  const run = (fn: () => void) => {
    fn();
    close();
  };
  const c = () => editor.chain().focus();
  const color = (editor.getAttributes('textStyle').color as string | undefined) ?? '';
  const highlight = (editor.getAttributes('highlight').color as string | undefined) ?? '';
  return (
    <div className={styles.textStyleMenu}>
      <MenuItem hint="Ctrl ⇧ 1" onClick={() => run(() => c().setHeading({ level: 1 }).run())}>
        <span className={styles.tsLarge}>Large heading</span>
      </MenuItem>
      <MenuItem hint="Ctrl ⇧ 2" onClick={() => run(() => c().setHeading({ level: 2 }).run())}>
        <span className={styles.tsNormal}>Normal heading</span>
      </MenuItem>
      <MenuItem hint="Ctrl ⇧ 0" onClick={() => run(() => c().setParagraph().unsetFontSize().run())}>
        Normal text {editor.isActive('paragraph') && !editor.getAttributes('textStyle').fontSize ? '✓' : ''}
      </MenuItem>
      <MenuItem hint="Ctrl ⇧ 9" onClick={() => run(() => c().setParagraph().selectParentNode().setFontSize('12px').run())}>
        <span className={styles.tsSmall}>Small text</span>
      </MenuItem>
      <MenuItem hint="Ctrl ⇧ 8" onClick={() => run(() => c().toggleCodeBlock().run())}>
        <code>Code block</code>
      </MenuItem>
      <MenuItem
        hint="Ctrl ⇧ 6"
        onClick={() =>
          run(() => {
            if (editor.isActive('callout')) c().lift('callout').run();
            else c().wrapIn('callout').run();
          })
        }
      >
        ⚠️ Callout
      </MenuItem>
      <MenuItem hint="Ctrl ⇧ 7" onClick={() => run(() => c().toggleBlockquote().run())}>
        <em className={styles.tsQuote}>“Quote block”</em>
      </MenuItem>
      <div className={styles.menuSection}>Color</div>
      <div className={styles.letterRow}>
        {TEXT_COLORS.map((col) => (
          <button
            key={col || 'default'}
            type="button"
            className={`${styles.letter} ${col === color ? styles.letterOn : ''}`}
            style={{ color: col || undefined }}
            onClick={() => (col ? c().setColor(col).run() : c().unsetColor().run())}
          >
            A
          </button>
        ))}
      </div>
      <div className={styles.menuSection}>Highlight</div>
      <div className={styles.letterRow}>
        <button type="button" className={`${styles.letter} ${!highlight ? styles.letterOn : ''}`} onClick={() => c().unsetHighlight().run()}>
          A
        </button>
        {HIGHLIGHTS.map((col) => (
          <button key={col} type="button" className={`${styles.letter} ${col === highlight ? styles.letterOn : ''}`} style={{ background: col }} onClick={() => c().setHighlight({ color: col }).run()}>
            A
          </button>
        ))}
      </div>
    </div>
  );
};

const InsertMenu = ({ editor, close }: { editor: Editor; close: () => void }) => {
  const { childBoards, members, me } = useBoardActions();
  const [sub, setSub] = useState<'emoji' | 'board' | 'mention' | null>(null);
  const insert = (content: Parameters<Editor['commands']['insertContent']>[0]) => {
    editor.chain().focus().insertContent(content).run();
    close();
  };
  if (sub === 'emoji') return <EmojiPicker onPick={(e) => insert(e)} />;
  if (sub === 'board') {
    return (
      <div className={styles.menuList}>
        {childBoards.length === 0 ? <p className={styles.muted}>This board has no sub-boards.</p> : null}
        {childBoards.map((b) => (
          <MenuItem key={b.id} onClick={() => insert({ type: 'text', text: b.title, marks: [{ type: 'link', attrs: { href: `/pano/${b.id}` } }] })}>
            ▦ {b.title}
          </MenuItem>
        ))}
      </div>
    );
  }
  if (sub === 'mention') {
    const people = members.length ? members : [me];
    return (
      <PeoplePicker
        people={people}
        onPick={(p) => p && insert([{ type: 'text', text: `@${p.name}`, marks: [{ type: 'textStyle', attrs: { color: '#2F6FE4' } }, { type: 'bold' }] }, { type: 'text', text: ' ' }])}
      />
    );
  }
  return (
    <div className={styles.menuList}>
      <MenuItem onClick={() => setSub('emoji')}>☺ Emoji</MenuItem>
      <MenuItem onClick={() => insert({ type: 'horizontalRule' })}>― Divider line</MenuItem>
      <MenuItem onClick={() => setSub('board')}>▦ Link to board</MenuItem>
      <MenuItem onClick={() => setSub('mention')}>@ Mention</MenuItem>
    </div>
  );
};

const LinkMenu = ({ editor, close }: { editor: Editor; close: () => void }) => {
  const [url, setUrl] = useState((editor.getAttributes('link').href as string | undefined) ?? '');
  const apply = () => {
    const v = url.trim();
    if (!v) editor.chain().focus().extendMarkRange('link').unsetLink().run();
    else editor.chain().focus().extendMarkRange('link').setLink({ href: /^(https?:|mailto:|\/)/.test(v) ? v : `https://${v}` }).run();
    close();
  };
  return (
    <div className={styles.inlineForm}>
      <input value={url} autoFocus placeholder="https://…" onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && apply()} />
      <button type="button" onClick={apply}>
        Apply
      </button>
    </div>
  );
};

const TextPanel = ({ editor, menu, setMenu, target }: { editor: Editor; menu: string | null; setMenu: (m: string | null) => void; target: Target }) => {
  useEditorTick(editor);
  const close = () => setMenu(null);
  const align = (['left', 'center', 'right'] as const).find((a) => editor.isActive({ textAlign: a })) ?? 'left';
  const nextAlign = align === 'left' ? 'center' : align === 'center' ? 'right' : 'left';
  const b = { menu, setMenu };
  return (
    <>
      <SideButton icon={<span className={styles.tsGlyph}>T</span>} label="Text style" menuName="textstyle" {...b}>
        <TextStyleMenu editor={editor} close={close} />
      </SideButton>
      <SideButton icon={<Icon d={P.insert} />} label="Insert" menuName="insert" wide {...b}>
        <InsertMenu editor={editor} close={close} />
      </SideButton>
      <SideButton icon={<Icon d={P.bold} />} label="" active={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()} />
      <SideButton icon={<Icon d={P.italic} />} label="" active={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()} />
      <SideButton icon={<Icon d={P.strike} />} label="" active={editor.isActive('strike')} onClick={() => editor.chain().focus().toggleStrike().run()} />
      <SideButton icon={<Icon d={P.underline} />} label="" active={editor.isActive('underline')} onClick={() => editor.chain().focus().toggleUnderline().run()} />
      <SideButton icon={<Icon d={P.bullet} />} label="" active={editor.isActive('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()} />
      <SideButton icon={<Icon d={P.ordered} />} label="" active={editor.isActive('orderedList')} onClick={() => editor.chain().focus().toggleOrderedList().run()} />
      <SideButton
        icon={<Icon d={align === 'center' ? P.alignCenter : align === 'right' ? P.alignRight : P.alignLeft} />}
        label=""
        active={align !== 'left'}
        onClick={() => editor.chain().focus().setTextAlign(nextAlign).run()}
      />
      <SideButton icon={<Icon d={P.link} />} label="" active={editor.isActive('link')} menuName="link" {...b}>
        <LinkMenu editor={editor} close={close} />
      </SideButton>
      <CommentButton target={target} {...b} />
      <SideButton icon={<Icon d={P.more} size={20} />} label="" menuName="textmore" {...b}>
        <div className={styles.menuList}>
          <MenuItem onClick={() => editor.chain().focus().toggleCode().run()}>{'</>'} Inline code</MenuItem>
          <MenuItem onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()}>Clear formatting</MenuItem>
        </div>
      </SideButton>
    </>
  );
};

/* ---------- Kart ayarları ---------- */

const ColorButton = ({ target, data, menu, setMenu, strip = true, allowTransparent = true }: { target: Target; data: CardData; menu: string | null; setMenu: (m: string | null) => void; strip?: boolean; allowTransparent?: boolean }) => {
  const { patch } = useBoardActions();
  const bg = resolveColor(data.color);
  return (
    <SideButton
      icon={<span className={styles.colorIcon} style={{ background: bg && bg !== 'transparent' ? bg : undefined }} />}
      label="Color"
      menuName="color"
      menu={menu}
      setMenu={setMenu}
    >
      <ColorPicker
        value={bg}
        allowTransparent={allowTransparent}
        onPick={(color) => patch(target, { color })}
        strip={strip ? { value: data.strip ?? '', onPick: (c) => patch(target, { strip: c || undefined }) } : undefined}
      />
    </SideButton>
  );
};

const LabelsButton = ({ target, data, menu, setMenu }: { target: Target; data: CardData; menu: string | null; setMenu: (m: string | null) => void }) => {
  const { patch, boardLabels } = useBoardActions();
  const [name, setName] = useState('');
  const mine = new Set((data.labels ?? []).map((l) => l.name));
  const toggle = (label: { id: string; name: string; color: string }) =>
    patch(target, (d) => {
      const list = d.labels ?? [];
      return { labels: list.some((l) => l.name === label.name) ? list.filter((l) => l.name !== label.name) : [...list, label] };
    });
  return (
    <SideButton icon={<Icon d={P.label} />} label="Labels" menuName="labels" menu={menu} setMenu={setMenu}>
      <div className={styles.labelsMenu}>
        <input
          value={name}
          autoFocus
          placeholder="Type a label name…"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            const v = name.trim();
            if (e.key !== 'Enter' || !v) return;
            const existing = boardLabels.find((l) => l.name.toLocaleLowerCase('tr') === v.toLocaleLowerCase('tr'));
            const label = existing ?? { id: newId(), name: v, color: LABEL_COLORS[boardLabels.length % LABEL_COLORS.length] };
            if (!mine.has(label.name)) toggle(label);
            setName('');
          }}
        />
        {boardLabels.length ? <div className={styles.menuSection}>Labels on this board</div> : null}
        {boardLabels
          .filter((l) => l.name.toLocaleLowerCase('tr').includes(name.trim().toLocaleLowerCase('tr')))
          .map((l) => (
            <label key={l.name} className={styles.labelRow}>
              <input type="checkbox" checked={mine.has(l.name)} onChange={() => toggle(l)} />
              <span className={styles.labelChip} style={{ background: l.color }}>
                {l.name}
              </span>
            </label>
          ))}
        {name.trim() && !boardLabels.some((l) => l.name === name.trim()) ? <p className={styles.muted}>Enter: create label “{name.trim()}”</p> : null}
      </div>
    </SideButton>
  );
};

const ReactionsButton = ({ target, menu, setMenu }: { target: Target; menu: string | null; setMenu: (m: string | null) => void }) => {
  const { patch, me } = useBoardActions();
  return (
    <SideButton icon={<Icon d={P.reaction} />} label="Reactions" menuName="reactions" menu={menu} setMenu={setMenu} wide>
      <EmojiPicker
        onPick={(emoji) => {
          patch(target, (d) => {
            const who = d.reactions?.[emoji] ?? [];
            return who.some((w) => w.key === me.key) ? {} : { reactions: { ...d.reactions, [emoji]: [...who, { key: me.key, name: me.name }] } };
          });
          setMenu(null);
        }}
      />
    </SideButton>
  );
};

const CommentButton = ({ target, menu, setMenu }: { target: Target; menu: string | null; setMenu: (m: string | null) => void }) => {
  const { patch, getData } = useBoardActions();
  const data = getData(target);
  return (
    <SideButton icon={<Icon d={P.addComment} />} label="Comment" menuName="comment" menu={menu} setMenu={setMenu} wide>
      <div className={styles.commentMenu}>
        <CommentThread thread={data?.comments ?? []} autoFocus onChange={(comments) => patch(target, { comments })} />
      </div>
    </SideButton>
  );
};

const CaptionButton = ({ target, data }: { target: Target; data: CardData }) => {
  const { patch } = useBoardActions();
  const on = Boolean(data.showCaption || data.caption);
  return <SideButton icon={<Icon d={P.caption} />} label="Caption" active={on} onClick={() => patch(target, on ? { showCaption: false, caption: '' } : { showCaption: true })} />;
};

const RenameMenu = ({ value, onSave, close }: { value: string; onSave: (v: string) => void; close: () => void }) => {
  const [v, setV] = useState(value);
  return (
    <div className={styles.inlineForm}>
      <input
        value={v}
        autoFocus
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            onSave(v);
            close();
          }
        }}
      />
      <button
        type="button"
        onClick={() => {
          onSave(v);
          close();
        }}
      >
        Save
      </button>
    </div>
  );
};

const MoreButton = ({ selection, ops, menu, setMenu, extra }: { selection: Extract<Selection, { type: 'card' }>; ops: SidebarOps; menu: string | null; setMenu: (m: string | null) => void; extra?: ReactNode }) => {
  const { target, data, node } = selection;
  const inColumn = Boolean(target.itemId);
  const run = (fn: () => void) => () => {
    fn();
    setMenu(null);
  };
  return (
    <SideButton icon={<Icon d={P.more} size={20} />} label="" menuName="more" menu={menu} setMenu={setMenu}>
      <div className={styles.menuList}>
        {extra}
        {data.kind === 'note' ? <MenuItem onClick={run(() => ops.convertToDocument(target))}>Convert to Document</MenuItem> : null}
        {data.kind === 'column' ? <MenuItem onClick={run(() => ops.convertToBoard(node.id))}>Convert to Board</MenuItem> : null}
        {inColumn ? <MenuItem onClick={run(() => ops.popOut(target))}>Move out to canvas</MenuItem> : null}
        <MenuItem hint="Ctrl D" onClick={run(() => ops.duplicate(target))}>
          Duplicate
        </MenuItem>
        {!inColumn ? (
          <>
            <div className={styles.menuDivider} />
            <MenuItem onClick={run(() => ops.toggleLock(node.id))}>{data.locked ? 'Unlock Position' : 'Lock Position'}</MenuItem>
            <div className={styles.menuDivider} />
            <MenuItem onClick={run(() => ops.front(node.id))}>Bring to Front</MenuItem>
            <MenuItem onClick={run(() => ops.back(node.id))}>Send to Back</MenuItem>
          </>
        ) : null}
        <div className={styles.menuDivider} />
        <MenuItem danger hint="Del" onClick={run(() => ops.remove(target))}>
          Delete
        </MenuItem>
        {data.createdBy ? (
          <div className={styles.createdBy}>
            Created by: {data.createdBy}
            {data.createdAt ? ` · ${timeAgo(data.createdAt)}` : ''}
          </div>
        ) : null}
      </div>
    </SideButton>
  );
};

const CELL_TYPES: { type: CellType; label: string; glyph: string }[] = [
  { type: 'auto', label: 'Auto', glyph: 'A' },
  { type: 'number', label: 'Number', glyph: '123' },
  { type: 'currency', label: 'Currency', glyph: '₺' },
  { type: 'percent', label: 'Percentage', glyph: '%' },
  { type: 'text', label: 'Text', glyph: 'ABC' },
  { type: 'date', label: 'Date & Time', glyph: '📅' },
  { type: 'checkbox', label: 'Checkbox', glyph: '☑' },
];

const FORMULAS = [
  ['SUM', 'Sum', '=SUM(A1:A3)'],
  ['AVERAGE', 'Average', '=AVERAGE(A1:A3)'],
  ['MIN', 'Smallest', '=MIN(A1:A3)'],
  ['MAX', 'Largest', '=MAX(A1:A3)'],
  ['COUNT', 'Count', '=COUNT(A1:A3)'],
  ['ROUND', 'Round', '=ROUND(A1, 2)'],
];

const TablePanel = ({ selection, ops, menu, setMenu }: { selection: Extract<Selection, { type: 'card' }>; ops: SidebarOps; menu: string | null; setMenu: (m: string | null) => void }) => {
  const { patch, cellFocus, setCellFocus } = useBoardActions();
  const { target } = selection;
  const data = selection.data as TableData;
  const key = targetKey(target);
  const cell = cellFocus?.key === key ? cellFocus : null;
  const b = { menu, setMenu };

  if (!cell) {
    return (
      <>
        <LabelsButton target={target} data={data} {...b} />
        <ReactionsButton target={target} {...b} />
        <CommentButton target={target} {...b} />
        <SideButton icon={<Icon d={P.title} />} label="Title" active={data.showTitle} onClick={() => patch(target, { showTitle: !data.showTitle })} />
        <CaptionButton target={target} data={data} />
        <MoreButton selection={selection} ops={ops} {...b} />
      </>
    );
  }

  const fkey = `${cell.r}:${cell.c}`;
  const format = data.formats?.[fkey] ?? {};
  const setFormat = (f: Partial<typeof format>) => patch(target, (d) => ({ formats: { ...(d as TableData).formats, [fkey]: { ...format, ...f } } }));
  const align = format.align ?? 'left';
  const setCells = (cells: string[][]) => patch(target, { cells });
  return (
    <>
      <SideButton icon={<span className={styles.tsGlyph}>T</span>} label="Text style" active={format.bold} onClick={() => setFormat({ bold: !format.bold })} />
      <SideButton icon={<Icon d={P.cellType} />} label="Cell type" menuName="celltype" {...b}>
        <div className={styles.menuList}>
          {CELL_TYPES.map((t) => (
            <MenuItem
              key={t.type}
              onClick={() => {
                setFormat({ type: t.type });
                setMenu(null);
              }}
            >
              <span className={styles.cellGlyph}>{t.glyph}</span> {t.label} {(format.type ?? 'auto') === t.type ? '✓' : ''}
            </MenuItem>
          ))}
        </div>
      </SideButton>
      <SideButton icon={<span className={styles.colorIcon} style={{ background: format.color }} />} label="Color" menuName="cellcolor" {...b}>
        <ColorPicker value={format.color ?? ''} allowTransparent={false} onPick={(color) => setFormat({ color: color || undefined })} />
      </SideButton>
      <SideButton icon={<em className={styles.fx}>fx</em>} label="Formula" menuName="formula" {...b}>
        <div className={styles.menuList}>
          {FORMULAS.map(([fn, label, example]) => (
            <MenuItem
              key={fn}
              hint={example}
              onClick={() => {
                setCells(data.cells.map((row, r) => (r === cell.r ? row.map((v, c) => (c === cell.c ? example : v)) : row)));
                setMenu(null);
              }}
            >
              {fn} · {label}
            </MenuItem>
          ))}
          <p className={styles.muted}>You can also type a formula starting with “=” in a cell: =A1*B1</p>
        </div>
      </SideButton>
      <SideButton
        icon={<Icon d={align === 'center' ? P.alignCenter : align === 'right' ? P.alignRight : P.alignLeft} />}
        label="Alignment"
        onClick={() => setFormat({ align: align === 'left' ? 'center' : align === 'center' ? 'right' : 'left' })}
      />
      <SideButton icon={<Icon d={P.addCol} />} label="Add column" onClick={() => setCells(data.cells.map((row) => [...row.slice(0, cell.c + 1), '', ...row.slice(cell.c + 1)]))} />
      <SideButton
        icon={<Icon d={P.addRow} />}
        label="Add row"
        onClick={() => setCells([...data.cells.slice(0, cell.r + 1), Array(data.cells[0].length).fill(''), ...data.cells.slice(cell.r + 1)])}
      />
      <SideButton icon={<Icon d={P.more} size={20} />} label="" menuName="cellmore" {...b}>
        <div className={styles.menuList}>
          <MenuItem
            onClick={() => {
              setCells(data.cells.map((row, r) => (r === cell.r ? row.map((v, c) => (c === cell.c ? '' : v)) : row)));
              setMenu(null);
            }}
          >
            Clear cell
          </MenuItem>
          <MenuItem
            danger
            onClick={() => {
              if (data.cells.length > 1) setCells(data.cells.filter((_, r) => r !== cell.r));
              setCellFocus(null);
              setMenu(null);
            }}
          >
            Delete row ({cell.r + 1})
          </MenuItem>
          <MenuItem
            danger
            onClick={() => {
              if (data.cells[0].length > 1) setCells(data.cells.map((row) => row.filter((_, c) => c !== cell.c)));
              setCellFocus(null);
              setMenu(null);
            }}
          >
            Delete column
          </MenuItem>
          <div className={styles.menuDivider} />
          <MenuItem onClick={() => { setCellFocus(null); setMenu(null); }}>Table settings</MenuItem>
          <MenuItem danger onClick={() => ops.remove(target)}>Delete table</MenuItem>
        </div>
      </SideButton>
    </>
  );
};

const TodoPanel = ({ selection, ops, menu, setMenu }: { selection: Extract<Selection, { type: 'card' }>; ops: SidebarOps; menu: string | null; setMenu: (m: string | null) => void }) => {
  const { patch, todoFocus, members, me } = useBoardActions();
  const { target } = selection;
  const data = selection.data as TodoData;
  const key = targetKey(target);
  const item = todoFocus?.key === key ? data.items.find((i) => i.id === todoFocus.itemId) : undefined;
  const patchItem = (p: Partial<TodoData['items'][number]>) =>
    item && patch(target, (d) => ({ items: (d as TodoData).items.map((i) => (i.id === item.id ? { ...i, ...p } : i)) }));
  const b = { menu, setMenu };
  return (
    <>
      <ColorButton target={target} data={data} {...b} />
      <SideButton icon={<Icon d={P.title} />} label="Title" active={data.showTitle} onClick={() => patch(target, { showTitle: !data.showTitle })} />
      <ReactionsButton target={target} {...b} />
      <SideButton icon={<Icon d={P.due} />} label="Due date" disabled={!item} menuName="due" {...b}>
        {item ? <DuePicker due={item.due} time={item.dueTime} onChange={(due, dueTime) => patchItem({ due, dueTime })} /> : null}
      </SideButton>
      <SideButton icon={<Icon d={P.assign} />} label="Assign" disabled={!item} menuName="assign" {...b}>
        {item ? (
          <PeoplePicker
            people={members.length ? members : [me]}
            current={item.assignee?.key}
            onPick={(p) => {
              patchItem({ assignee: p ? { key: p.key, name: p.name } : undefined });
              setMenu(null);
            }}
          />
        ) : null}
      </SideButton>
      <LabelsButton target={target} data={data} {...b} />
      <SideButton icon={<Icon d={P.insert} />} label="Insert" disabled={!item} menuName="todoinsert" wide {...b}>
        <EmojiPicker
          onPick={(e) => {
            patchItem({ text: `${item?.text ?? ''}${e}` });
            setMenu(null);
          }}
        />
      </SideButton>
      <SideButton icon={<Icon d={P.indent} />} label="" disabled={!item} onClick={() => patchItem({ level: Math.min(3, (item?.level ?? 0) + 1) })} />
      <SideButton icon={<Icon d={P.outdent} />} label="" disabled={!item || !item.level} onClick={() => patchItem({ level: Math.max(0, (item?.level ?? 0) - 1) })} />
      <CommentButton target={target} {...b} />
      <MoreButton
        selection={selection}
        ops={ops}
        {...b}
        extra={
          <MenuItem onClick={() => { patch(target, { items: data.items.filter((i) => !i.done) }); setMenu(null); }}>Delete completed</MenuItem>
        }
      />
    </>
  );
};

const LinePanel = ({ style, label, onStyle, onLabel, onRemove, menu, setMenu }: { style: EdgeStyle; label: string; onStyle: (s: EdgeStyle) => void; onLabel: (l: string) => void; onRemove: () => void; menu: string | null; setMenu: (m: string | null) => void }) => {
  const b = { menu, setMenu };
  const weight = style.weight ?? 2;
  return (
    <>
      <SideButton icon={<span className={styles.colorIcon} style={{ background: style.color || 'var(--text)' }} />} label="Color" menuName="color" {...b}>
        <ColorPicker value={style.color ?? ''} allowTransparent={false} onPick={(color) => onStyle({ ...style, color: color || undefined })} />
      </SideButton>
      <SideButton icon={<Icon d={P.start} />} label="Start" active={Boolean(style.startArrow)} onClick={() => onStyle({ ...style, startArrow: !style.startArrow })} />
      <SideButton icon={<Icon d={P.end} />} label="End" active={style.endArrow !== false} onClick={() => onStyle({ ...style, endArrow: style.endArrow === false })} />
      <SideButton icon={<Icon d={P.rename} />} label="Label" active={Boolean(label)} menuName="label" {...b}>
        <RenameMenu value={label} onSave={onLabel} close={() => setMenu(null)} />
      </SideButton>
      <SideButton icon={<Icon d={P.dashed} />} label="Dashed" active={Boolean(style.dashed)} onClick={() => onStyle({ ...style, dashed: !style.dashed })} />
      <SideButton icon={<Icon d={P.weight} />} label="Weight" menuName="weight" {...b}>
        <div className={styles.menuList}>
          {[
            [1, 'Thin'],
            [2, 'Normal'],
            [4, 'Thick'],
            [7, 'Extra thick'],
          ].map(([w, name]) => (
            <MenuItem key={w} onClick={() => { onStyle({ ...style, weight: Number(w) }); setMenu(null); }}>
              <span className={styles.weightSample} style={{ height: Number(w) }} /> {name} {weight === w ? '✓' : ''}
            </MenuItem>
          ))}
        </div>
      </SideButton>
      <SideButton icon={<Icon d={P.more} size={20} />} label="" menuName="more" {...b}>
        <div className={styles.menuList}>
          <MenuItem danger hint="Del" onClick={onRemove}>
            Delete
          </MenuItem>
        </div>
      </SideButton>
    </>
  );
};

const PenPanel = ({ onDone, doneLabel = 'Done' }: { onDone: () => void; doneLabel?: string }) => {
  const pen = usePen();
  const [full, setFull] = useState(false);
  const custom = !PEN_COLORS.includes(pen.color);
  return (
    <div className={styles.penPanel}>
      <div className={styles.penColors}>
        {PEN_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            aria-label={`Kalem rengi ${c}`}
            className={`${styles.penColor} ${pen.color === c && (pen.tool === 'pen' || pen.tool === 'fill') ? styles.penOn : ''}`}
            style={{ background: c }}
            onClick={() => pickColor(c)}
          />
        ))}
        <div className={styles.penCustomWrap}>
          <button
            type="button"
            className={`${styles.penCustom} ${custom && (pen.tool === 'pen' || pen.tool === 'fill') ? styles.penOn : ''}`}
            title="Any color"
            aria-label="Any color"
            aria-expanded={full}
            onClick={() => setFull((v) => !v)}
          >
            {custom ? <span style={{ background: pen.color }} /> : null}
          </button>
          {full ? <FullColorPicker value={pen.color} onPick={(c) => pickColor(c)} onClose={() => setFull(false)} /> : null}
        </div>
      </div>
      <div className={styles.penSizes}>
        {PEN_SIZES.map((s) => (
          <button key={s} type="button" aria-label={`Size ${s}`} className={pen.size === s && (pen.tool === 'pen' || pen.tool === 'blend') ? styles.penOn : ''} onClick={() => pickSize(s)}>
            <span style={{ width: s + 2, height: s + 2 }} />
          </button>
        ))}
      </div>
      <SideButton icon={<Icon d={P.fill} />} label="Fill" ariaLabel="Fill shape" active={pen.tool === 'fill'} onClick={() => setPen({ tool: pen.tool === 'fill' ? 'pen' : 'fill' })} />
      <SideButton icon={<Icon d={P.eraser} />} label="Eraser" active={pen.tool === 'eraser'} onClick={() => setPen({ tool: pen.tool === 'eraser' ? 'pen' : 'eraser' })} />
      <SideButton icon={<Icon d={P.blend} />} label="Blend" ariaLabel="Blend colors" active={pen.tool === 'blend'} onClick={() => setPen({ tool: pen.tool === 'blend' ? 'pen' : 'blend' })} />
      <SideButton icon={<Icon d={P.undo} />} label="Undo" ariaLabel="Undo (Ctrl+Z)" onClick={() => getPenHistory()?.undo()} />
      <SideButton icon={<Icon d={P.redo} />} label="Redo" ariaLabel="Redo (Ctrl+Shift+Z)" onClick={() => getPenHistory()?.redo()} />
      <SideButton icon={<Icon d={P.check} />} label={doneLabel} onClick={onDone} />
    </div>
  );
};

const CardPanel = ({ selection, ops, menu, setMenu }: { selection: Extract<Selection, { type: 'card' }>; ops: SidebarOps; menu: string | null; setMenu: (m: string | null) => void }) => {
  const { patch, editing, activeEditor, setEditing, openDocument, openBoard, boardOwners, canManageBoard, setBoardOwner, members, me } = useBoardActions();
  const { target, data } = selection;
  const key = targetKey(target);
  const b = { menu, setMenu };
  const common = (
    <>
      <LabelsButton target={target} data={data} {...b} />
      <ReactionsButton target={target} {...b} />
      <CommentButton target={target} {...b} />
    </>
  );
  const more = <MoreButton selection={selection} ops={ops} {...b} />;

  switch (data.kind) {
    case 'note':
    case 'heading':
      if (editing === key && activeEditor) return <TextPanel editor={activeEditor} target={target} {...b} />;
      return (
        <>
          <ColorButton target={target} data={data} {...b} />
          {common}
          {more}
        </>
      );
    case 'todo':
      return <TodoPanel selection={selection} ops={ops} {...b} />;
    case 'table':
      return <TablePanel selection={selection} ops={ops} {...b} />;
    case 'link':
      return (
        <>
          <ColorButton target={target} data={data} {...b} />
          {common}
          <SideButton icon={<Icon d={P.preview} />} label="Preview" active={data.showPreview !== false} onClick={() => patch(target, { showPreview: data.showPreview === false })} />
          <SideButton icon={<Icon d={P.info} />} label="Link info" active={data.showInfo !== false} onClick={() => patch(target, { showInfo: data.showInfo === false })} />
          <SideButton icon={<Icon d={P.rename} />} label="Rename" menuName="rename" {...b}>
            <RenameMenu value={data.title || data.preview?.title || ''} onSave={(title) => patch(target, { title })} close={() => setMenu(null)} />
          </SideButton>
          <CaptionButton target={target} data={data} />
          <MoreButton
            selection={selection}
            ops={ops}
            {...b}
            extra={<MenuItem onClick={() => { patch(target, { preview: undefined }); setMenu(null); }}>Refresh preview</MenuItem>}
          />
        </>
      );
    case 'image':
    case 'audio':
    case 'video':
    case 'file':
      return (
        <>
          {data.kind === 'image' ? <ColorButton target={target} data={data} strip={false} {...b} /> : null}
          {common}
          <CaptionButton target={target} data={data} />
          <SideButton icon={<Icon d={P.replace} />} label="Replace" onClick={() => ops.replaceFile(target)} />
          {data.url ? <SideButton icon={<Icon d={P.download} />} label="Download" onClick={() => window.open(data.url, '_blank', 'noopener,noreferrer')} /> : null}
          {more}
        </>
      );
    case 'comment':
      return (
        <>
          <ReactionsButton target={target} {...b} />
          <LabelsButton target={target} data={data} {...b} />
          {more}
        </>
      );
    case 'sketch':
      if (editing === key) return <PenPanel onDone={() => setEditing(null)} />;
      return (
        <>
          <SideButton icon={<Icon d={P.draw} />} label="Draw" onClick={() => setEditing(key)} />
          <ColorButton target={target} data={data} {...b} />
          {common}
          <CaptionButton target={target} data={data} />
          {more}
        </>
      );
    case 'swatch':
      return (
        <>
          <SideButton icon={<span className={styles.colorIcon} style={{ background: data.hex }} />} label="Color" menuName="color" {...b}>
            <ColorPicker value={data.hex} allowTransparent={false} onPick={(hex) => hex && patch(target, { hex, name: data.name })} />
          </SideButton>
          {common}
          <SideButton icon={<span className={styles.hexGlyph}>{data.display === 'rgb' ? 'RGB' : 'HEX'}</span>} label="Display" onClick={() => patch(target, { display: data.display === 'rgb' ? 'hex' : 'rgb' })} />
          <CaptionButton target={target} data={data} />
          {more}
        </>
      );
    case 'document':
      return (
        <>
          <SideButton icon={<Icon d={P.open} />} label="Open" onClick={() => openDocument(target)} />
          <ColorButton target={target} data={data} {...b} />
          {common}
          {more}
        </>
      );
    case 'map': {
      const map = data as MapData;
      return (
        <>
          <SideButton icon={<Icon d={P.search} />} label="Search" menuName="search" wide {...b}>
            <MapSearch data={map} autoFocus onChange={(p) => { patch(target, p); setMenu(null); }} />
          </SideButton>
          <SideButton icon={<Icon d={P.zoomIn} />} label="Zoom in" disabled={map.lat == null} onClick={() => patch(target, { zoom: Math.min(18, (map.zoom ?? 14) + 1) })} />
          <SideButton icon={<Icon d={P.zoomOut} />} label="Zoom out" disabled={map.lat == null} onClick={() => patch(target, { zoom: Math.max(3, (map.zoom ?? 14) - 1) })} />
          {common}
          <CaptionButton target={target} data={data} />
          {more}
        </>
      );
    }
    case 'column':
      return (
        <>
          <ColorButton target={target} data={data} {...b} />
          <SideButton icon={<Icon d={P.rename} />} label="Rename" menuName="rename" {...b}>
            <RenameMenu value={data.title} onSave={(title) => patch(target, { title })} close={() => setMenu(null)} />
          </SideButton>
          {more}
        </>
      );
    case 'board':
      return (
        <>
          <SideButton icon={<Icon d={P.open} />} label="Open" onClick={() => openBoard(data.boardId)} />
          <ColorButton target={target} data={data} strip={false} allowTransparent={false} {...b} />
          <SideButton icon={<Icon d={P.boardIcon} />} label="Icon" menuName="board-icon" wide {...b}>
            <BoardIconPicker
              icon={(data as BoardLinkData).icon}
              cover={(data as BoardLinkData).cover}
              onIcon={(icon) => patch(target, { icon, cover: undefined } as Partial<CardData>)}
              onCover={(cover) => patch(target, { cover } as Partial<CardData>)}
            />
          </SideButton>
          {canManageBoard(data.boardId) ? (
            <SideButton icon={<Icon d={P.lock} />} label="Owner" menuName="board-owner" active={Boolean(boardOwners[data.boardId])} {...b}>
              <div className={styles.ownerPanel}>
                <p>When an owner is set, only they can open the board directly. Everyone else has to ask.</p>
                <PeoplePicker
                  people={members.length ? members : [me]}
                  current={boardOwners[data.boardId] ?? undefined}
                  onPick={(p) => {
                    setBoardOwner(data.boardId, p?.key ?? null);
                    setMenu(null);
                  }}
                />
              </div>
            </SideButton>
          ) : null}
          {more}
        </>
      );
    case 'line': {
      const line = data as LineData;
      return (
        <LinePanel
          style={{ color: line.color || undefined, startArrow: line.startArrow, endArrow: line.endArrow !== false, dashed: line.dashed, weight: line.weight }}
          label={line.label ?? ''}
          onStyle={(s) => patch(target, { color: s.color ?? '', startArrow: s.startArrow, endArrow: s.endArrow, dashed: s.dashed, weight: s.weight })}
          onLabel={(label) => patch(target, { label })}
          onRemove={() => ops.remove(target)}
          {...b}
        />
      );
    }
    case 'drawing':
      return more;
  }
};

/* ---------- Sol çubuk ---------- */

export const Sidebar = ({ selection, menu, setMenu, drawMode, setDrawMode, ops, trashRef, trashHot }: Props) => {
  const rootRef = useRef<HTMLElement>(null);

  // Dışarı tıklayınca ya da Esc ile menü kapanır.
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(null);
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu, setMenu]);

  const showTools = !drawMode && (selection.type === 'none' || selection.type === 'multi');

  return (
    <aside className={styles.sidebar} ref={rootRef} aria-label={showTools ? 'Add card' : 'Card settings'}>
      {showTools ? (
        <>
          {selection.type === 'multi' ? (
            <div className={styles.multiInfo}>
              {selection.count} cards
              <button type="button" onClick={ops.removeSelected}>
                Delete
              </button>
            </div>
          ) : null}
          {TOOLS.map((tool) =>
            tool.kind === 'more' ? (
              <SideButton key="more" icon={tool.icon} label="" ariaLabel="More cards" menuName="tools-more" menu={menu} setMenu={setMenu} wide>
                <div className={styles.moreGrid}>
                  {MORE_TOOLS.map((t) => (
                    <button
                      key={t.kind}
                      type="button"
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData(DRAG_MIME, t.kind);
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                      onDragEnd={() => setMenu(null)}
                      onClick={() => {
                        ops.addTool(t.kind);
                        setMenu(null);
                      }}
                    >
                      {t.tile}
                      <span>{t.label}</span>
                    </button>
                  ))}
                </div>
              </SideButton>
            ) : (
              <button
                key={tool.kind}
                type="button"
                className={`${styles.tool} ${tool.className ?? ''}`}
                draggable
                title="Click or drag onto the canvas"
                onDragStart={(e) => {
                  e.dataTransfer.setData(DRAG_MIME, tool.kind);
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                onClick={() => ops.addTool(tool.kind as CardKind)}
              >
                <span className={styles.toolTile}>{tool.icon}</span>
                <span className={styles.sideLabel}>{tool.label}</span>
              </button>
            ),
          )}
          <div className={styles.toolSep} />
          {LOWER_TOOLS.map((tool) => (
            <button
              key={tool.kind}
              type="button"
              className={styles.tool}
              draggable={tool.kind === 'addImage'}
              onDragStart={(e) => {
                e.dataTransfer.setData(DRAG_MIME, 'image');
                e.dataTransfer.effectAllowed = 'copy';
              }}
              onClick={() => {
                if (tool.kind === 'addImage') ops.pickImages();
                if (tool.kind === 'upload') ops.pickFiles();
                if (tool.kind === 'draw') setDrawMode(true);
              }}
            >
              <span className={styles.toolTile}>{tool.icon}</span>
              <span className={styles.sideLabel}>{tool.label}</span>
            </button>
          ))}
        </>
      ) : (
        <>
          <button type="button" className={styles.backButton} aria-label="Back" title="Back" onClick={() => (drawMode ? setDrawMode(false) : ops.deselect())}>
            <Icon d={P.back} size={16} />
          </button>
          {drawMode ? (
            <PenPanel onDone={() => setDrawMode(false)} />
          ) : selection.type === 'card' ? (
            <CardPanel selection={selection} ops={ops} menu={menu} setMenu={setMenu} />
          ) : selection.type === 'edge' ? (
            <LinePanel
              style={selection.edge.data?.style ?? {}}
              label={typeof selection.edge.label === 'string' ? selection.edge.label : ''}
              onStyle={(style) => ops.patchEdge(selection.edge.id, { style })}
              onLabel={(label) => ops.patchEdge(selection.edge.id, { label })}
              onRemove={() => ops.removeEdge(selection.edge.id)}
              menu={menu}
              setMenu={setMenu}
            />
          ) : null}
        </>
      )}
      <button ref={trashRef} type="button" className={`${styles.trash} ${trashHot ? styles.trashHot : ''}`} title="Drag a card here to delete it" aria-label="Trash">
        <span className={styles.toolTile}>
          <Icon d={P.trash} />
        </span>
        <span className={styles.sideLabel}>Trash</span>
      </button>
    </aside>
  );
};
