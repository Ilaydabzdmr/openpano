import { useState } from 'react';
import { httpBase } from '../config';
import { blobUrl } from '../sync/blobs';
import { useBoardId, useClient } from './context';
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

export const Link = ({ id, fields }: { id: string; fields: Fields }) => {
  const url = str(fields.url);
  const href = safeUrl(url);
  return (
    <div className="kind link">
      <Text id={id} fields={fields} name="title" label="Link title" className="title" />
      <Text id={id} fields={fields} name="url" label="Link address" className="url" />
      <Text id={id} fields={fields} name="description" label="Link description" multiline />
      {href && (
        <a className="nodrag open" href={href} target="_blank" rel="noopener noreferrer" data-testid="link-open">
          Open
        </a>
      )}
    </div>
  );
};

const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export const Swatch = ({ id, fields }: { id: string; fields: Fields }) => {
  const client = useClient();
  const value = hex.test(str(fields.value)) ? str(fields.value) : '#cccccc';
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? value;
  return (
    <div className="kind swatch">
      <div className="chip" style={{ background: value }} />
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
  return (
    <div className={`kind comment ${resolved ? 'resolved' : ''}`}>
      <div className="by">{str(fields.author) || 'Someone'}</div>
      <Text id={id} fields={fields} name="text" label="Comment text" multiline />
      <label className="nodrag">
        <input type="checkbox" checked={resolved} onChange={() => client.setFields(id, { resolved: !resolved })} /> Resolved
      </label>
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
        <a className="nodrag" href={src} download={name || 'file'} data-testid="file-download">
          {name || 'Download file'}
        </a>
      )}
      <Text id={id} fields={fields} name="title" label="Caption" className="title" />
    </div>
  );
};
