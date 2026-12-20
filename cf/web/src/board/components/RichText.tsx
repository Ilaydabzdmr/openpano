import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { EditorContent, Extension, Node, getSchema, mergeAttributes, useEditor, type Editor, type JSONContent } from '@tiptap/react';
import Collaboration, { isChangeOrigin } from '@tiptap/extension-collaboration';
import { prosemirrorJSONToYXmlFragment } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import StarterKit from '@tiptap/starter-kit';
import { Color, FontSize, TextStyle } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import TextAlign from '@tiptap/extension-text-align';
import { Placeholder } from '@tiptap/extensions';
import { useNavigate } from 'react-router-dom';

import { stableKey } from '../api';
import { SEED } from '../../sync/client';
import { useBoardActions } from '../context';
import styles from './Board.module.css';

/** Uyarı kutusu (Text style > Callout). */
const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'paragraph+',
  defining: true,
  parseHTML: () => [{ tag: 'div[data-callout]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-callout': '' }), 0],
});

/** Text style menüsündeki kısayollar. */
const TextStyleKeys = Extension.create({
  name: 'textStyleKeys',
  addKeyboardShortcuts() {
    const c = () => this.editor.chain().focus();
    return {
      'Mod-Shift-1': () => c().setHeading({ level: 1 }).run(),
      'Mod-Shift-2': () => c().setHeading({ level: 2 }).run(),
      'Mod-Shift-0': () => c().setParagraph().unsetFontSize().run(),
      'Mod-Shift-9': () => c().setParagraph().selectParentNode().setFontSize('12px').run(),
      'Mod-Shift-8': () => c().toggleCodeBlock().run(),
      'Mod-Shift-6': () => (this.editor.isActive('callout') ? c().lift('callout').run() : c().wrapIn('callout').run()),
      'Mod-Shift-7': () => c().toggleBlockquote().run(),
    };
  },
});

export const richExtensions = (placeholder: string, collab = false) => [
  TextStyleKeys,
  StarterKit.configure({
    heading: { levels: [1, 2] },
    // Başlık kartında imleç alttaki boş paragrafa kaçmasın.
    trailingNode: false,
    // Ortak düzenlemede geri alma Yjs'ten gelir (başkasının yazısını geri almasın).
    ...(collab ? { undoRedo: false as const } : {}),
    link: { openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto'], HTMLAttributes: { rel: 'noreferrer noopener', target: '_blank' } },
  }),
  TextStyle,
  Color,
  FontSize,
  Highlight.configure({ multicolor: true }),
  TextAlign.configure({ types: ['heading', 'paragraph'] }),
  Callout,
  Placeholder.configure({ placeholder }),
];

export const textToDoc = (text: string): JSONContent => ({
  type: 'doc',
  content: (text ? text.split('\n') : ['']).map((line) => (line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' })),
});

type Props = {
  doc?: JSONContent;
  text?: string;
  editable: boolean;
  placeholder?: string;
  className?: string;
  onChange: (doc: JSONContent, text: string) => void;
  /** Düzenleme modu açılınca imleç sona gitsin. */
  focusOnEdit?: boolean;
  onReady?: (editor: Editor) => void;
  /** Verilirse metin Yjs ile ortak düzenlenir; doc/text yalnız eski istemciler için ayna olarak yazılır. */
  ydoc?: Y.Doc;
  /** Y listesi boşsa doc/text'ten tohum at (eski notlar). */
  seed?: boolean;
};

/** Y.Doc henüz boşsa ve kartın düz içeriği varsa, ondan sabit tohum üretir (her sekmede aynı bayt). */
const seedFromMirror = (ydoc: Y.Doc, doc: JSONContent | undefined, text: string, placeholder: string) => {
  if (Y.encodeStateVector(ydoc).length > 1) return;
  const mirror = doc ?? (text ? textToDoc(text) : undefined);
  if (!mirror || !text.trim()) return;
  const tmp = new Y.Doc();
  tmp.clientID = 1;
  try {
    prosemirrorJSONToYXmlFragment(getSchema(richExtensions(placeholder, true)), mirror, tmp.getXmlFragment('default'));
    Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(tmp), SEED);
  } catch (error) {
    console.warn('Yjs seed failed:', error);
  }
};

/** Notlar, başlıklar ve belgeler için zengin metin. Düzenleme modunda değilken kart sürüklenebilir. */
export const RichText = ({ doc, text = '', editable, placeholder = 'Write something…', className, onChange, focusOnEdit = true, onReady, ydoc, seed = false }: Props) => {
  const { setActiveEditor, activeEditor } = useBoardActions();
  const navigate = useNavigate();
  const changeRef = useRef(onChange);
  useLayoutEffect(() => {
    changeRef.current = onChange;
  });
  const lastSent = useRef(stableKey(doc ?? null));

  useMemo(() => {
    if (ydoc && seed) seedFromMirror(ydoc, doc, text, placeholder);
  }, [ydoc]); // eslint-disable-line react-hooks/exhaustive-deps

  const editor = useEditor(
    {
    extensions: ydoc ? [...richExtensions(placeholder, true), Collaboration.configure({ document: ydoc, field: 'default' })] : richExtensions(placeholder),
    content: ydoc ? undefined : doc ?? textToDoc(text),
    editable,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    onUpdate: ({ editor: e, transaction }) => {
      if (ydoc && isChangeOrigin(transaction)) return;
      const json = e.getJSON();
      lastSent.current = stableKey(json);
      changeRef.current(json, e.getText({ blockSeparator: '\n' }));
    },
    onFocus: ({ editor: e }) => setActiveEditor(e),
    },
    [ydoc],
  );

  useEffect(() => {
    onReady?.(editor);
  }, [editor, onReady]);

  useEffect(() => {
    editor.setEditable(editable);
    // React Flow seçimi bitirsin, sonra odaklan.
    const focus = () => {
      if (!editor.isDestroyed && !editor.isFocused) editor.commands.focus('end');
    };
    const wanted = editable && focusOnEdit;
    const frame = wanted ? requestAnimationFrame(focus) : 0;
    // Tıklamayla eklenen kartta odak bir an sonra kaçabiliyor: bir kez daha dene.
    const later = wanted ? window.setTimeout(focus, 80) : 0;
    if (!editable && activeEditor === editor) setActiveEditor(null);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(later);
    };
  }, [editable]); // eslint-disable-line react-hooks/exhaustive-deps

  // Başkasının değişikliği: yazarken değil, editör boştayken uygula.
  useEffect(() => {
    const incoming = stableKey(doc ?? null);
    if (ydoc || !doc || incoming === lastSent.current || editor.isFocused) return;
    lastSent.current = incoming;
    editor.commands.setContent(doc, { emitUpdate: false });
  }, [doc, editor]);

  useEffect(
    () => () => {
      if (activeEditor === editor) setActiveEditor(null);
    },
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );

  return (
    <EditorContent
      editor={editor}
      className={`${styles.rich} ${editable ? `${styles.richEditing} nodrag nowheel` : ''} ${className ?? ''}`}
      onClick={(e) => {
        const anchor = (e.target as HTMLElement).closest('a');
        if (!anchor || editable) return;
        e.preventDefault();
        const href = anchor.getAttribute('href') ?? '';
        if (href.startsWith('/pano')) navigate(href);
        else if (/^(https?:|mailto:)/.test(href)) window.open(href, '_blank', 'noopener,noreferrer');
      }}
    />
  );
};
