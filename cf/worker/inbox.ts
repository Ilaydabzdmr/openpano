// Gelen kutusu: tüm iletişim mesajları için tek bir Durable Object (adı sabit: "inbox"), SQLite'ta.
import { DurableObject } from 'cloudflare:workers';

import type { Contact, ContactRow, Inbox } from './contact';

/** Dolu kutu spam ile şişmesin: bu kadar satırdan sonra yeni mesaj reddedilir (sahibin silmesi gerekir). */
const MAX_ROWS = 2000;

export class InboxDO extends DurableObject implements Inbox {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL,
      subject TEXT NOT NULL, message TEXT NOT NULL, user_id TEXT, read INTEGER NOT NULL DEFAULT 0)`);
  }

  async add(c: Contact, userId: string | null): Promise<number | null> {
    const n = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM messages`).one().n;
    if (n >= MAX_ROWS) return null;
    return this.sql.exec<{ id: number }>(`INSERT INTO messages (at, name, email, subject, message, user_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`, Date.now(), c.name, c.email, c.subject, c.message, userId).one().id;
  }

  async list(): Promise<ContactRow[]> {
    return this.sql
      .exec<{ id: number; at: number; name: string; email: string; subject: string; message: string; user_id: string | null; read: number }>(`SELECT * FROM messages ORDER BY id DESC LIMIT 500`)
      .toArray()
      .map((r) => ({ id: r.id, at: r.at, name: r.name, email: r.email, subject: r.subject as ContactRow['subject'], message: r.message, userId: r.user_id, read: r.read === 1 }));
  }

  async markRead(id: number, read: boolean): Promise<boolean> {
    return this.sql.exec(`UPDATE messages SET read = ? WHERE id = ?`, read ? 1 : 0, id).rowsWritten > 0;
  }

  async remove(id: number): Promise<boolean> {
    return this.sql.exec(`DELETE FROM messages WHERE id = ?`, id).rowsWritten > 0;
  }
}
