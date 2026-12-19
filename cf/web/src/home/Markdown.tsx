// Küçük, güvenli Markdown önizlemesi. HTML dizgesi üretmez: her şey React öğesi/metin düğümüdür, bu yüzden
// ham HTML ve <script> yalnız yazı olarak görünür. Bağlantılarda yalnız http(s)/mailto izinlidir; görseller yazıya düşer.
import { Fragment, type ReactNode } from 'react';

const safeHref = (u: string) => (/^(https?:\/\/|mailto:)/i.test(u.trim()) ? u.trim() : null);

const inline = (s: string): ReactNode[] => {
  const out: ReactNode[] = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|!?\[([^\]]*)\]\(([^)\s]*)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    if (m[1] !== undefined) out.push(<code key={k++}>{m[1]}</code>);
    else if (m[2] !== undefined) out.push(<strong key={k++}>{m[2]}</strong>);
    else if (m[3] !== undefined) out.push(<em key={k++}>{m[3]}</em>);
    else if (m[0].startsWith('!')) out.push(`[görsel: ${m[4] || m[5]}]`);
    else {
      const href = safeHref(m[5] ?? '');
      out.push(
        href ? (
          <a key={k++} href={href} rel="noopener noreferrer nofollow" target="_blank">
            {m[4] || href}
          </a>
        ) : (
          m[4]
        ),
      );
    }
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
};

export const Markdown = ({ text }: { text: string }) => {
  const lines = text.split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const l = lines[i]!;
    if (l.startsWith('```')) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith('```')) code.push(lines[i++]!);
      i++;
      blocks.push(<pre key={k++}>{code.join('\n')}</pre>);
    } else if (/^#{1,4}\s/.test(l)) {
      const n = l.match(/^#+/)![0].length;
      const Tag = `h${n + 1}` as 'h2';
      blocks.push(<Tag key={k++}>{inline(l.replace(/^#+\s+/, ''))}</Tag>);
      i++;
    } else if (/^\s*[-*]\s+/.test(l)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i]!)) items.push(lines[i++]!.replace(/^\s*[-*]\s+/, ''));
      blocks.push(
        <ul key={k++}>
          {items.map((t, j) => (
            <li key={j}>{inline(t)}</li>
          ))}
        </ul>,
      );
    } else if (/^>\s?/.test(l)) {
      const q: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!)) q.push(lines[i++]!.replace(/^>\s?/, ''));
      blocks.push(<blockquote key={k++}>{inline(q.join(' '))}</blockquote>);
    } else if (!l.trim()) {
      i++;
    } else {
      const p: string[] = [];
      while (i < lines.length && lines[i]!.trim() && !/^(```|#{1,4}\s|\s*[-*]\s+|>)/.test(lines[i]!)) p.push(lines[i++]!);
      blocks.push(<p key={k++}>{inline(p.join(' '))}</p>);
    }
  }
  return <Fragment>{blocks}</Fragment>;
};
