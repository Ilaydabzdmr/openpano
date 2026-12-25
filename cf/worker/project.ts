// Proje başına bir Durable Object (anahtar = proje kimliği = köklenen panonun kimliği). 8a'da yetki merkezi:
// kim hangi rolde, hangi davet linki geçerli. Kurallar projectStore.ts'te; burası onu SQLite'a bağlar ve rol
// değişince/çıkarılınca o kişinin açık WebSocket'lerini kapattırır (anında etki).
// Sürüm deposu (objects/refs) 8a'da hâlâ BoardDO'dadır; proje düzeyi depo 8b'de gelir.

import { DurableObject } from 'cloudflare:workers';

import { canManage, type ProjectRole } from '../shared/roles';
import type { Env } from './index';
import { isFail, ProjectStore, type BoardRow, type Fail, type InviteInfo, type JoinRequestInfo, type Member, type ProjectInfo, type ProjectSummary, type Res } from './projectStore';
import type { InviteRole } from '../shared/roles';

export class ProjectDO extends DurableObject<Env> {
  private store: ProjectStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new ProjectStore(ctx.storage.sql);
  }

  /** Worker her istekte bunu sorar: proje kuruldu mu, bu kullanıcının rolü ne. */
  async access(userId: string | null): Promise<{ ready: boolean; role: ProjectRole | null; visibility: 'private' | 'public' | null }> {
    return this.store.access(userId);
  }

  /** Dizine (ana sayfa listeleri) güncel özeti yazar. Gerçek kaynak burasıdır; dizin kopyadır. */
  private get dir() {
    return this.env.DIRECTORY.get(this.env.DIRECTORY.idFromName('index'));
  }
  private async syncEntry() {
    const e = this.store.entry();
    if (e) await this.dir.upsert(e);
  }

  /** Tembel kurulum (idempotent). */
  async init(p: { id: string; name: string; ownerId: string; ownerName: string; migratedFrom?: string; visibility?: 'private' | 'public'; description?: string }): Promise<void> {
    if (this.store.ready()) return;
    this.store.create(p);
    await this.syncEntry();
    await this.dir.setRole(p.ownerId, p.id, 'owner');
  }

  async summary(userId: string | null): Promise<ProjectSummary | null> {
    return this.store.summary(userId);
  }
  /** Proje sayfası: özet + panolar. */
  async detail(userId: string | null) {
    const s = this.store.summary(userId);
    const info = this.store.info();
    return s && { ...s, protectMain: !!info?.protectMain, boards: this.store.boardList(), ...(userId && this.store.role(userId) && canManage(this.store.role(userId)) ? { pendingRequests: this.store.pendingRequests() } : {}) };
  }
  async pendingRequests(): Promise<number> {
    return this.store.pendingRequests();
  }

  async info(): Promise<ProjectInfo | null> {
    return this.store.info();
  }
  async update(actor: string, patch: Record<string, unknown>): Promise<Res<ProjectInfo>> {
    const r = this.store.update(actor, patch);
    if (!isFail(r)) await this.syncEntry();
    return r;
  }
  async members(): Promise<Member[]> {
    return this.store.members();
  }

  async setRole(actor: string, target: string, role: unknown): Promise<Res<{ from: ProjectRole; to: ProjectRole }>> {
    const r = this.store.setRole(actor, target, role);
    if (!isFail(r)) {
      await this.dir.setRole(target, this.store.info()!.id, r.to);
      await this.kick(target, 4001, 'role changed');
    }
    return r;
  }

  async removeMember(actor: string, target: string): Promise<Res<{ removed: ProjectRole }>> {
    const r = this.store.removeMember(actor, target);
    if (!isFail(r)) {
      await this.dir.setRole(target, this.store.info()!.id, null);
      await this.kick(target, 4403, 'removed');
    }
    return r;
  }

  async createInvite(actor: string, opts: { role: unknown; expiresInDays?: unknown; maxUses?: unknown }): Promise<Res<{ token: string; invite: InviteInfo }>> {
    return this.store.createInvite(actor, opts);
  }
  async invites(actor: string): Promise<Res<InviteInfo[]>> {
    return this.store.invites(actor);
  }
  async revokeInvite(actor: string, id: string): Promise<Res<{ ok: true }>> {
    return this.store.revokeInvite(actor, id);
  }
  async accept(token: string, user: { id: string; name: string }): Promise<Res<{ projectId: string; role: ProjectRole; already: boolean }>> {
    const r = this.store.accept(token, user);
    if (!isFail(r) && !r.already) {
      await this.dir.setRole(user.id, r.projectId, r.role);
      await this.dir.setPending(user.id, r.projectId, false);
      await this.syncEntry();
    }
    return r;
  }

  async addBoard(id: string, parentId: string | null, title: string): Promise<void> {
    if (this.store.addBoard(id, parentId, title)) await this.syncEntry();
  }

  /** Silinen pano proje sayfasındaki listeden de düşsün (alt panolarıyla). */
  async removeBoard(id: string): Promise<string[]> {
    const gone = this.store.removeBoard(id);
    if (gone.length) await this.syncEntry();
    return gone;
  }

  // ---- katılma istekleri ----
  async requestJoin(user: { id: string; name: string }, note: unknown): Promise<Res<{ status: 'pending' }>> {
    const r = this.store.requestJoin(user, note);
    if (!isFail(r)) await this.dir.setPending(user.id, this.store.info()!.id, true);
    return r;
  }
  async withdrawJoin(userId: string): Promise<Res<{ ok: true }>> {
    const r = this.store.withdrawJoin(userId);
    if (!isFail(r)) await this.dir.setPending(userId, this.store.info()!.id, false);
    return r;
  }
  async joinRequests(actor: string): Promise<Res<JoinRequestInfo[]>> {
    return this.store.joinRequests(actor);
  }
  async approveJoin(actor: string, rid: string, role: unknown): Promise<Res<{ member: { userId: string; name: string; role: InviteRole } }>> {
    const r = this.store.approveJoin(actor, rid, role);
    if (!isFail(r)) {
      const id = this.store.info()!.id;
      await this.dir.setPending(r.member.userId, id, false);
      await this.dir.setRole(r.member.userId, id, r.member.role);
      await this.syncEntry();
    }
    return r;
  }
  async rejectJoin(actor: string, rid: string): Promise<Res<{ userId: string }>> {
    const r = this.store.rejectJoin(actor, rid);
    if (!isFail(r)) await this.dir.setPending(r.userId, this.store.info()!.id, false);
    return r;
  }
  async boards(): Promise<BoardRow[]> {
    return this.store.boards();
  }

  /** Kök pano silinince proje de gider (aynı kimlikle yeniden kurulursa temiz başlasın). */
  async destroy(actor: string): Promise<Res<{ ok: true }>> {
    if (this.store.role(actor) !== 'owner') return { error: 'only the owner can delete the project', status: 403 } satisfies Fail;
    const id = this.store.info()?.id;
    if (id) await this.dir.remove(id);
    await this.ctx.storage.deleteAll();
    this.store = new ProjectStore(this.ctx.storage.sql);
    return { ok: true };
  }

  /** Kullanıcının projedeki tüm panolardaki açık bağlantılarını kapatır; yeniden bağlanınca yeni rolle (ya da 403 ile) karşılaşır. */
  private async kick(userId: string, code: number, reason: string) {
    await Promise.all(this.store.boards().map((b) => this.env.BOARD.get(this.env.BOARD.idFromName(b.id)).kick(userId, code, reason)));
  }
}
