import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import { useClient } from './context';

const INPUT = 'input';

/** Where a caret at `idx` ends up after the text changed by `delta` (a Yjs delta). */
export const mapIndex = (delta: { retain?: number; insert?: unknown; delete?: number }[], idx: number): number => {
  let pos = 0;
  let out = idx;
  for (const d of delta) {
    if (d.retain) pos += d.retain;
    else if (typeof d.insert === 'string') {
      if (pos < idx) out += d.insert.length;
      pos += d.insert.length;
    } else if (d.delete && pos < idx) out -= Math.min(d.delete, idx - pos);
  }
  return Math.max(0, out);
};

/** Writes the difference between two strings into a Y.Text: one delete and one insert, like typing or pasting. */
export const applyDiff = (ytext: Y.Text, next: string) => {
  const prev = ytext.toString();
  let a = 0;
  while (a < prev.length && a < next.length && prev[a] === next[a]) a++;
  let b = 0;
  while (b < prev.length - a && b < next.length - a && prev[prev.length - 1 - b] === next[next.length - 1 - b]) b++;
  const del = prev.length - a - b;
  const ins = next.slice(a, next.length - b);
  if (del) ytext.delete(a, del);
  if (ins) ytext.insert(a, ins);
};

/**
 * A note whose text is a Yjs document: two people typing in it at once both
 * keep what they wrote. A plain textarea bound to a Y.Text; the caret is moved
 * with remote edits so it does not jump.
 */
export const YNote = ({ id, legacy, label = "Note text", rows = 4 }: { id: string; legacy: string; label?: string; rows?: number }) => {
  const client = useClient();
  // a revert or merge can replace the doc (client.onYReset): then bind to the new one
  const [gen, setGen] = useState(0);
  useEffect(() => client.onYReset(id, () => setGen((g) => g + 1)), [client, id]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const ydoc = useMemo(() => client.yDoc(id), [client, id, gen]);
  const ytext = useMemo(() => ydoc.getText('t'), [ydoc]);
  const [value, setValue] = useState(() => ytext.toString());
  const ref = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<[number, number] | null>(null);
  const mirror = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A note made before rich text existed still has a plain `text`. Every client seeds it
  // with the same fixed client id, so the same insert from two tabs is one insert.
  useEffect(() => {
    if (legacy && ytext.length === 0 && client.yEmpty(id)) {
      const seed = new Y.Doc();
      seed.clientID = 1;
      seed.getText('t').insert(0, legacy);
      Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(seed));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // a pending mirror write would still carry the text of the replaced doc
    if (mirror.current) clearTimeout(mirror.current);
    mirror.current = null;
  }, [ydoc]);

  useEffect(() => {
    const h = (e: Y.YTextEvent, tr: Y.Transaction) => {
      const el = ref.current;
      if (tr.origin !== INPUT && el && document.activeElement === el) {
        caret.current = [mapIndex(e.delta, el.selectionStart), mapIndex(e.delta, el.selectionEnd)];
      }
      setValue(ytext.toString());
    };
    ytext.observe(h);
    setValue(ytext.toString());
    return () => ytext.unobserve(h);
  }, [ytext]);

  useLayoutEffect(() => {
    if (caret.current && ref.current) ref.current.setSelectionRange(caret.current[0], caret.current[1]);
    caret.current = null;
  }, [value]);

  // The plain `text` field follows the rich text a moment after typing stops, so
  // version diffs and old clients still see something readable.
  const mirrorNow = () => {
    if (mirror.current) clearTimeout(mirror.current);
    mirror.current = null;
    client.update(id, { text: ytext.toString() });
    client.flush();
  };

  return (
    <textarea
      ref={ref}
      rows={rows}
      aria-label={label}
      className="nodrag nowheel"
      value={value}
      onChange={(e) => {
        ydoc.transact(() => applyDiff(ytext, e.target.value), INPUT);
        if (mirror.current) clearTimeout(mirror.current);
        mirror.current = setTimeout(mirrorNow, 1000);
      }}
      onBlur={() => mirror.current && mirrorNow()}
    />
  );
};
