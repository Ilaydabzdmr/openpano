# Proje dosyaları (M8 8b: yalnız metin/kod)

R2 kapalıyken çalışan kısım. Görsel/PDF ve R2 yolu 8c'dedir; arayüzleri hazır (aşağıda).

## Ne var

- Proje dosya ağacı (klasör/dosya), `GET /api/p/:id/tree?ref=&path=`. `ref` dal adı (çalışma ağacı, head'e göre yeni/değişti/silindi) ya da commit hash'i.
- Yükleme `PUT /api/p/:id/files?path=&branch=` (gövde ham bayt), silme `DELETE` aynı uçta. Düzenleyen ve üstü; `upload` hız sınırı.
- Ham gövde `GET /api/p/:id/raw/:hash?name=`.
- Commit tek: pano kartları ve dosyalar aynı commit ağacında (`tree.files = {yol: hash}`), tek CAS ile ilerler. Geri dön ikisini birlikte döndürür.
- Arayüz: proje sayfasında dosya gezgini (liste + görüntüleyici), Markdown önizleme.

## Karar ve sapmalar

- **Dosyalar kök panonun DO'sunda durur, ProjectDO'da değil.** Tasarım ProjectDO'dan söz ediyordu; ama commit/revert/dal/birleştirme hâlâ BoardDO'da ve "tek CAS, tek transaction" için dosya satırlarının pano satırlarıyla aynı DO'da olması gerekir. Depo ProjectDO'ya taşınınca dosyalar onunla gider. Proje id'si kök pano id'sidir; kök olmayan panolarda dosya yoktur (404).
- Gövde `fblob` nesnesidir (hash = SHA-256 `fblob <bayt>\0<veri>`); aynı metin tek satır (dedup). `files` anahtarı ağaca yalnız boş değilse yazılır, bu yüzden eski commit hash'leri değişmez.
- Kota 200 MB, geçmiş sürümler dahil tüm gövdeler sayılır (dosyayı silmek yer açmaz, çöp toplama yok). Bir dalda en çok 500 dosya, satır içi sınır 1 MB.
- Tür sunucuda uzantı + magic ile belirlenir, Content-Type'a güvenilmez. Uyuşmazlık 415, 1 MB üstü 413, bilinmeyen uzantı 415, bozuk yol 400, dosya/klasör çakışması 409.
- İkili uzantılar (png, jpg, gif, webp, pdf): R2 yoksa 503 `binary_disabled` ("bu kurulumda kapalı"); R2 varsa da 8c'ye kadar 503 ("sonraki sürümde açılacak"). Differ kaydı yerinde.
- `.svg` ve `.html` metindir: kaynak olarak görünür, `<img>`/sayfa olarak hiç render edilmez.
- Ham uç başlıkları: `text/plain; charset=utf-8`, `nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, `Content-Disposition: attachment`, `Cross-Origin-Resource-Policy: same-origin`, `Cache-Control: private, immutable`, ETag=hash. Hash projede `fblob` değilse 404; okurken magic yeniden denetlenir.
- Okuma: açık projede üye olmayan ve girişsiz tree/raw okuyabilir (`explore` hız sınırı, IP/kullanıcı); özel projede 404.
- Birleştirme: dosya başına üç yönlü. İki taraf da değiştirdiyse bizim taraf kalır (strateji `theirs` ise onlarınki), sonuç `fileConflicts` döner.
- Görüntüleyici metni `textContent` gibi basar (React metin düğümü), en çok 3000 satır sonra "göster" düğmesi. Markdown önizleme HTML üretmez: ham HTML yazı olarak görünür, bağlantı yalnız http/https/mailto, görsel yazıya düşer.
- Gezgin şimdilik yalnız `main` dalını gösterir (API her dalı destekler).

## 8c için hazır olanlar

- `checkUpload` zaten `binary` türünü ve magic'i döndürür; `FileStore.put` ikili yolda tek bir dalla 503 veriyor, orası bir `binaryStore` arayüzüne bağlanacak.
- Görsel/PDF için `GET raw` ayrı, güvenli bir görüntüleme ucu isteyecek (R2 anahtarı = içerik hash'i).

## Açık sorular

- Kota geçmişi sayıyor; silmenin yer açması için gövde çöp toplaması gerekir.
- Dal seçici ve dosya diff görüntüleyici gezginde yok.
