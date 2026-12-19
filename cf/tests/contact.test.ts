import { describe, expect, it } from 'vitest';
import { handleContact, isOwner, parseContact, type Contact, type ContactRow, type Inbox } from '../worker/contact';
import { checkLimit, type Limiter } from '../worker/limits';

const good = { name: 'Ada', email: 'ada@example.com', subject: 'genel', message: 'Merhaba' };
const OWNER = 'sahip@example.test';

const memInbox = (): Inbox & { rows: ContactRow[] } => {
  const rows: ContactRow[] = [];
  return {
    rows,
    async add(c: Contact, userId) {
      rows.push({ ...c, id: rows.length + 1, at: 1, userId, read: false });
      return rows.length;
    },
    async list() {
      return rows;
    },
    async markRead(id, read) {
      const r = rows.find((x) => x.id === id);
      if (r) r.read = read;
      return !!r;
    },
    async remove(id) {
      const i = rows.findIndex((x) => x.id === id);
      if (i >= 0) rows.splice(i, 1);
      return i >= 0;
    },
  };
};
const post = (body: unknown) => new Request('https://x/api/contact', { method: 'POST', body: JSON.stringify(body) });
const noRate = async () => null;

describe('parseContact', () => {
  it('geçerli formu keser ve kabul eder', () => {
    expect(parseContact({ ...good, name: '  Ada ' })).toEqual({ kind: 'ok', contact: good });
  });
  it('ad isteğe bağlı', () => {
    expect(parseContact({ ...good, name: undefined }).kind).toBe('ok');
  });
  it('bozuk e-posta, konu, boş ve uzun mesajı reddeder', () => {
    expect(parseContact({ ...good, email: 'yok' }).kind).toBe('bad');
    expect(parseContact({ ...good, subject: 'baska' }).kind).toBe('bad');
    expect(parseContact({ ...good, message: '   ' }).kind).toBe('bad');
    expect(parseContact({ ...good, message: 'a'.repeat(2001) }).kind).toBe('bad');
    expect(parseContact({ ...good, message: 'a'.repeat(2000) }).kind).toBe('ok');
    expect(parseContact(null).kind).toBe('bad');
  });
  it('honeypot doluysa spam', () => {
    expect(parseContact({ ...good, website: 'http://x' }).kind).toBe('spam');
  });
});

describe('handleContact', () => {
  it('girişsiz gönderir; giriş varsa kimliği kaydeder', async () => {
    const inbox = memInbox();
    expect((await handleContact(post(good), {}, inbox, null, noRate)).status).toBe(200);
    expect((await handleContact(post(good), {}, inbox, { id: 'u1', email: null }, noRate)).status).toBe(200);
    expect(inbox.rows.map((r) => r.userId)).toEqual([null, 'u1']);
  });
  it('honeypot doluysa 200 verir ama kaydetmez', async () => {
    const inbox = memInbox();
    expect((await handleContact(post({ ...good, website: 'x' }), {}, inbox, null, noRate)).status).toBe(200);
    expect(inbox.rows).toHaveLength(0);
  });
  it('geçersiz girdide 400', async () => {
    expect((await handleContact(post({ ...good, email: 'x' }), {}, memInbox(), null, noRate)).status).toBe(400);
  });
  it('rate limit aşılınca 429 ve kayıt yok (IP başına 3)', async () => {
    const n = new Map<string, number>();
    const limiter: Limiter = { async limit({ key }) { n.set(key, (n.get(key) ?? 0) + 1); return { success: (n.get(key) ?? 0) <= 3 }; } };
    const inbox = memInbox();
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await handleContact(post(good), {}, inbox, null, () => checkLimit({ RATE_CONTACT: limiter }, 'contact', '1.2.3.4'))).status);
    expect(codes).toEqual([200, 200, 200, 429]);
    expect(inbox.rows).toHaveLength(3);
  });
  it('sahip dışına kapalı: secret yoksa 404, girişsiz 401, başkası 403', async () => {
    const inbox = memInbox();
    const get = new Request('https://x/api/contact');
    expect((await handleContact(get, {}, inbox, { id: 'u', email: OWNER }, noRate)).status).toBe(404);
    expect((await handleContact(get, { OWNER_EMAIL: OWNER }, inbox, null, noRate)).status).toBe(401);
    expect((await handleContact(get, { OWNER_EMAIL: OWNER }, inbox, { id: 'u', email: 'baska@example.test' }, noRate)).status).toBe(403);
    expect((await handleContact(new Request('https://x/api/contact/1', { method: 'DELETE' }), { OWNER_EMAIL: OWNER }, inbox, { id: 'u', email: 'baska@example.test' }, noRate)).status).toBe(403);
  });
  it('sahip listeler, okundu işaretler, siler (e-posta harf duyarsız)', async () => {
    const inbox = memInbox();
    await handleContact(post(good), {}, inbox, null, noRate);
    const who = { id: 'o', email: OWNER.toUpperCase() };
    const env = { OWNER_EMAIL: OWNER };
    expect(await (await handleContact(new Request('https://x/api/contact'), env, inbox, who, noRate)).json()).toHaveLength(1);
    const patch = new Request('https://x/api/contact/1', { method: 'PATCH', body: JSON.stringify({ read: true }) });
    expect((await handleContact(patch, env, inbox, who, noRate)).status).toBe(200);
    expect(inbox.rows[0].read).toBe(true);
    expect((await handleContact(new Request('https://x/api/contact/1', { method: 'DELETE' }), env, inbox, who, noRate)).status).toBe(200);
    expect(inbox.rows).toHaveLength(0);
  });
});

describe('isOwner', () => {
  it('boş değerlerde false', () => {
    expect(isOwner(null, OWNER)).toBe(false);
    expect(isOwner(OWNER, undefined)).toBe(false);
    expect(isOwner(' Sahip@Example.test ', OWNER)).toBe(true);
  });
});
