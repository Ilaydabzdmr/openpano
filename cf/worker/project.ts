// Proje başına bir Durable Object (anahtar = proje kimliği = köklenen panonun kimliği). 8a'da yetki merkezi:
// kim hangi rolde, hangi davet linki geçerli. Kurallar projectStore.ts'te; burası onu SQLite'a bağlar ve rol
// değişince/çıkarılınca o kişinin açık WebSocket'lerini kapattırır (anında etki).
// Sürüm deposu (objects/refs) 8a'da hâlâ BoardDO'dadır; proje düzeyi depo 8b'de gelir.

import { DurableObject } from 'cloudflare:workers';

import type { ProjectRole } from '../shared/roles';
import type { Env } from './index';
import { isFail, ProjectStore, type BoardRow, type Fail, type InviteInfo, type Member, type ProjectInfo, type Res } from './projectStore';

export class ProjectDO extends DurableObject<Env> {
  private store: ProjectStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new ProjectStore(ctx.storage.sql);
  }

  /** Worker her istekte bunu sorar: proje kuruldu mu, bu kullanıcının rolü ne. */
  async access(userId: string): Promise<{ ready: boolean; role: ProjectRole | null }> {
    return { ready: this.store.ready(), role: this.store.role(userId) };
  }

  /** Tembel kurulum (idempotent). */
  async init(p: { id: string; name: string; ownerId: string; ownerName: string; migratedFrom?: string }): Promise<void> {
    this.store.create(p);
  }

  async info(): Promise<ProjectInfo | null> {
    return this.store.info();
  }
  async update(actor: string, patch: Record<string, unknown>): Promise<Res<ProjectInfo>> {
    return this.store.update(actor, patch);
  }
  async members(): Promise<Member[]> {
    return this.store.members();
  }

  async setRole(actor: string, target: string, role: unknown): Promise<Res<{ from: ProjectRole; to: ProjectRole }>> {
    const r = this.store.setRole(actor, target, role);
    if (!isFail(r)) await this.kick(target, 4001, 'role changed');
    return r;
  }

  async removeMember(actor: string, target: string): Promise<Res<{ removed: ProjectRole }>> {
    const r = this.store.removeMember(actor, target);
    if (!isFail(r)) await this.kick(target, 4403, 'removed');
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
    return this.store.accept(token, user);
  }

  async addBoard(id: string, parentId: string | null, title: string): Promise<void> {
    this.store.addBoard(id, parentId, title);
  }
  async boards(): Promise<BoardRow[]> {
    return this.store.boards();
  }

  /** Kök pano silinince proje de gider (aynı kimlikle yeniden kurulursa temiz başlasın). */
  async destroy(actor: string): Promise<Res<{ ok: true }>> {
    if (this.store.role(actor) !== 'owner') return { error: 'only the owner can delete the project', status: 403 } satisfies Fail;
    await this.ctx.storage.deleteAll();
    this.store = new ProjectStore(this.ctx.storage.sql);
    return { ok: true };
  }

  /** Kullanıcının projedeki tüm panolardaki açık bağlantılarını kapatır; yeniden bağlanınca yeni rolle (ya da 403 ile) karşılaşır. */
  private async kick(userId: string, code: number, reason: string) {
    await Promise.all(this.store.boards().map((b) => this.env.BOARD.get(this.env.BOARD.idFromName(b.id)).kick(userId, code, reason)));
  }
}
