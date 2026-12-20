// Proje dosya gezgini: sol listede klasör/dosya, sağda içerik. İçerik her zaman React metin düğümü olarak basılır
// (innerHTML yok); .svg/.html de kaynak olarak görünür, hiçbir zaman sayfa ya da <img> olarak çalışmaz.
import { useCallback, useEffect, useRef, useState } from 'react';

import { isMarkdown, langOf, MAX_INLINE, PROJECT_QUOTA } from '../../../shared/filetypes';
import { ApiError, fileRemove, fileText, fileTree, fileUpload, rawUrl, saveFiles, type FileEntry, type FileTree } from './api';
import { FileIcon, FolderIcon, TrashIcon } from './FileIcons';
import { Markdown } from './Markdown';
import styles from './FileExplorer.module.css';

const SHOW_LINES = 3000;
const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const STATUS = { new: 'new', modified: 'changed', deleted: 'deleted' } as const;

const uploadMessage = (e: unknown): string => {
  if (!(e instanceof ApiError)) return 'Upload failed.';
  const d = (e as ApiError & { detail?: string }).detail;
  if (e.code === 'binary_disabled') return d ?? 'Binary file upload is turned off in this setup.';
  if (e.code === 'too_large') return `Text and code files can be at most ${kb(MAX_INLINE)}.`;
  if (e.code === 'quota') return 'The project file quota is full.';
  if (e.code === 'type_mismatch') return 'The file content does not match its extension.';
  if (e.code === 'unsupported_type') return 'This file type is not supported.';
  return d ?? `Upload failed (${e.status}).`;
};

