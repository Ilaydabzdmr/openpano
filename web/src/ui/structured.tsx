import { useState } from 'react';
import { createPortal } from 'react-dom';
import { randomId } from '../sync/client';
import { keyBetween } from '../sync/frac';
import { cellField, cellText, tableAxis } from '../sync/nest';
import { useClient } from './context';
import { TextField } from './TextField';
import { YNote } from './YNote';

type Fields = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Spreadsheet-style column names: A, B, ... Z, AA. */
const colName = (i: number): string => (i >= 26 ? colName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

/** The starting shape of a new table: 3 rows by 3 columns, as the fields a table card carries. */
export const newTableFields = (): Fields => {
  const f: Fields = { title: '' };
  let last = '';
  for (let i = 0; i < 3; i++) {
    last = keyBetween(last, '');
    f[`row.${randomId('r')}`] = last;
  }
  last = '';
  for (let i = 0; i < 3; i++) {
    last = keyBetween(last, '');
    f[`col.${randomId('c')}`] = last;
  }
  return f;
};

/**
 * A table. Every cell is its own field (cell.<row>.<col>), so two people editing
 * different cells both keep their edit; rows and columns are ordered by fractional
 * keys, so adding a row never rewrites the others.
 */
export const Table = ({ id, fields }: { id: string; fields: Fields }) => {
  const client = useClient();
  const rows = tableAxis(fields, 'row');
  const cols = tableAxis(fields, 'col');
  const [edit, setEdit] = useState<{ r: string; c: string; value: string } | null>(null);
  const keyOf = (name: string) => str(fields[name]);

  const commit = (move?: [number, number]) => {
    if (!edit) return;
    if (edit.value !== cellText(fields, edit.r, edit.c)) client.setFields(id, { [cellField(edit.r, edit.c)]: edit.value });
    const ri = rows.indexOf(edit.r) + (move?.[0] ?? 0);
    const ci = cols.indexOf(edit.c) + (move?.[1] ?? 0);
    if (move && rows[ri] && cols[ci]) setEdit({ r: rows[ri], c: cols[ci], value: cellText(fields, rows[ri], cols[ci]) });
    else setEdit(null);
  };
  const addRow = () => client.setFields(id, { [`row.${randomId('r')}`]: keyBetween(rows.length ? keyOf(`row.${rows[rows.length - 1]}`) : '', '') });
  const addCol = () => client.setFields(id, { [`col.${randomId('c')}`]: keyBetween(cols.length ? keyOf(`col.${cols[cols.length - 1]}`) : '', '') });

  return (
    <div className="kind table-body">
      <TextField label="Table title" className="title" value={str(fields.title)} onChange={(v) => client.update(id, { title: v })} onBlur={() => client.flush()} />
      <table>
        <thead>
          <tr>
            <th className="rownum" />
            {cols.map((c, i) => (
              <th key={c}>
                {colName(i)}
                {cols.length > 1 && (
                  <button className="nodrag x" aria-label={`Remove column ${colName(i)}`} onClick={() => client.setFields(id, { [`col.${c}`]: '' })}>
                    {'\u00d7'}
                  </button>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={r}>
              <td className="rownum">
                {ri + 1}
                {rows.length > 1 && (
                  <button className="nodrag x" aria-label={`Remove row ${ri + 1}`} onClick={() => client.setFields(id, { [`row.${r}`]: '' })}>
                    {'\u00d7'}
                  </button>
                )}
              </td>
              {cols.map((c, ci) => {
                const editing = edit?.r === r && edit.c === c;
                return (
                  <td
                    key={c}
                    className="nodrag"
                    data-testid={`cell-${ri}-${ci}`}
                    onClick={() => !editing && setEdit({ r, c, value: cellText(fields, r, c) })}
                  >
                    {editing ? (
                      <input
                        autoFocus
                        aria-label={`Cell ${colName(ci)}${ri + 1}`}
                        value={edit.value}
                        onChange={(e) => setEdit({ ...edit, value: e.target.value })}
                        onBlur={() => commit()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commit([1, 0]);
                          if (e.key === 'Tab') {
                            e.preventDefault();
                            commit([0, e.shiftKey ? -1 : 1]);
                          }
                          if (e.key === 'Escape') setEdit(null);
                        }}
                      />
                    ) : (
                      <span>{cellText(fields, r, c)}</span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="table-actions">
        <button className="nodrag" onClick={addRow}>+ Row</button>
        <button className="nodrag" onClick={addCol}>+ Column</button>
      </div>
    </div>
  );
};

/** A document: a card face with the title and the first lines; double-click opens the full text. */
export const Document = ({ id, fields }: { id: string; fields: Fields }) => {
  const client = useClient();
  const [open, setOpen] = useState(false);
  const text = str(fields.text);
  return (
    <div className="kind document-body" data-testid="document-card" onDoubleClick={() => setOpen(true)}>
      <span className="doc-icon" aria-hidden="true">{'\u2630'}</span>
      <div className="doc-text">
        <strong>{str(fields.title) || 'Untitled document'}</strong>
        <span>{text.slice(0, 120) || 'Double-click to open'}</span>
      </div>
      <button className="nodrag open" onClick={() => setOpen(true)}>Open</button>
      {open &&
        createPortal(
          <div className="doc-overlay" role="dialog" aria-label="Document" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
            <div className="doc-sheet">
              <TextField label="Document title" className="doc-title" value={str(fields.title)} onChange={(v) => client.update(id, { title: v })} onBlur={() => client.flush()} />
              {client.canYText ? (
                <YNote id={id} legacy={text} label="Document text" rows={18} />
              ) : (
                <TextField multiline label="Document text" className="doc-body" value={text} onChange={(v) => client.update(id, { text: v })} onBlur={() => client.flush()} />
              )}
              <button className="doc-close" onClick={() => { client.flush(); setOpen(false); }}>Close</button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * A map: a point, a zoom and a label. The server stores only these four numbers and a
 * string and never fetches tiles; the browser shows an OpenStreetMap embed.
 */
export const MapCard = ({ id, fields }: { id: string; fields: Fields }) => {
  const client = useClient();
  const lat = num(fields.lat);
  const lng = num(fields.lng);
  const zoom = Math.min(19, Math.max(0, num(fields.zoom) ?? 14));
  const [live, setLive] = useState(false);
  const [draft, setDraft] = useState({ lat: '', lng: '' });
  const apply = () => {
    const la = Number(draft.lat);
    const lo = Number(draft.lng);
    if (draft.lat.trim() && draft.lng.trim() && Math.abs(la) <= 90 && Math.abs(lo) <= 180) client.setFields(id, { lat: la, lng: lo, zoom: 14 });
  };
  if (lat === null || lng === null) {
    return (
      <div className="kind map-empty">
        <input aria-label="Latitude" placeholder="latitude, e.g. 41.01" value={draft.lat} onChange={(e) => setDraft({ ...draft, lat: e.target.value })} className="nodrag" />
        <input aria-label="Longitude" placeholder="longitude, e.g. 28.97" value={draft.lng} onChange={(e) => setDraft({ ...draft, lng: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && apply()} className="nodrag" />
        <button className="nodrag" onClick={apply}>Show on map</button>
      </div>
    );
  }
  const d = 0.02 * 2 ** (14 - zoom);
  const bbox = [lng - d, lat - d / 2, lng + d, lat + d / 2].map((n) => n.toFixed(5)).join(',');
  return (
    <div className={`kind map-card ${live ? 'live' : ''}`} data-testid="map-card" onDoubleClick={() => setLive((l) => !l)}>
      {!live && <span className="map-hint">Double-click to move around the map</span>}
      <iframe
        className={live ? 'nodrag nowheel' : undefined}
        tabIndex={live ? 0 : -1}
        title={str(fields.label) || 'Map'}
        loading="lazy"
        src={`https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${lat},${lng}`}
        sandbox="allow-scripts allow-same-origin"
      />
      <TextField label="Map label" className="map-label" value={str(fields.label)} onChange={(v) => client.update(id, { label: v })} onBlur={() => client.flush()} />
      <a className="nodrag open" href={`https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=${zoom}/${lat}/${lng}`} target="_blank" rel="noreferrer noopener">
        {lat.toFixed(4)}, {lng.toFixed(4)}
      </a>
    </div>
  );
};
