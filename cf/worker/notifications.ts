// Bildirimler: alıcı başına bir Durable Object (adı = kullanıcı kimliği), SQLite'ta. Her sayfadan (ana sayfa, pano)
// aynı uçtan okunur. Gönderim tek kapıdan geçer: deliver(). E-posta ikinci kanal olarak CHANNELS'a eklenecek.
import { DurableObject } from 'cloudflare:workers';

import type { Env } from './index';

export type Summary = { actorId: string; actorName: string; boardId: string; boardTitle: string; text: string; at: number };
export type Notification = Summary & { id: number; read: boolean };

/** Alıcı başına tutulan en fazla bildirim: eskiler silinir. */
const KEEP = 100;

export class NotifyDO extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor_id TEXT NOT NULL, actor_name TEXT NOT NULL,
      board_id TEXT NOT NULL, board_title TEXT NOT NULL, text TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0)`);
  }

  async add(s: Summary): Promise<void> {
    this.sql.exec(`INSERT INTO notes (at, actor_id, actor_name, board_id, board_title, text) VALUES (?, ?, ?, ?, ?, ?)`, s.at, s.actorId, s.actorName, s.boardId, s.boardTitle, s.text);
    this.sql.exec(`DELETE FROM notes WHERE id <= (SELECT MAX(id) FROM notes) - ?`, KEEP);
  }

  async list(): Promise<{ items: Notification[]; unread: number }> {
    const items = this.sql
      .exec<{ id: number; at: number; actor_id: string; actor_name: string; board_id: string; board_title: string; text: string; read: number }>(`SELECT * FROM notes ORDER BY id DESC LIMIT 30`)
      .toArray()
      .map((r) => ({ id: r.id, at: r.at, actorId: r.actor_id, actorName: r.actor_name, boardId: r.board_id, boardTitle: r.board_title, text: r.text, read: r.read === 1 }));
    const unread = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM notes WHERE read = 0`).one().n;
    return { items, unread };
  }

  async markAllRead(): Promise<void> {
    this.sql.exec(`UPDATE notes SET read = 1 WHERE read = 0`);
  }
}

type Channel = (env: Env, recipientId: string, s: Summary) => Promise<void>;
const inApp: Channel = (env, recipientId, s) => env.NOTIFY.get(env.NOTIFY.idFromName(recipientId)).add(s);
const CHANNELS: Channel[] = [inApp];

/** Özeti alıcıya ulaştırır. Bir kanal patlarsa diğerleri yine de denenir; hata yutulmaz, çağırana döner. */
export const deliver = async (env: Env, recipientId: string, summary: Summary): Promise<void> => {
  const results = await Promise.allSettled(CHANNELS.map((c) => c(env, recipientId, summary)));
  const bad = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
  if (bad) throw bad.reason;
};