export const FileExplorer = ({ projectId, canWrite }: { projectId: string; canWrite: boolean }) => {
  const [dir, setDir] = useState('');
  const [tree, setTree] = useState<FileTree | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState<FileEntry | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [all, setAll] = useState(false);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [composing, setComposing] = useState(false);
  const [newPath, setNewPath] = useState('');
  const [newBody, setNewBody] = useState('');
  const [confirming, setConfirming] = useState<string | null>(null);
  const pick = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    fileTree(projectId, dir).then(
      (t) => {
        setTree(t);
        setErr('');
      },
      (e) => (e instanceof ApiError && e.status === 404 && dir ? setDir('') : setErr('Files could not be loaded.')),
    );
  }, [projectId, dir]);
  useEffect(load, [load]);

  useEffect(() => {
    setText(null);
    setAll(false);
    setPreview(false);
    if (open?.hash) fileText(projectId, open.hash).then(setText, () => setText('(content could not be read)'));
  }, [open, projectId]);

  const crumbs = dir ? dir.split('/') : [];
  const statusOf = (path: string) => tree?.changes.find((c) => c.path === path)?.status;
  const deleted = (tree?.changes ?? []).filter((c) => c.status === 'deleted' && c.path.startsWith(dir ? `${dir}/` : ''));
  const dirty = (tree?.changes.length ?? 0) > 0;

  const upload = async (path: string, body: Blob | string) => {
    setBusy(true);
    setMsg('');
    try {
      const r = await fileUpload(projectId, path, body);
      setMsg(r.deduped ? `${path} uploaded (the same content was already stored).` : `${path} uploaded.`);
      load();
    } catch (e) {
      setMsg(uploadMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const onFiles = async (files: FileList | null) => {
    for (const f of Array.from(files ?? [])) await upload(dir ? `${dir}/${f.name}` : f.name, f);
  };
  const commit = async () => {
    setBusy(true);
    try {
      await saveFiles(projectId, `Files: ${tree?.changes.length ?? 0} changes`);
      setMsg('Board and files saved together.');
      load();
    } catch {
      setMsg('Could not save.');
    } finally {
      setBusy(false);
    }
  };
  const remove = async (e: FileEntry) => {
    setConfirming(null);
    await fileRemove(projectId, e.path).catch(() => setMsg('Could not delete.'));
    if (open?.path === e.path) setOpen(null);
    load();
  };

  const lines = text === null ? [] : text.split('\n');
  const shown = all ? lines : lines.slice(0, SHOW_LINES);
  const pct = tree ? Math.min(100, (tree.usage / PROJECT_QUOTA) * 100) : 0;

  return (
    <section aria-labelledby="files-h" className={styles.root} data-testid="file-explorer">
      <div className={styles.bar}>
        <h2 id="files-h" className={styles.title}>
          Files
        </h2>
        <nav aria-label="Folder path" className={styles.crumbs}>
          <button type="button" onClick={() => setDir('')} className={styles.crumb}>
            root
          </button>
          {crumbs.map((c, i) => (
            <span key={i}>
              <span aria-hidden="true"> / </span>
              <button type="button" onClick={() => setDir(crumbs.slice(0, i + 1).join('/'))} className={styles.crumb}>
                {c}
              </button>
            </span>
          ))}
        </nav>
        <span className={`${styles.quota} ${pct >= 95 ? styles.qFull : pct >= 80 ? styles.qHigh : ''}`} title="Total file size, including past versions" data-testid="quota">
          <span className={styles.qText}>
            <strong>{kb(tree?.usage ?? 0)}</strong> / {kb(PROJECT_QUOTA)} used
          </span>
          <span className={styles.meter} role="progressbar" aria-label="File quota" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
            <span style={{ width: `${Math.max(pct, tree?.usage ? 2 : 0)}%` }} />
          </span>
        </span>
        {canWrite ? (
          <div className={styles.actions}>
            <input ref={pick} type="file" multiple hidden data-testid="file-input" onChange={(e) => void onFiles(e.target.files).then(() => (e.target.value = ''))} />
            <button type="button" className={styles.btn} disabled={busy} onClick={() => pick.current?.click()}>
              Upload
            </button>
            <button type="button" className={styles.btn} disabled={busy} onClick={() => setComposing(!composing)}>
              New file
            </button>
            <button type="button" className={styles.btnPrimary} disabled={busy || !dirty} onClick={() => void commit()} data-testid="files-commit">
              Save version{dirty ? ` (${tree?.changes.length})` : ''}
            </button>
          </div>
        ) : null}
      </div>

      <p role="status" className={styles.status}>
        {msg}
      </p>

      {composing ? (
        <form
          className={styles.compose}
          onSubmit={(e) => {
            e.preventDefault();
            void upload(dir ? `${dir}/${newPath}` : newPath, newBody).then(() => {
              setComposing(false);
              setNewPath('');
              setNewBody('');
            });
          }}
        >
          <label>
            File path
            <input value={newPath} onChange={(e) => setNewPath(e.target.value)} placeholder="notes/plan.md" required />
          </label>
          <label>
            Content
            <textarea value={newBody} onChange={(e) => setNewBody(e.target.value)} rows={6} spellCheck={false} />
          </label>
          <button type="submit" className={styles.btnPrimary} disabled={busy || !newPath}>
            Add
          </button>
        </form>
      ) : null}

      {err ? (
        <p role="alert" className={styles.empty}>
          {err}
        </p>
      ) : !tree ? (
        <p className={styles.empty}>Loading</p>
      ) : (
        <div className={styles.panes}>
          <ul className={styles.list} aria-label="File list">
            {tree.entries.length === 0 && deleted.length === 0 ? (
              <li className={styles.empty}>{tree.count === 0 ? 'This project has no files yet.' : 'This folder is empty.'}</li>
            ) : null}
            {tree.entries.map((e) => {
              const st = e.kind === 'blob' ? statusOf(e.path) : undefined;
              const asking = confirming === e.path;
              return (
                <li key={e.path} className={`${styles.row} ${open?.path === e.path ? styles.active : ''}`}>
                  <button type="button" className={styles.rowMain} onClick={() => (e.kind === 'tree' ? setDir(e.path) : setOpen(e))} data-testid="file-row">
                    {e.kind === 'tree' ? <FolderIcon /> : <FileIcon name={e.name} />}
                    <span className={styles.name}>{e.name}{e.kind === 'tree' ? '/' : ''}</span>
                    {st ? <span className={`${styles.tag} ${styles[st]}`}>{STATUS[st]}</span> : null}
                    <span className={styles.size}>{e.kind === 'tree' ? `${e.count} ${e.count === 1 ? 'file' : 'files'}` : kb(e.size ?? 0)}</span>
                  </button>
                  {canWrite && e.kind === 'blob' ? (
                    asking ? (
                      <span className={styles.confirm} role="group" aria-label={`Delete ${e.name}?`}>
                        <button type="button" className={styles.confirmYes} onClick={() => void remove(e)} autoFocus>
                          Delete
                        </button>
                        <button type="button" className={styles.confirmNo} onClick={() => setConfirming(null)}>
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button type="button" className={styles.del} aria-label={`Delete file ${e.name}`} onClick={() => setConfirming(e.path)}>
                        <TrashIcon />
                      </button>
                    )
                  ) : null}
                </li>
              );
            })}
            {deleted.map((c) => (
              <li key={c.path} className={styles.row}>
                <span className={styles.rowMain}>
                  <FileIcon name={c.path.split('/').pop() ?? ''} />
                  <span className={`${styles.name} ${styles.gone}`}>{c.path.split('/').pop()}</span>
                  <span className={`${styles.tag} ${styles.deleted}`}>deleted</span>
                </span>
              </li>
            ))}
          </ul>

          <div className={styles.viewer} data-testid="file-viewer">
            {!open ? (
              <p className={styles.empty}>Select a file.</p>
            ) : (
              <>
                <div className={styles.vbar}>
                  <strong className={styles.vname}>{open.path}</strong>
                  <span className={styles.size}>
                    {langOf(open.path)} · {kb(open.size ?? 0)}
                  </span>
                  {isMarkdown(open.path) ? (
                    <button type="button" className={styles.btn} onClick={() => setPreview(!preview)} aria-pressed={preview}>
                      {preview ? 'Source' : 'Preview'}
                    </button>
                  ) : null}
                  {open.hash ? (
                    <a className={styles.btn} href={rawUrl(projectId, open.hash, open.name)} download={open.name}>
                      Download
                    </a>
                  ) : null}
                </div>
                {text === null ? (
                  <p className={styles.empty}>Loading</p>
                ) : preview ? (
                  <div className={styles.md} data-testid="md-preview">
                    <Markdown text={text} />
                  </div>
                ) : (
                  <pre className={styles.code} tabIndex={0} data-testid="file-text">
                    {shown.map((l, i) => (
                      <div key={i} className={styles.line}>
                        <span className={styles.no} aria-hidden="true">
                          {i + 1}
                        </span>
                        <span>{l || ' '}</span>
                      </div>
                    ))}
                    {!all && lines.length > SHOW_LINES ? (
                      <button type="button" className={styles.btn} onClick={() => setAll(true)}>
                        Show remaining {lines.length - SHOW_LINES} lines
                      </button>
                    ) : null}
                  </pre>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
