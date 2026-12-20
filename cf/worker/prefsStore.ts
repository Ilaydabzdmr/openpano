// Hesap tercihleri: kullanıcı başına tek satır (tema, vurgu). DirectoryDO'nun SQLite'ında durur; Cloudflare'e bağımlı değil.
import { DEFAULT_PREFS, parsePrefs, type Prefs } from '../shared/prefs';
import type { Sql } from './projectStore';

export class PrefsStore {
  constructor(private sql: Sql) {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS prefs (user_id TEXT PRIMARY KEY, theme TEXT NOT NULL, accent TEXT NOT NULL) WITHOUT ROWID`);
  }

  get(userId: string): Prefs {
    const r = this.sql.exec(`SELECT theme, accent FROM prefs WHERE user_id = ?`, userId).toArray()[0] as Prefs | undefined;
    return (r && parsePrefs(r)) || DEFAULT_PREFS;
  }

  /** Doğrulanmış tercihi yazar ve yazılan değeri döndürür. */
  set(userId: string, p: Prefs): Prefs {
    this.sql.exec(
      `INSERT INTO prefs (user_id, theme, accent) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET theme = excluded.theme, accent = excluded.accent`,
      userId, p.theme, p.accent,
    );
    return p;
  }
}
