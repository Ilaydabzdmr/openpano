import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardClient } from './client';
import { cardAlive, viewOf } from './doc';
import { FakeServer, type FakeSocket } from './fake';
import { VcError } from './types';

beforeEach(() => void vi.useFakeTimers({ now: 1_800_000_000_000 }));
afterEach(() => void vi.useRealTimers());

const make = () => {
  const server = new FakeServer();
  let sock!: FakeSocket;
  const client = new BoardClient({ url: 'ws://x', clientId: 'A', name: 'A', socketFactory: () => (sock = server.connect()) });
  client.connect();
  sock.open();
  server.deliverUp(sock); // hello
  sock.deliverDown(); // sync
  return { client, server, sock };
};

const lastVc = (sock: FakeSocket) => JSON.parse(sock.up[sock.up.length - 1]) as { t: string; rid: string; cmd: string; args: unknown };
const answer = (sock: FakeSocket, m: unknown) => {
  sock.down.push(JSON.stringify(m));
  sock.deliverDown();
};

describe('version commands', () => {
  it('sends a vc request and resolves with the server data', async () => {
    const { client, sock } = make();
    const p = client.vc<{ hash: string }>('commit', { message: 'ilk' });
    const req = lastVc(sock);
    expect(req).toMatchObject({ t: 'vc', cmd: 'commit', args: { message: 'ilk' } });
    answer(sock, { t: 'vc.ok', rid: req.rid, data: { hash: 'abc' } });
    await expect(p).resolves.toEqual({ hash: 'abc' });
  });

  it('turns vc.err into a VcError with the protocol code', async () => {
    const { client, sock } = make();
    const p = client.vc('commit', { expect: 'old' });
    answer(sock, { t: 'vc.err', rid: lastVc(sock).rid, code: 'ref_moved', reason: 'branch moved' });
    await expect(p).rejects.toMatchObject({ code: 'ref_moved', message: 'branch moved' });
    await expect(p).rejects.toBeInstanceOf(VcError);
  });

  it('keeps answers apart by rid', async () => {
    const { client, sock } = make();
    const p1 = client.vc('log');
    const r1 = lastVc(sock).rid;
    const p2 = client.vc('branch.list');
    const r2 = lastVc(sock).rid;
    answer(sock, { t: 'vc.ok', rid: r2, data: ['second'] });
    answer(sock, { t: 'vc.ok', rid: r1, data: ['first'] });
    expect(await p1).toEqual(['first']);
    expect(await p2).toEqual(['second']);
  });

  it('fails waiting requests when the connection drops, and when offline', async () => {
    const { client, sock } = make();
    const p = client.vc('log');
    sock.close();
    await expect(p).rejects.toMatchObject({ code: 'offline' });
    await expect(client.vc('log')).rejects.toMatchObject({ code: 'offline' });
  });

  it('times out when the server never answers', async () => {
    const { client } = make();
    const p = client.vc('log', {}, 1000);
    const seen = expect(p).rejects.toMatchObject({ code: 'timeout' });
    await vi.advanceTimersByTimeAsync(1001);
    await seen;
  });

  it('reads the vc capability from the sync message', () => {
    const { client } = make();
    expect(client.canVersion).toBe(false); // the fake server announces nothing
    const server = new FakeServer();
    let sock!: FakeSocket;
    const c2 = new BoardClient({ url: 'ws://x', clientId: 'B', name: 'B', socketFactory: () => (sock = server.connect()) });
    c2.connect();
    sock.open();
    server.deliverUp(sock);
    sock.down[0] = JSON.stringify({ ...JSON.parse(sock.down[0]), caps: ['vc'] });
    sock.deliverDown();
    expect(c2.canVersion).toBe(true);
  });
});

describe('server-made restore ops', () => {
  it('brings a deleted card back with its old id when a revert commit arrives', () => {
    const { client, sock, server } = make();
    const id = client.createCard('note', { text: 'one' });
    client.deleteCard(id);
    while (sock.up.length || sock.down.length) {
      if (sock.up.length) server.deliverUp(sock);
      if (sock.down.length) sock.deliverDown();
    }
    expect(cardAlive(client.getView(), id)).toBe(false);

    const seq = client.getConfirmed().seq + 1;
    answer(sock, {
      t: 'commit',
      commit: { seq, client: '$server', cs: 0, at: 1, ops: [{ type: 'card.restore', id, fields: { text: 'one', note: null }, stamp: { w: 1_800_000_000_999, c: 0, n: '$server' } }] },
    });
    expect(cardAlive(client.getView(), id)).toBe(true);
    expect(viewOf(client.getView()).cards[id]).toEqual({ kind: 'note', fields: { text: 'one' } });
  });
});

describe('version events', () => {
  it('hands pushed vc.event frames to subscribers until they unsubscribe', () => {
    const { client, sock } = make();
    const seen: string[] = [];
    const off = client.onVcEvent((e) => seen.push(`${e.kind}:${e.branch}`));
    answer(sock, { t: 'vc.event', board: 'b', kind: 'commit', branch: 'main', head: 'h1' });
    answer(sock, { t: 'vc.event', board: 'b', kind: 'branch', branch: 'dal', head: 'h1' });
    off();
    answer(sock, { t: 'vc.event', board: 'b', kind: 'commit', branch: 'main', head: 'h2' });
    expect(seen).toEqual(['commit:main', 'branch:dal']);
  });

  it('tells subscribers to resync when the connection syncs again', () => {
    const server = new FakeServer();
    let sock!: FakeSocket;
    const client = new BoardClient({ url: 'ws://x', clientId: 'A', name: 'A', socketFactory: () => (sock = server.connect()) });
    client.connect();
    sock.open();
    server.deliverUp(sock);
    sock.deliverDown();
    const kinds: string[] = [];
    client.onVcEvent((e) => kinds.push(e.kind));
    // a reconnect delivers a fresh sync; events may have been missed meanwhile
    server.conns[0].close();
    vi.advanceTimersByTime(10_000);
    sock.open();
    server.deliverUp(sock);
    sock.deliverDown();
    expect(kinds).toContain('resync');
  });

  it('sends merge picks as given', async () => {
    const { client, sock } = make();
    const picks = [{ kind: 'card' as const, id: 'c1', field: 'text', side: 'theirs' as const }];
    const p = client.vc('merge', { from: 'dal', picks });
    const req = lastVc(sock);
    expect(req.args).toEqual({ from: 'dal', picks });
    answer(sock, { t: 'vc.ok', rid: req.rid, data: { merged: true, ops: 1 } });
    await expect(p).resolves.toMatchObject({ merged: true });
  });
});
