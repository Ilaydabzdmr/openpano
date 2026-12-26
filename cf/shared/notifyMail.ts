// Bildirim e-postası: saf metin üretimi (gönderim worker/notifications.ts'te). Test edilebilsin diye Cloudflare'e bağımlı değil.

export type MailInput = { text: string; boardId: string; boardTitle: string; appUrl: string; branch?: string; actorName?: string };
export type Mail = { subject: string; text: string; html: string };

/** Alıcı başına günde gönderilecek en fazla e-posta (Gmail'in günlük sınırını korur, kutuyu boğmaz). */
export const MAIL_PER_DAY = 20;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Konu satırı ve düğme etiketi için: kullanıcıdan gelen metinde satır sonu / kontrol karakteri kalmasın. */
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();

const FONT = "font-family:'Inter Tight',-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/**
 * Dal varsa (öneri, rework) bağlantı doğrudan o dalı açar, zildeki "Open suggestion" ile aynı adres.
 * Düğmenin altında adres açık yazılır: alıcı tıklamadan nereye gideceğini görür. Tek görsel logo: herkese aynı
 * sabit adres (mail istemcileri SVG göstermez, PNG), izleme yok. Görseller kapalıysa yanındaki ad kalır.
 */
export const buildMail = (m: MailInput): Mail => {
  const app = m.appUrl.replace(/\/$/, '');
  const board = `${app}/pano/${encodeURIComponent(m.boardId)}`;
  const link = !m.boardId ? `${app}/` : m.branch ? `${board}?dal=${encodeURIComponent(m.branch)}` : board;
  const label = !m.boardId ? 'Open openpano' : m.branch ? 'View suggestion' : 'Open board';
  const title = oneLine(m.boardTitle) || 'your board';
  const actor = oneLine(m.actorName ?? '');
  // Ziyaret özeti adla başlar; öneri metinleri ("suggested changes: ...") başlamaz.
  const body = actor && !m.text.startsWith(actor) ? `${actor} ${m.text}` : m.text;
  const subject = (m.branch ? `Suggestion on ${title}` : `New activity on ${title}`).slice(0, 140);
  const why = 'You get this because you have a board or a suggestion on openpano.';
  const text = `${body}\n\n${label}: ${link}\n\n${why} To stop these emails, open the bell on ${app}/ and turn off "Email me these summaries".`;
  const html = `<!doctype html>
<html lang="en"><body style="margin:0;padding:0;background:#F3F5F8">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F3F5F8"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #DDE2EA;border-radius:12px"><tr><td style="padding:28px;${FONT};color:#12151C">
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 24px"><tr><td style="padding:0 10px 0 0;line-height:0"><img src="${esc(app)}/mail-logo.png" width="32" height="32" alt="" style="display:block;border:0;border-radius:8px"></td><td style="${FONT};font-size:17px;font-weight:700;color:#12151C">openpano</td></tr></table>
<p style="margin:0 0 4px;font-size:13px;color:#4F596B">${esc(title)}</p>
<p style="margin:0 0 24px;font-size:16px;line-height:1.5">${esc(body)}</p>
<p style="margin:0 0 16px"><a href="${esc(link)}" style="display:inline-block;padding:11px 18px;border-radius:8px;background:#12151C;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none">${label}</a></p>
<p style="margin:0;font-size:12px;line-height:1.5;color:#4F596B;word-break:break-all">${esc(link)}</p>
</td></tr></table>
<p style="max-width:520px;margin:16px auto 0;${FONT};font-size:12px;line-height:1.5;color:#4F596B">${why} To stop these emails, open the bell on <a href="${esc(app)}/" style="color:#4F596B">openpano</a> and turn off &quot;Email me these summaries&quot;.</p>
</td></tr></table>
</body></html>`;
  return { subject, text, html };
};

/** Bugünün (UTC) anahtarı ve sınır kontrolü: aynı gün sayaç artar, gün değişince sıfırlanır. */
export const dayKey = (at: number) => new Date(at).toISOString().slice(0, 10);
export const underCap = (sent: { day: string; n: number } | null, at: number) => !sent || sent.day !== dayKey(at) || sent.n < MAIL_PER_DAY;
export const bump = (sent: { day: string; n: number } | null, at: number) => (sent && sent.day === dayKey(at) ? { day: sent.day, n: sent.n + 1 } : { day: dayKey(at), n: 1 });

/** Basit adres kontrolü: saklanacak e-posta jetondan gelir ama yine de biçim doğrulanır. */
export const validEmail = (e: unknown): e is string => typeof e === 'string' && e.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(e);
