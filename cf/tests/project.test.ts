import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { canEdit, canManage, canRemove, canSetRole, ROLES } from '../shared/roles';
import { DAY, isFail, ProjectStore, slugify, tokenProject, type Sql } from '../worker/projectStore';

/** node:sqlite'ı SqlStorage biçimine sarar (yalnız `exec`). */
const shim = (db: DatabaseSync): Sql => ({
  exec(q, ...b) {
    const rows = /^\s*(CREATE|PRAGMA)/i.test(q) && b.length === 0 ? (db.exec(q), []) : (db.prepare(q).all(...b) as unknown[]);
    return {
      toArray: () => rows,
      one: () => {
        if (rows.length !== 1) throw new Error('one()');
        return rows[0];
      },
    };
  },
});

const setup = () => {
  const db = new DatabaseSync(':memory:');
  let t = 1_000_000;
  const clock = { advance: (ms: number) => (t += ms) };
  const store = new ProjectStore(shim(db), () => t);
  store.create({ id: 'p1', name: 'Deneme Projesi', ownerId: 'own', ownerName: 'Olcay' });
  return { db, store, clock };
};
const ok = <T>(r: T | { error: string; status: number }): T => {
  if (isFail(r)) throw new Error(`beklenmeyen hata: ${r.error}`);
  return r;
};
const join = (store: ProjectStore, token: string, id: string) => store.accept(token, { id, name: id });

describe('roller', () => {
  it('düzenleme ve yönetim eşikleri', () => {
    expect(ROLES.filter(canEdit)).toEqual(['owner', 'maintainer', 'editor']);
    expect(ROLES.filter(canManage)).toEqual(['owner', 'maintainer']);
  });
  it('owner çıkarılamaz, owner yapılamaz; maintainer yalnız kendinden düşüğe dokunur', () => {
    for (const a of ROLES) expect(canRemove(a, 'owner')).toBe(false);
    expect(canSetRole('owner', 'editor', 'owner')).toBe(false);
    expect(canSetRole('owner', 'owner', 'viewer')).toBe(false);
    expect(canSetRole('owner', 'viewer', 'maintainer')).toBe(true);
    expect(canSetRole('maintainer', 'editor', 'viewer')).toBe(true);
    expect(canSetRole('maintainer', 'editor', 'maintainer')).toBe(false);
    expect(canSetRole('maintainer', 'maintainer', 'viewer')).toBe(false);
    expect(canSetRole('editor', 'viewer', 'commenter')).toBe(false);
    expect(canRemove('maintainer', 'editor')).toBe(true);
    expect(canRemove('maintainer', 'maintainer')).toBe(false);
  });
});

describe('davet linki', () => {
  it('jeton düz saklanmaz; özeti saklanır', () => {
    const { db, store } = setup();
    const { token } = ok(store.createInvite('own', { role: 'editor' }));
    expect(tokenProject(token)).toBe('p1');
    const dump = JSON.stringify(db.prepare('SELECT * FROM invite_link').all()) + JSON.stringify(db.prepare('SELECT * FROM audit').all());
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(token.split('.')[1]);
    const row = db.prepare('SELECT token_hash FROM invite_link').get() as { token_hash: string };
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });
  it('kabul rol verir, ilk üyede ana dal korumalı olur', () => {
    const { store } = setup();
    expect(store.info()!.protectMain).toBe(false);
    const { token } = ok(store.createInvite('own', { role: 'commenter' }));
    expect(ok(join(store, token, 'u2'))).toMatchObject({ projectId: 'p1', role: 'commenter', already: false });
    expect(store.role('u2')).toBe('commenter');
    expect(store.info()!.protectMain).toBe(true);
  });
  it('owner ayarı elle kapattıysa kabul tekrar açmaz', () => {
    const { store } = setup();
    ok(store.update('own', { protectMain: false }));
    const { token } = ok(store.createInvite('own', { role: 'viewer' }));
    ok(join(store, token, 'u2'));
    expect(store.info()!.protectMain).toBe(false);
  });
  it('süresi geçen link 410', () => {
    const { store, clock } = setup();
    const { token } = ok(store.createInvite('own', { role: 'viewer', expiresInDays: 1 }));
    clock.advance(DAY + 1);
    expect(join(store, token, 'u2')).toMatchObject({ status: 410, error: 'invite expired' });
    expect(store.role('u2')).toBeNull();
  });
  it('iptal edilen link 410', () => {
    const { store } = setup();
    const { token, invite } = ok(store.createInvite('own', { role: 'editor' }));
    ok(store.revokeInvite('own', invite.id));
    expect(join(store, token, 'u2')).toMatchObject({ status: 410, error: 'invite revoked' });
  });
  it('kullanım sınırı dolunca 410; zaten üye olan kullanım harcamaz', () => {
    const { store } = setup();
    const { token } = ok(store.createInvite('own', { role: 'editor', maxUses: 2 }));
    ok(join(store, token, 'u2'));
    expect(ok(join(store, token, 'u2'))).toMatchObject({ already: true }); // harcanmadı
    ok(join(store, token, 'u3'));
    expect(join(store, token, 'u4')).toMatchObject({ status: 410, error: 'invite used' });
    const list = ok(store.invites('own'));
    expect(list[0]).toMatchObject({ uses: 2, state: 'used' });
    expect(JSON.stringify(list)).not.toContain(token);
  });
  it('var olan üyenin rolü link yüzünden düşmez', () => {
    const { store } = setup();
    const { token } = ok(store.createInvite('own', { role: 'viewer' }));
    expect(ok(join(store, token, 'own'))).toMatchObject({ role: 'owner', already: true });
  });
  it('bilinmeyen ya da başka projenin jetonu 404', () => {
    const { store } = setup();
    expect(join(store, `p1.${'A'.repeat(43)}`, 'u2')).toMatchObject({ status: 404 });
    expect(join(store, `baska.${'A'.repeat(43)}`, 'u2')).toMatchObject({ status: 404 });
    expect(join(store, 'saçma', 'u2')).toMatchObject({ status: 404 });
  });
  it('rol ve sınır doğrulaması: owner/maintainer linkle verilmez, süre 30 günü aşmaz', () => {
    const { store } = setup();
    expect(store.createInvite('own', { role: 'owner' })).toMatchObject({ status: 400 });
    expect(store.createInvite('own', { role: 'maintainer' })).toMatchObject({ status: 400 });
    expect(store.createInvite('own', { role: 'viewer', expiresInDays: 31 })).toMatchObject({ status: 400 });
    expect(store.createInvite('own', { role: 'viewer', maxUses: 0 })).toMatchObject({ status: 400 });
  });
  it('editor ve altı link üretemez/iptal edemez', () => {
    const { store } = setup();
    const { token, invite } = ok(store.createInvite('own', { role: 'editor' }));
    ok(join(store, token, 'ed'));
    expect(store.createInvite('ed', { role: 'viewer' })).toMatchObject({ status: 403 });
    expect(store.invites('ed')).toMatchObject({ status: 403 });
    expect(store.revokeInvite('ed', invite.id)).toMatchObject({ status: 403 });
  });
});

