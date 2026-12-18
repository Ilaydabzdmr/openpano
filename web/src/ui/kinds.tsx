import { useState } from 'react';
import { httpBase } from '../config';
import { blobUrl } from '../sync/blobs';
import { colorFor, useBoardId, useClient } from './context';
import { TextField } from './TextField';

type Fields = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** One text field of a card, saved on every keystroke and sent on blur. */
const Text = ({ id, fields, name, label, multiline, className }: { id: string; fields: Fields; name: string; label: string; multiline?: boolean; className?: string }) => {
  const client = useClient();
  return <TextField label={label} multiline={multiline} className={className} value={str(fields[name])} onChange={(v) => client.update(id, { [name]: v })} onBlur={() => client.flush()} />;
};

/** The address is only shown as a link when it is http(s); the server never fetches it. */
const safeUrl = (u: string) => (/^https?:\/\/[^\s]+$/i.test(u) ? u : '');

const hostOf = (u: string) => {
  try {
    return new URL(u).host.replace(/^www\./, '');
  } catch {
    return '';
  }
};

export const Link = ({ id, fields }: { id: string; fields: Fields }) => {
  const url = str(fields.url);
  const href = safeUrl(url);
  // The preview picture is only what the user gave: the server never opens the address.
  const image = safeUrl(str(fields.image));
  const site = str(fields.site) || hostOf(href);
  return (
    <div className="kind link">
      {image && <img className="link-image" data-testid="link-image" src={image} alt="" draggable={false} referrerPolicy="no-referrer" />}
      {site && <div className="link-site" data-testid="link-site">{site}</div>}
      <Text id={id} fields={fields} name="title" label="Link title" className="title link-title" />
      <Text id={id} fields={fields} name="url" label="Link address" className="url" />
      <Text id={id} fields={fields} name="description" label="Link description" multiline />
      <Text id={id} fields={fields} name="image" label="Link preview image address" className="url" />
      <Text id={id} fields={fields} name="site" label="Link site name" className="url" />
      {href && (
        <a className="nodrag open" href={href} target="_blank" rel="noopener noreferrer" data-testid="link-open">
          Open
        </a>
      )}
    </div>
  );
};

/** Dark enough that the label on top should be white. Short forms (#abc) are widened first. */
const isDark = (v: string) => {
  const h = v.slice(1);
  const full = h.length <= 4 ? [...h].map((c) => c + c).join('') : h;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b < 140;
};

const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export const Swatch = ({ id, fields }: { id: string; fields: Fields }) => {
  const client = useClient();
  const value = hex.test(str(fields.value)) ? str(fields.value) : '#cccccc';
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? value;
  return (
    <div className="kind swatch">
      <div className="chip" style={{ background: value, color: isDark(value) ? '#fff' : '#1E1E1E' }} data-testid="swatch-face">{value.toUpperCase()}</div>
      <Text id={id} fields={fields} name="title" label="Swatch name" className="title" />
      <input
        className="nodrag"
        aria-label="Swatch color"
        value={shown}
        maxLength={9}
        onFocus={() => setDraft(value)}
        onChange={(e) => {
          setDraft(e.target.value);
          if (hex.test(e.target.value)) client.update(id, { value: e.target.value });
        }}
        onBlur={() => {
          setDraft(null);
          client.flush();
        }}
      />
    </div>
  );
};

export const BoardLink = ({ id, fields }: { id: string; fields: Fields }) => {
  const client = useClient();
  const target = str(fields.board);
  const name = new URLSearchParams(location.search).get('name') ?? '';
  const href = target ? `?${new URLSearchParams({ board: target, name })}` : '';
  return (
    <div className="kind boardlink">
      <Text id={id} fields={fields} name="title" label="Board link title" className="title" />
      <input
        className="nodrag"
        aria-label="Target board"
        placeholder="board id"
        defaultValue={target}
        maxLength={64}
        onBlur={(e) => {
          const v = e.target.value.replace(/[^A-Za-z0-9_-]/g, '');
          e.target.value = v;
          if (v !== target) client.setFields(id, { board: v });
        }}
      />
      {href && (
        <a className="nodrag open" href={href} data-testid="board-open">
          Open board
        </a>
      )}
    </div>
  );
};

export const Comment = ({ id, fields }: { id: string; fields: Fields }) => {
  const client = useClient();
  const resolved = fields.resolved === true;
  const [menu, setMenu] = useState(false);
  const author = str(fields.author) || 'Someone';
  return (
    <div className={`kind comment ${resolved ? 'resolved' : ''}`}>
      <div className="comment-head">
        <span className="badge" data-testid="comment-badge" style={{ background: colorFor(author) }}>{author.trim().slice(0, 2).toUpperCase()}</span>
        <span className="by">{author}</span>
        <button className="nodrag menu-button" data-testid="comment-menu" aria-label="Comment menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>{'\u22ef'}</button>
        {menu && (
          <div className="comment-menu nodrag" role="menu">
            <button role="menuitem" onClick={() => { client.setFields(id, { resolved: !resolved }); setMenu(false); }}>{resolved ? 'Reopen' : 'Resolve'}</button>
            <button role="menuitem" onClick={() => client.deleteCard(id)}>Delete</button>
          </div>
        )}
      </div>
      <Text id={id} fields={fields} name="text" label="Comment text" multiline />
      {resolved && <div className="resolved-tag">Resolved</div>}
    </div>
  );
};

/** Image, audio, video and file cards: they show the stored file under `hash`. */
export const Media = ({ id, kind, fields }: { id: string; kind: string; fields: Fields }) => {
  const board = useBoardId();
  const hash = str(fields.hash);
  const src = hash ? blobUrl(httpBase(), board, hash) : '';
  const name = str(fields.name) || str(fields.title);
  return (
    <div className={`kind media ${kind}`}>
      {src && kind === 'image' && <img className="nodrag" src={src} alt={str(fields.alt) || name} draggable={false} />}
      {src && kind === 'audio' && <audio className="nodrag" src={src} controls />}
      {src && kind === 'video' && <video className="nodrag" src={src} controls />}
      {src && kind === 'file' && (
        <a className="nodrag file-card" href={src} download={name || 'file'} data-testid="file-download">
          <span className="file-icon" data-testid="file-icon">
            <svg width="24" height="28" viewBox="0 0 24 28" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"><path d="M4 2h11l5 5v19H4z" /><path d="M15 2v5h5" /></svg>
            <em>{(name.includes('.') ? name.split('.').pop()! : '').slice(0, 4).toUpperCase()}</em>
          </span>
          <span className="file-name">{name || 'Download file'}</span>
        </a>
      )}
      <Text id={id} fields={fields} name="title" label="Caption" className="title" />
    </div>
  );
};
