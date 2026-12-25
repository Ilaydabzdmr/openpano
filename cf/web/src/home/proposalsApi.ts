import type { Conflict, DiffEntry } from '../../../shared/content';
import type { Anchor, Hunk } from '../../../shared/differ';
import { authedFetch } from '../auth';

/* Öneri (proposal) çağrıları: worker/projects.ts altındaki /api/p/:id/proposals rotaları. */

export type PState = 'open' | 'merged' | 'closed';
export type Proposal = { id: number; title: string; body: string; branch: string; authorId: string; authorName: string; state: PState; created: number; updated: number; mergedBy?: string | null; mergedAt?: number | null; closeReason?: string | null };
export type ProposalRow = Proposal & { head: string | null; comments: number };
export type Review = { id: number; reviewerId: string; reviewerName: string; state: 'approved' | 'changes_requested'; head: string; body: string; at: number };
export type Comment = { id: number; authorId: string; authorName: string; anchor: Anchor | null; body: string; head: string; at: number };
export type Verdict = { ok: true } | { ok: false; status: number; code: string; error: string };
export type ProposalView = {
  proposal: Proposal;
  head: string | null;
  reviews: Review[];
  latest: { reviewerId: string; reviewerName: string; state: Review['state']; current: boolean }[];
  comments: Comment[];
  policy: { protectMain: boolean; editorSelfMerge: boolean };
  can: { comment: boolean; review: boolean; merge: Verdict; close: boolean; reopen: boolean };
};
export type DiffFile = {
  path: string;
  status: 'new' | 'modified' | 'deleted';
  differ: string;
  result: { kind: 'text'; hunks: Hunk[]; added: number; removed: number; truncated: boolean } | { kind: 'board'; entries: DiffEntry[]; truncated: boolean } | { kind: 'binary'; aSize: number; bSize: number; changed: boolean } | { kind: string };
};
export type ProposalDiff = { base: string | null; head: string | null; files: DiffFile[]; truncated: boolean; branchGone?: boolean };
export type Picks = { picks: { kind: 'card' | 'edge'; id: string; field?: string; side: 'ours' | 'theirs' }[]; filePicks: Record<string, 'ours' | 'theirs'> };
export type Result<T> = { ok: true; data: T } | { ok: false; status: number; code: string; error: string; conflicts?: Conflict[]; fileConflicts?: string[] };

const call = async <T,>(path: string, method = 'GET', body?: unknown): Promise<Result<T>> => {
  const headers = new Headers();
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  const res = await authedFetch(`/api/p/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.ok) return { ok: true, data: data as T };
  return { ok: false, status: res.status, code: String(data?.code ?? ''), error: String(data?.error ?? `Error ${res.status}`), conflicts: data?.conflicts as Conflict[] | undefined, fileConflicts: data?.fileConflicts as string[] | undefined };
};

const base = (pid: string) => `${encodeURIComponent(pid)}/proposals`;
export const listProposals = (pid: string, state?: PState) => call<{ proposals: ProposalRow[] }>(`${base(pid)}${state ? `?state=${state}` : ''}`);
export const openProposal = (pid: string, b: { title: string; body: string; branch: string }) => call<Proposal>(base(pid), 'POST', b);
export const getProposal = (pid: string, n: number) => call<ProposalView>(`${base(pid)}/${n}`);
export const proposalDiff = (pid: string, n: number) => call<ProposalDiff>(`${base(pid)}/${n}/diff`);
export const commentOn = (pid: string, n: number, anchor: Anchor | null, body: string) => call<Comment>(`${base(pid)}/${n}/comments`, 'POST', { anchor, body });
export const reviewOn = (pid: string, n: number, state: Review['state'], head: string, body: string) => call<Review>(`${base(pid)}/${n}/reviews`, 'POST', { state, head, body });
export const setProposalState = (pid: string, n: number, action: 'close' | 'reopen', reason?: string) => call<Proposal>(`${base(pid)}/${n}/${action}`, 'POST', reason ? { reason } : {});
export const mergeProposal = (pid: string, n: number, head: string, p?: Picks) => call<{ applied: boolean; hash?: string }>(`${base(pid)}/${n}/merge`, 'POST', { head, ...(p ?? {}) });
export const branchesOf = async (pid: string): Promise<string[]> => {
  const res = await authedFetch(`/api/boards/${encodeURIComponent(pid)}/vc/branches`);
  if (!res.ok) return [];
  return ((await res.json()) as { name: string }[]).map((b) => b.name).filter((n) => n !== 'main');
};