describe('üye yönetimi', () => {
  const withMembers = () => {
    const s = setup();
    for (const [id, role] of [['mt', 'editor'], ['ed', 'editor'], ['vw', 'viewer']] as const) ok(join(s.store, ok(s.store.createInvite('own', { role })).token, id));
    ok(s.store.setRole('own', 'mt', 'maintainer'));
    return s;
  };
  it('owner rolü değiştirir; değişiklik hemen okunur', () => {
    const { store } = withMembers();
    expect(ok(store.setRole('own', 'vw', 'commenter'))).toEqual({ from: 'viewer', to: 'commenter' });
    expect(store.role('vw')).toBe('commenter');
  });
  it('maintainer owner\'ı çıkaramaz ve rolünü değiştiremez', () => {
    const { store } = withMembers();
    expect(store.removeMember('mt', 'own')).toMatchObject({ status: 403, error: 'owner cannot be removed' });
    expect(store.setRole('mt', 'own', 'viewer')).toMatchObject({ status: 403 });
    expect(store.role('own')).toBe('owner');
  });
  it('maintainer başka maintainer\'a dokunamaz, editor\'ı çıkarır', () => {
    const { store } = withMembers();
    expect(store.setRole('mt', 'ed', 'maintainer')).toMatchObject({ status: 403 });
    expect(ok(store.removeMember('mt', 'ed'))).toEqual({ removed: 'editor' });
    expect(store.role('ed')).toBeNull();
  });
  it('editor/viewer başkasını çıkaramaz ama kendi ayrılabilir; owner ayrılamaz', () => {
    const { store } = withMembers();
    expect(store.removeMember('vw', 'ed')).toMatchObject({ status: 403 });
    expect(ok(store.removeMember('vw', 'vw'))).toEqual({ removed: 'viewer' });
    expect(store.removeMember('own', 'own')).toMatchObject({ status: 403 });
  });
  it('üye olmayan hiçbir şey yapamaz; çıkarılınca rolü yok', () => {
    const { store } = withMembers();
    expect(store.removeMember('yabanci', 'vw')).toMatchObject({ status: 403 });
    expect(store.setRole('yabanci', 'vw', 'editor')).toMatchObject({ status: 403 });
    ok(store.removeMember('own', 'vw'));
    expect(store.members().map((m) => m.userId)).not.toContain('vw');
  });
  it('denetim kaydı davet, rol ve çıkarmayı tutar', () => {
    const { store } = withMembers();
    ok(store.removeMember('own', 'vw'));
    const actions = store.auditLog().map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['invite.create', 'invite.accept', 'member.role', 'member.remove', 'project.create']));
  });
});

describe('proje', () => {
  it('kurulum idempotent: ikinci create dokunmaz', () => {
    const { store } = setup();
    store.create({ id: 'p1', name: 'Başka', ownerId: 'x', ownerName: 'X' });
    expect(store.info()).toMatchObject({ name: 'Deneme Projesi', ownerId: 'own', visibility: 'private' });
    expect(store.members()).toHaveLength(1);
  });
  it('ayarları yalnız owner değiştirir; herkese açık 8d\'ye kadar kapalı', () => {
    const { store } = setup();
    expect(store.update('own', { visibility: 'public' })).toMatchObject({ status: 400 });
    expect(store.update('yabanci', { name: 'x' })).toMatchObject({ status: 403 });
    expect(ok(store.update('own', { name: 'Çalışma Şeması', editorSelfMerge: true }))).toMatchObject({ slug: 'calisma-semasi', editorSelfMerge: true });
  });
  it('slug Türkçe karakteri sadeleştirir', () => {
    expect(slugify('Şöyle Güzel İş!')).toBe('soyle-guzel-is');
  });
  it('pano kaydı idempotent', () => {
    const { store } = setup();
    store.addBoard('b1', null, 'Kök');
    store.addBoard('b1', null, 'Kök');
    store.addBoard('b2', 'b1', 'Alt');
    expect(store.boards().map((b) => b.id).sort()).toEqual(['b1', 'b2']);
  });
});
