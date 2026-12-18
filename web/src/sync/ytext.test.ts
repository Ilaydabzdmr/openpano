import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardClient } from './client';
import { FakeServer, type FakeSocket } from './fake';
import { applyDiff, mapIndex } from '../ui/YNote';

beforeEach(() => void vi.useFakeTimers({ now: 1_800_000_000_000 }));
afterEach(() => void vi.useRealTimers());

const make = (server: FakeServer, id: string) => {
  const client = new BoardClient({ url: 'ws://x', clientId: id, name: id, socketFactory: () => server.connect() as FakeSocket });
  client.connect();
  return client;
};

const settle = (server: FakeServer) => {
  for (let i = 0; i < 1000; i++) {
    let moved = false;
    for (const c of server.conns) {
      if (c.readyState === 0) (c.open(), (moved = true));
      if (c.up.length) (server.deliverUp(c), (moved = true));
      if (c.down.length) (c.deliverDown(), (moved = true));
    }
    if (!moved) return;
  }
  throw new Error('did not settle');
};

describe('rich text (Yjs) through the server', () => {
  it('keeps both writers when two clients type in the same note at once', () => {
    const server = new FakeServer();
    server.caps = ['ytext'];
    const a = make(server, 'A');
    const b = make(server, 'B');
    settle(server);
    const id = a.createCard('note', {});
    settle(server);
    const ta = a.yDoc(id).getText('t');
    const tb = b.yDoc(id).getText('t');
    ta.insert(0, 'hello');
    settle(server);
    expect(tb.toString()).toBe('hello');
    // both type before seeing the other's edit
    ta.insert(0, 'AAA ');
    tb.insert(tb.length, ' BBB');
    settle(server);
    expect(ta.toString()).toBe(tb.toString());
    expect(ta.toString()).toContain('AAA');
    expect(ta.toString()).toContain('BBB');
    expect(ta.toString()).toContain('hello');
  });

  it('a client that joins later gets the text from the snapshot', () => {
    const server = new FakeServer();
    server.caps = ['ytext'];
    const a = make(server, 'A');
    settle(server);
    const id = a.createCard('note', {});
    settle(server);
    a.yDoc(id).getText('t').insert(0, 'first');
    a.yDoc(id).getText('t').insert(5, ' second');
    settle(server);
    const c = make(server, 'C');
    settle(server);
    expect(c.canYText).toBe(true);
    expect(c.yDoc(id).getText('t').toString()).toBe('first second');
  });
});

describe('card.yreset (revert and merge)', () => {
  const stamp = { w: 1_800_000_000_100, c: 0, n: '$server' };
  const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));

  it('replaces the doc, keeps working afterwards, and tells the editor', async () => {
    const Y = await import('yjs');
    const server = new FakeServer();
    server.caps = ['ytext'];
    const a = make(server, 'A');
    const b = make(server, 'B');
    settle(server);
    const id = a.createCard('note', {});
    settle(server);
    a.yDoc(id).getText('t').insert(0, 'old');
    settle(server);
    // the version we go back to: a different history with the text "kept"
    const v = new Y.Doc();
    v.getText('t').insert(0, 'kept');
    const list = [b64(Y.encodeStateAsUpdate(v))];
    expect(b.yDoc(id).getText('t').toString()).toBe('old');
    let resets = 0;
    a.onYReset(id, () => resets++);
    server.serverCommit([{ type: 'card.yreset', id, stamp, fields: { text: list } }]);
    settle(server);
    expect(resets).toBe(1);
    expect(a.yDoc(id).getText('t').toString()).toBe('kept');
    expect(b.yDoc(id).getText('t').toString()).toBe('kept');
    // typing after the reset reaches the other tab
    a.yDoc(id).getText('t').insert(4, '!');
    settle(server);
    expect(b.yDoc(id).getText('t').toString()).toBe('kept!');
    // a late joiner gets the replaced list
    const c = make(server, 'C');
    settle(server);
    expect(c.yDoc(id).getText('t').toString()).toBe('kept!');
  });

  it('a reconnect with a snapshot drops text that the server no longer has', async () => {
    const Y = await import('yjs');
    const server = new FakeServer(2); // tiny history: the reconnect needs a snapshot
    server.caps = ['ytext'];
    const a = make(server, 'A');
    settle(server);
    const id = a.createCard('note', {});
    settle(server);
    a.yDoc(id).getText('t').insert(0, 'old');
    settle(server);
    const v = new Y.Doc();
    v.getText('t').insert(0, 'kept');
    server.conns[0].close();
    server.serverCommit([{ type: 'card.yreset', id, stamp, fields: { text: [b64(Y.encodeStateAsUpdate(v))] } }]);
    server.serverCommit([{ type: 'card.set', id, stamp, fields: { x: 1 } }]);
    server.serverCommit([{ type: 'card.set', id, stamp, fields: { x: 2 } }]);
    vi.advanceTimersByTime(10_000); // reconnect timer
    settle(server);
    expect(a.yDoc(id).getText('t').toString()).toBe('kept');
  });
});

describe('textarea helpers', () => {
  it('applyDiff turns an edit into one delete and one insert', async () => {
    const Y = await import('yjs');
    const d = new Y.Doc();
    const t = d.getText('t');
    t.insert(0, 'hello world');
    applyDiff(t, 'hello brave world');
    expect(t.toString()).toBe('hello brave world');
    applyDiff(t, 'hello world');
    expect(t.toString()).toBe('hello world');
    applyDiff(t, '');
    expect(t.toString()).toBe('');
  });
  it('mapIndex moves the caret with remote edits', () => {
    expect(mapIndex([{ insert: 'ab' }], 3)).toBe(5); // inserted before the caret
    expect(mapIndex([{ retain: 5 }, { insert: 'ab' }], 3)).toBe(3); // after it
    expect(mapIndex([{ delete: 2 }], 3)).toBe(1);
    expect(mapIndex([{ retain: 1 }, { delete: 5 }], 3)).toBe(1);
  });
});
