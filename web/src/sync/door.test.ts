import { describe, expect, it } from 'vitest';
import { BoardClient } from './client';
import { FakeSocket } from './fake';

const setup = () => {
  const sock = new FakeSocket();
  const client = new BoardClient({ url: 'ws://x', clientId: 'c1', name: 'x', socketFactory: () => sock });
  client.connect();
  sock.open();
  const say = (m: object) => {
    sock.down.push(JSON.stringify(m));
    sock.deliverDown();
  };
  const sent = () => sock.up.map((s) => JSON.parse(s) as { t: string; user?: string });
  return { client, sock, say, sent };
};

describe('door', () => {
  it('follows the server through closed, waiting, rejected and open', () => {
    const { client, say, sent } = setup();
    expect(client.door).toBe('connecting');
    say({ t: 'door', state: 'closed', owner: 'ada' });
    expect(client.door).toBe('closed');
    expect(client.doorOwner).toBe('ada');
    client.knock();
    expect(sent().at(-1)).toEqual({ t: 'knock' });
    say({ t: 'door', state: 'waiting', owner: 'ada' });
    expect(client.door).toBe('waiting');
    say({ t: 'door', state: 'rejected', owner: 'ada' });
    expect(client.door).toBe('rejected');
    say({ t: 'door', state: 'closed', owner: 'ada', limited: 12 });
    expect(client.doorLimited).toBe(12);
    say({ t: 'door', state: 'open', owner: 'ada' });
    expect(client.door).toBe('open');
  });

  it('a direct entry (no door frame) opens with the first sync and learns its role', () => {
    const { client, say } = setup();
    say({ t: 'sync', v: 1, mode: 'snapshot', seq: 0, you: 'c1', state: { cards: {}, edges: {}, clients: {}, seq: 0 } });
    expect(client.door).toBe('open');
    say({ t: 'role', role: 'owner', user: 'u1' });
    expect(client.canManage).toBe(true);
    expect(client.userId).toBe('u1');
  });

  it('only owner and admin manage; the inbox list and answers go through', () => {
    const { client, say, sent } = setup();
    say({ t: 'role', role: 'member', user: 'u2' });
    expect(client.canManage).toBe(false);
    say({ t: 'role', role: 'admin', user: 'u2' });
    say({ t: 'knocks', list: [{ id: 'u9', name: 'bo', at: 1 }] });
    expect(client.knocks).toHaveLength(1);
    client.admit('u9');
    client.deny('u9');
    expect(sent().slice(-2)).toEqual([{ t: 'admit', user: 'u9' }, { t: 'deny', user: 'u9' }]);
  });

  it('sends work queued while the door was shut once it opens', () => {
    const { client, sock, say } = setup();
    say({ t: 'door', state: 'closed' });
    client.createCard('note', { text: 'q', pos: { x: 0, y: 0 } });
    const before = sock.up.filter((s) => s.includes('"txn"')).length;
    say({ t: 'door', state: 'open' });
    expect(sock.up.filter((s) => s.includes('"txn"')).length).toBe(before + 1);
  });
});
