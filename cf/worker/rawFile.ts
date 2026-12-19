// Ham dosya yanıtı (`GET /api/p/:id/raw/:hash`). Kullanıcı dosyası asla sayfa olarak çalışmasın diye her yanıt
// düz metin, indirme olarak ve sandbox'lı gelir; arayüz gövdeyi yalnız `fetch` + metin düğümü olarak kullanır.

import { sniff } from '../shared/filetypes';

const headersFor = (hash: string, name: string | null) => {
  const safe = (name ?? hash).replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 100) || 'dosya';
  return new Headers({
    'Content-Type': 'text/plain; charset=utf-8',
    // Dosya içeriği bu sayfanın köküne sızıp çalışmasın: sandbox + hiçbir kaynak yok + tür koklama yok + indirme.
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `attachment; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(name ?? hash)}`,
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    // İçerik adresli: aynı hash hep aynı gövde. Yetki her istekte yeniden denetlendiği için önbellek yalnız tarayıcıda.
    'Cache-Control': 'private, max-age=31536000, immutable',
    ETag: `"${hash}"`,
  });
};

export const serveRaw = (body: { text: string; size: number } | { error: string; status: number }, hash: string, name: string | null): Response => {
  if ('error' in body) return new Response(JSON.stringify({ error: body.error }), { status: body.status, headers: { 'Content-Type': 'application/json' } });
  const bytes = new TextEncoder().encode(body.text);
  // Savunma katmanı: depodaki gövde metin değilse (bozulmuş/zehirlenmiş) sunma.
  if (sniff(bytes) !== 'text') return new Response(JSON.stringify({ error: 'not a text file' }), { status: 415, headers: { 'Content-Type': 'application/json' } });
  return new Response(bytes, { headers: headersFor(hash, name) });
};
