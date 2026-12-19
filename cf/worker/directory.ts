// Proje dizini Durable Object'i: tek örnek ("index"). Mantık directoryStore.ts'te; burası onu SQLite'a bağlar.

import { DurableObject } from 'cloudflare:workers';

import type { Env } from './index';
import { DirectoryStore, type Entry, type Listed, type Sort } from './directoryStore';

export class DirectoryDO extends DurableObject<Env> {
  private store: DirectoryStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new DirectoryStore(ctx.storage.sql);
  }

  async upsert(e: Entry): Promise<void> {
    this.store.upsert(e);
  }
  async remove(projectId: string): Promise<void> {
    this.store.remove(projectId);
  }
  async setRole(userId: string, projectId: string, role: string | null): Promise<void> {
    this.store.setRole(userId, projectId, role);
  }
  async setPending(userId: string, projectId: string, pending: boolean): Promise<void> {
    this.store.setPending(userId, projectId, pending);
  }
  async nameTaken(ownerId: string, name: string): Promise<boolean> {
    return this.store.nameTaken(ownerId, name);
  }
  async mine(userId: string, filter?: 'owner' | 'member'): Promise<Listed[]> {
    return this.store.mine(userId, filter);
  }
  async explore(opts: { userId: string | null; q?: string; sort?: Sort; cursor?: string; limit?: number }) {
    return this.store.explore(opts);
  }
}
