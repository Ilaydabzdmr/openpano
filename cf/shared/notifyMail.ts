// Bildirim e-postası: saf metin üretimi (gönderim worker/notifications.ts'te). Test edilebilsin diye Cloudflare'e bağımlı değil.

export type MailInput = { text: string; boardId: string; boardTitle: string; appUrl: string };
export type Mail = { subject: string; text: string; html: string };

/** Alıcı başına günde gönderilecek en fazla e-posta (Gmail'in günlük sınırını korur, kutuyu boğmaz). */
export const MAIL_PER_DAY = 20;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const buildMail = (m: MailInput): Mail => {
  const link = `${m.appUrl.replace(/\/$/, '')}/pano/${encodeURIComponent(m.boardId)}`;
  const settings = `${m.appUrl.replace(/\/$/, '')}/`;
  const title = m.boardTitle.trim() || 'your board';
  const subject = `New activity on ${title}`.slice(0, 140);
  const text = `${m.text}\n\nOpen the board: ${link}\n\nYou get this because you own this board on openpano. To stop these emails, open the bell on ${settings} and turn off "Email me".`;
  const html = `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#1d1d1f">
<p style="margin:0 0 16px">${esc(m.text)}</p>
<p style="margin:0 0 24px"><a href="${esc(link)}" style="display:inline-block;padding:8px 14px;border-radius:8px;background:#1d1d1f;color:#fff;text-decoration:none">Open board</a></p>
<p style="margin:0;color:#6e6e73;font-size:12px">You get this because you own this board on openpano. To stop these emails, open the bell on <a href="${esc(settings)}" style="color:#6e6e73">openpano</a> and turn off "Email me".</p>
</div>`;
  return { subject, text, html };
};

/** Bugünün (UTC) anahtarı ve sınır kontrolü: aynı gün sayaç artar, gün değişince sıfırlanır. */
export const dayKey = (at: number) => new Date(at).toISOString().slice(0, 10);
export const underCap = (sent: { day: string; n: number } | null, at: number) => !sent || sent.day !== dayKey(at) || sent.n < MAIL_PER_DAY;
export const bump = (sent: { day: string; n: number } | null, at: number) => (sent && sent.day === dayKey(at) ? { day: sent.day, n: sent.n + 1 } : { day: dayKey(at), n: 1 });

/** Basit adres kontrolü: saklanacak e-posta jetondan gelir ama yine de biçim doğrulanır. */
export const validEmail = (e: unknown): e is string => typeof e === 'string' && e.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(e);
