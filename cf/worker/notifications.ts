// Bildirimler: alıcı başına bir Durable Object (adı = kullanıcı kimliği), SQLite'ta. Her sayfadan (ana sayfa, pano)
// aynı uçtan okunur. Gönderim tek kapıdan geçer: deliver(). İki kanal: uygulama içi zil ve e-posta (Gmail SMTP).
import { DurableObject } from 'cloudflare:workers';
import { WorkerMailer } from 'worker-mailer';

import { buildMail, bump, underCap, validEmail } from '../shared/notifyMail';

import type { Env } from './index';

export type Summary = { actorId: string; actorName: string; boardId: string; boardTitle: string; text: string; at: number; branch?: string };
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
    // Eski kayıtlarda dal bilgisi yok: sütun sonradan eklenir, boşsa bildirim yalnız panoya götürür.
    if (!this.sql.exec<{ name: string }>(`PRAGMA table_info(notes)`).toArray().some((c) => c.name === 'branch')) this.sql.exec(`ALTER TABLE notes ADD COLUMN branch TEXT`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS profile (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID`);
  }

  private get(k: string): string | null {
    return this.sql.exec<{ v: string }>(`SELECT v FROM profile WHERE k = ?`, k).toArray()[0]?.v ?? null;
  }
  private put(k: string, v: string) {
    this.sql.exec(`INSERT INTO profile (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, k, v);
  }

  /** Alıcının adresi oturum jetonundan gelir (zil her yüklendiğinde); e-posta kanalı buraya gönderir. */
  async setEmail(email: string | null): Promise<void> {
    if (validEmail(email) && this.get('email') !== email) this.put('email', email);
  }

  /** E-posta açık mı (varsayılan açık). */
  async setMail(on: boolean): Promise<boolean> {
    this.put('mail', on ? '1' : '0');
    return on;
  }
  private mailOn() {
    return this.get('mail') !== '0';
  }

  /** Adres henüz yoksa Supabase Auth'tan çekilir (kayıtlı herkes, site açılmamış olsa da) ve saklanır. */
  private async lookup(userId: string): Promise<string | null> {
    const key = this.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!key || !this.env.SUPABASE_URL || !/^[0-9a-f-]{36}$/i.test(userId)) return null;
    const res = await fetch(`${this.env.SUPABASE_URL}/auth/v1/admin/users/${userId}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } }).catch(() => null);
    if (!res?.ok) return null;
    const email = ((await res.json().catch(() => null)) as { email?: unknown } | null)?.email;
    if (!validEmail(email)) return null;
    this.put('email', email);
    return email;
  }

  /** Kullanıcının kendine deneme e-postası: kapalı olsa da gönderir (adres, şifre ve günlük sınır yine geçerli). */
  async testMail(): Promise<{ result: 'sent' | 'skipped'; reason?: string }> {
    if (!this.get('email')) return { result: 'skipped', reason: 'no email on your account' };
    if (!this.env.SMTP_PASS) return { result: 'skipped', reason: 'email is not set up on this server' };
    const was = this.mailOn();
    this.put('mail', '1');
    try {
      const r = await this.email({ actorId: '', actorName: 'openpano', boardId: '', boardTitle: 'openpano', text: 'This is a test email from openpano. When someone changes one of your boards, you get one short summary like this after they leave.', at: Date.now() });
      return r === 'sent' ? { result: 'sent' } : { result: 'skipped', reason: 'daily email limit reached' };
    } finally {
      if (!was) this.put('mail', '0');
    }
  }

  /** E-posta kanalı: adres yoksa, kapalıysa, günlük sınır dolduysa ya da SMTP şifresi tanımlı değilse sessizce geçer. */
  async email(s: Summary, recipientId?: string): Promise<'sent' | 'skipped'> {
    const to = this.get('email') ?? (recipientId ? await this.lookup(recipientId) : null);
    const pass = this.env.SMTP_PASS;
    const user = this.env.SMTP_USER ?? 'openpanonotification@gmail.com';
    const sent = (() => {
      try {
        return JSON.parse(this.get('sent') ?? 'null') as { day: string; n: number } | null;
      } catch {
        return null;
      }
    })();
    if (!to || !pass || !this.mailOn() || !underCap(sent, s.at)) return 'skipped';
    const mail = buildMail({ text: s.text, boardId: s.boardId, boardTitle: s.boardTitle, branch: s.branch, actorName: s.actorId ? s.actorName : undefined, appUrl: this.env.APP_URL ?? 'https://app.openpano.workers.dev' });
    const mailer = await WorkerMailer.connect({ host: 'smtp.gmail.com', port: 465, secure: true, credentials: { username: user, password: pass }, authType: 'plain' });
    try {
      await mailer.send({ from: { name: 'openpano', email: user }, to: { email: to }, subject: mail.subject, text: mail.text, html: mail.html });
    } finally {
      await mailer.close().catch(() => undefined);
    }
    this.put('sent', JSON.stringify(bump(sent, s.at)));
    return 'sent';
  }

  async add(s: Summary): Promise<void> {
    this.sql.exec(`INSERT INTO notes (at, actor_id, actor_name, board_id, board_title, text, branch) VALUES (?, ?, ?, ?, ?, ?, ?)`, s.at, s.actorId, s.actorName, s.boardId, s.boardTitle, s.text, s.branch ?? null);
    this.sql.exec(`DELETE FROM notes WHERE id <= (SELECT MAX(id) FROM notes) - ?`, KEEP);
  }

  async list(): Promise<{ items: Notification[]; unread: number; mail: boolean }> {
    const items = this.sql
      .exec<{ id: number; at: number; actor_id: string; actor_name: string; board_id: string; board_title: string; text: string; read: number; branch: string | null }>(`SELECT * FROM notes ORDER BY id DESC LIMIT 30`)
      .toArray()
      .map((r) => ({ id: r.id, at: r.at, actorId: r.actor_id, actorName: r.actor_name, boardId: r.board_id, boardTitle: r.board_title, text: r.text, read: r.read === 1, ...(r.branch ? { branch: r.branch } : {}) }));
    const unread = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM notes WHERE read = 0`).one().n;
    return { items, unread, mail: this.mailOn() };
  }

  /** Tek bildirimi siler (yalnız bu kutunun kendi satırı). */
  async remove(id: number): Promise<void> {
    this.sql.exec(`DELETE FROM notes WHERE id = ?`, id);
  }

  /** Hepsini siler. */
  async clearAll(): Promise<void> {
    this.sql.exec(`DELETE FROM notes`);
  }

  async markAllRead(): Promise<void> {
    this.sql.exec(`UPDATE notes SET read = 1 WHERE read = 0`);
  }
}

type Channel = (env: Env, recipientId: string, s: Summary) => Promise<void>;
const inApp: Channel = (env, recipientId, s) => env.NOTIFY.get(env.NOTIFY.idFromName(recipientId)).add(s);
const email: Channel = async (env, recipientId, s) => {
  await env.NOTIFY.get(env.NOTIFY.idFromName(recipientId)).email(s, recipientId);
};
const CHANNELS: Channel[] = [inApp, email];

/** Özeti alıcıya ulaştırır. Bir kanal patlarsa diğerleri yine de denenir; hata yutulmaz, çağırana döner. */
export const deliver = async (env: Env, recipientId: string, summary: Summary): Promise<void> => {
  const results = await Promise.allSettled(CHANNELS.map((c) => c(env, recipientId, summary)));
  const bad = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
  if (bad) throw bad.reason;
};
