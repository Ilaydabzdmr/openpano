# M8 tasarımı: proje, paylaşma, öneri/review, open source

Durum: taslak, 19 Aralık 2026. Yalnız tasarım; kod yok. Mevcut yapı: pano başına `BoardDO` (SQLite), içinde `Repo`
(`objects`, `refs`; blob/tree/commit, SHA-256, CAS), `rootId`/`parentId` ile pano ağacı, `ownerId`, `InboxDO`, R2 `FILES`
(şu an kapalı), Supabase yalnız Auth, `RATE_*` binding'leri.

## Sahibin kararları (sabit)
- Proje = repo. Birden çok pano + her tür dosya. Commit, dal, öneri (Proposal), review, fork proje düzeyinde.
- Paylaşma önce rol seçimli davet linki (viewer / commenter / editor); e-posta daveti sonra, arayüz buna hazır.
- Review akışı her içerik türünde aynı: öneri, fark, yorum, onay / değişiklik iste, birleştir.
- Open source: herkese açık proje herkese görünür; girişli kullanıcı fork eder, fork'tan öneri açar, maintainer birleştirir. Gizli proje yalnız üyelere.

## 1. Veri modeli

### 1.1 Durable Object dağılımı
| DO | Anahtar | Tutar |
|---|---|---|
| `ProjectDO` (yeni) | project id | Project, Membership, InviteLink, Proposal, Review, Comment, ref'ler (dallar), commit/tree/blob nesneleri (proje deposu), dosya meta tablosu, fork kaydı |
| `BoardDO` (var) | board id | Yalnız canlı pano durumu (Doc, WAL benzeri op günlüğü, WebSocket). Commit/dal/merge nesneleri ProjectDO'ya taşınır |
| `UserDO` (yeni, küçük) | user id | Kullanıcının projeleri (üye olduğu + sahibi olduğu), keşfet listesine katkısı. `InboxDO` ile birleştirilebilir |
| `DirectoryDO` (8d) | tek örnek `"public"` | Herkese açık projelerin indeksi (ad, açıklama, yıldız, güncelleme zamanı) |

Karar: depo bir DO'da (proje başına), pano canlılığı ayrı DO'da. Sebep: commit pano + dosyaları birlikte kapsar; tek yazıcı ve
tek CAS noktası gerekir. Sınır: DO SQLite deposu ~10 GB, satır 2 MB (mevcut `CHUNK` ile aşılıyor). Büyük dosya gövdesi DO'ya değil R2'ye gider.

### 1.2 Tablolar (ProjectDO)
```
project(id, name, slug, visibility 'private'|'public', default_branch, owner_id,
        forked_from_project NULL, forked_from_commit NULL, created_at)
membership(user_id, role 'owner'|'maintainer'|'editor'|'commenter'|'viewer', added_by, created_at)   PK user_id
invite_link(token_hash PK, role, created_by, expires_at, max_uses, uses, revoked_at, created_at)
invite_email(id, email, role, status)            -- 8a'da yalnız şema; gönderim mail servisi kurulunca
board(id, project_id, parent_board_id, title, path)   -- mevcut parentId/rootId karşılığı
file(path PK, kind, blob_hash, size, mime, board_id NULL)   -- çalışma ağacının şimdiki hali (dal başına ayrı tablo değil, bkz 1.3)
objects, refs                                     -- mevcut Repo tabloları aynen
proposal(id, number, title, body, author_id, source_project, source_branch, target_branch,
         base_commit, head_commit, state 'open'|'merged'|'closed', merged_commit, created_at, updated_at)
review(id, proposal_id, reviewer_id, state 'approve'|'changes'|'comment', head_commit, body, created_at)
comment(id, proposal_id, review_id NULL, author_id, parent_comment NULL, anchor JSON, body, resolved, head_commit, created_at)
```
Roller `owner > maintainer > editor > commenter > viewer`. Tek owner (devredilebilir); maintainer review edip birleştirir.

### 1.3 Dosya ağacı ve commit kapsamı
Mevcut commit `tree` tek panoyu kapsıyor (`cards`, `edges`, `dead`). Yeni tree proje düzeyinde ve yinelemeli (git benzeri):
```
commit  = { tree, parents, author, message, time, branch }            -- alanlar aynı, tree artık proje tree'si
tree    = { entries: { "<ad>": { kind: 'tree'|'blob'|'board'|'file', hash } } }   -- yol bileşeni başına bir tree (yeniden kullanım)
board   = mevcut pano tree'si (cards/edges/dead) -> kind 'board' girdisi, hash = eski anlamdaki tree hash'i
file    = { size, mime, sha256, storage: 'inline'|'r2', chunks? }      -- meta nesnesi; gövde ayrı
```
- Hash şeması aynı: `SHA-256("<tür> <bayt>\0<veri>")`. Pano girdileri hiç değişmeden eski `tree` nesnesine işaret eder; bu yüzden mevcut commit geçmişi geçerli kalır.
- Küçük metin/kod dosyası (<= 1 MB) `blob` olarak ProjectDO'da (inline, parçalı). Görsel/PDF/büyük dosya R2'de; nesne ağacında `file` meta nesnesi tutulur.
- Dedup iki katmanda: aynı bayt = aynı blob hash (DO), aynı bayt = aynı R2 anahtarı (bkz 5). Mevcut R2 anahtarı HMAC(JWT_SECRET) idi; M8'de gövde adresi `sha256` (düz) olur, erişim denetimi anahtarın gizliliğine değil proje üyeliğine bağlanır (bkz 6).
- Bir commit, tek `CAS` ile hem panoları hem dosyaları ilerletir. Panolar canlı düzenlendiği için "çalışma durumu" BoardDO'da; commit anında ProjectDO her pano için `getContent()` alıp tree'ye yazar (mevcut `putContent` mantığı, değişmeyen blob'lara dokunmaz).
- Dosyalar (kod/metin) çalışma ağacı olarak `file` tablosunda tutulur, commit onu tree'ye çevirir; checkout tersini yapar.

### 1.4 Fork ilişkisi
`project.forked_from_project/commit` + hedef projede `refs` (`upstream/<dal>`). Fork = yeni ProjectDO, nesneler kopyalanmaz (bkz 5).

### 1.5 Comment çapaları
`anchor` JSON, `head_commit` ile birlikte (kod değişince yorum "eski" işaretlenir, silinmez):
```
{ t:'line',  path, side:'old'|'new', line, endLine? }
{ t:'image', path, side, x,y,w,h }                 -- 0..1 normalize bölge
{ t:'pdf',   path, page, rect? }                   -- sayfa (1 tabanlı), isteğe bağlı normalize dikdörtgen
{ t:'card',  boardId, cardId, field? }             -- pano kartı, isteğe bağlı alan
{ t:'file',  path }                                -- dosyanın tamamı
{ t:'general' }                                    -- öneri genel yorumu
```

### 1.6 Mevcut panoların taşınması
- Geçiş kayıtsız: her kök pano (`rootId === id`) için bir `ProjectDO` oluşur (id = kök pano id, ad = pano başlığı, owner = `ownerId`, visibility private, owner üyeliği).
- `BoardDO` içindeki `objects`/`refs` ProjectDO'ya bir kez kopyalanır (hash'ler değişmez; kopya `INSERT OR IGNORE`). Pano tree'si proje tree'sinde `kind:'board'` girdisi olur; ilk "taşıma" commit'i eski head'i ebeveyn alır, geçmiş kaybolmaz.
- Alt panolar (`parentId` olanlar) aynı projenin `board` satırı olur. Tek panolu proje = tek `board` + boş dosya listesi.
- Taşıma tembel: `GET /api/boards/:id` ilk çağrıda proje yoksa kurar (idempotent, ProjectDO `init` kilitli). Eski `/api/boards/*` uçları 8a boyunca çalışmaya devam eder (proxy), 8c sonunda kaldırılır.
- `h-<userId>` ana panosu kullanıcının ilk projesi ("Panom") olur.
- Geri alma: eski BoardDO verisi taşıma sonrası 30 gün silinmez.

## 2. Yetki matrisi
Y = evet, ~ = koşullu, - = hayır. "Herkes" = girişsiz ziyaretçi; "Girişli" = üye olmayan oturum.
| Eylem | owner | maint. | editor | commenter | viewer | Girişli (public) | Herkes (public) |
|---|---|---|---|---|---|---|---|
| Gör (pano, dosya, geçmiş, öneri) | Y | Y | Y | Y | Y | Y | Y |
| Düzenle (canlı pano, dosya taslağı) | Y | Y | Y | - | - | - | - |
| Commit (ana dal dışı dal) | Y | Y | Y | - | - | - | - |
| Korumalı dala doğrudan commit | Y | ~ (ayara bağlı) | - | - | - | - | - |
| Öneri aç | Y | Y | Y | - | - | ~ (yalnız fork'tan) | - |
| Yorum yaz | Y | Y | Y | Y | - | Y (açık önerilerde) | - |
| Review (onay / değişiklik iste) | Y | Y | ~ (başkasının önerisinde) | - | - | - | - |
| Birleştir | Y | Y | ~ (ayar: kendi önerisini değil) | - | - | - | - |
| Davet linki oluştur/iptal | Y | Y (editor'a kadar) | - | - | - | - | - |
| Üye rolü değiştir / çıkar | Y | Y (kendinden düşük) | - | - | - | - | - |
| Fork | Y | Y | Y | Y | Y | Y | - (giriş ister) |
| Görünürlük değiştir, sil, devret | Y | - | - | - | - | - | - |
Kurallar: kendi önerisini tek başına onaylayıp birleştirme maintainer/owner için serbest, editor için yasak. Public projede girişli ve üye olmayan kişi
yorumu yalnız fork'tan açılan önerilerde ve düşük rate limit ile yazar. Rol sınırı sunucuda her istekte `ProjectDO.role(userId)` ile denetlenir; WebSocket'te el sıkışmada.
Davet linkiyle gelen kişi link rolüyle Membership alır (anonim değil, giriş şart).

## 3. API uçları (kısa)
Hepsi `/api/p/:project/...`; JSON; hata `{error}`.
```
POST /api/projects                       oluştur            GET /api/projects          benim projelerim
GET/PATCH/DELETE /api/p/:id              ayrıntı, ad/görünürlük/ayar, sil
GET  /api/p/:id/members                  üye listesi        PATCH/DELETE /members/:user   rol değiştir, çıkar
POST /api/p/:id/invites                  {role,expiresIn,maxUses} -> {url} (jeton yalnız bu yanıtta)
GET  /api/p/:id/invites                  liste (jeton yok)  DELETE /invites/:id  iptal
POST /api/invites/:token/accept          giriş şart; Membership oluşturur
POST /api/p/:id/invite-emails            8a'da 501; mail servisi gelince çalışır
GET  /api/p/:id/tree?ref=&path=          dosya/pano ağacı   PUT /files?path=&ref=   dosya yükle (taslak)
GET  /api/p/:id/raw/:hash                dosya gövdesi (yetkili)
GET  /api/p/:id/boards/:b[/ws]           mevcut pano uçları proje altında
POST /api/p/:id/commits                  {branch,message,expect}  (CAS)    GET /commits, /commits/:h
POST /api/p/:id/branches, DELETE ...     dal                POST /merge, /revert   mevcut vc/* karşılıkları
GET  /api/p/:id/proposals[?state=]       POST oluştur       GET /proposals/:n  (öneri + fark özeti)
GET  /api/p/:id/proposals/:n/diff?path=  tek girdinin farkı (tembel)
POST /proposals/:n/comments              PATCH resolved      POST /proposals/:n/reviews   {state,body}
POST /proposals/:n/merge                 {strategy}  (CAS, çakışmada 409 + liste)   POST /close, /reopen
POST /api/p/:id/fork                     -> yeni proje      GET /explore?q=&cursor=   herkese açık liste
```
Rate limit binding'leri (mevcut `RATE_*` deseni, `limits.ts` `LimitKind` genişler; anahtar kullanıcı id, girişsiz IP):
| Binding | Limit/60 sn | Uç |
|---|---|---|
| `RATE_PROJECT` (yeni) | 6 | proje oluştur, fork |
| `RATE_INVITE` (yeni) | 10 | davet oluştur, kabul et (kabulde IP anahtarı, jeton tahminine karşı) |
| `RATE_UPLOAD` (yeni) | 30 | dosya yükleme |
| `RATE_REVIEW` (yeni) | 30 | yorum, review, öneri açma |
| `RATE_EXPLORE` (yeni) | 60 | keşfet, girişsiz okuma |
| `RATE_PREVIEW` (yeni) | 20 | bağlantı önizlemesi (`/api/preview`), kullanıcı başına; namespace 7111 |
| `RATE_WRITE` (var) | 120 | diğer yazma uçları |

## 4. Fark motoru
Bir `Differ` arayüzü, içerik türüne göre seçilir; kayıt tablosuna eklenerek yeni tür açılır (çekirdek değişmez).
```ts
interface Differ<D> {
  id: string;                                   // 'text' | 'image' | 'pdf' | 'board' | 'binary'
  match(f: { path: string; mime: string; size: number }): number;   // öncelik; en yüksek kazanır, 0 = uygun değil
  diff(a: Obj | null, b: Obj | null, ctx): Promise<D>;              // sunucu: ucuz özet + gerekirse tam fark
  Viewer: ComponentType<{ diff: D; comments: Comment[]; onAnchor(a: Anchor): void }>;   // istemci: render + yorum çapası
  anchors: Anchor['t'][];                       // bu türün desteklediği çapa türleri
}
```
| Differ | Fark | Görünüm | Çapa |
|---|---|---|---|
| text/kod | satır farkı (Myers), bağlam 3 satır; kelime içi vurgu istemcide | birleşik + yan yana | `line` |
| image | sunucuda hesap yok; iki hash döner | yan yana, üst üste (opaklık), kaydırıcı (swipe); boyut/format etiketi | `image` bölge |
| pdf | sayfa sayısı + sayfa başına metin hash'i (istemcide pdf.js ile çıkarılır) | sayfa listesi, değişen sayfa işaretli, yan yana sayfa | `pdf` sayfa/bölge |
| board | alan bazlı: kart başına eklenen/silinen/değişen alanlar (mevcut M2 diff + `dead`) | alan listesi + tuval modu: eklenen yeşil, silinen kırmızı hayalet, değişen sarı çerçeve | `card` |
| binary (varsayılan) | yalnız boyut + hash | "ikili dosya değişti", indir | `file` |
Büyük/ikili davranış: metin farkı yalnız `size <= 1 MB` ve UTF-8 geçerliyse hesaplanır; üstü ya da NUL baytı içeren dosya `binary` olur.
Fark sunucuda en çok 2000 satır döner, kalanı "devamını yükle". Görsel gövdeleri fark yanıtına gömülmez, `raw/:hash` ile istemci çeker (önbellek:
hash değişmez, `immutable`). Fark çıktısı `(baseHash, headHash, differId)` ile önbelleklenir (DO içinde veya Cache API). Pano farkı
tuvalde göstermek için BoardDO'dan değil, iki commit'in tree'sinden hesaplanır; canlı pano gerekmez.
Birleştirme çakışması: metin satır çakışması 3 yönlü satır birleşimiyle ("<<<" değil, arayüzde seç); pano mevcut alan bazlı LWW + çakışma listesi;
görsel/PDF/binary çakışmasında "bu taraf kalsın" seçimi (içerik birleştirilmez).

## 5. Fork maliyeti ve R2
- İçerik adresli: nesneler hash ile anılır. Fork yeni ProjectDO oluşturur ve yalnız `refs` + `project`/`membership` satırlarını yazar;
  nesne okuması kaynak projeden "alternates" ile yapılır (ProjectDO `get(hash)` önce kendi tablosuna, bulamazsa `forked_from` DO'sunun nesne okuma ucuna bakar).
  Fork'ta yeni yazılan nesneler fork'ta kalır. Maliyet O(ref sayısı), bayt kopyası yok.
- Sınır ve risk: kaynak proje silinirse ya da gizliye çevrilirse fork nesne bulamaz. Çözüm: kaynak silinirken (ya da gizliye çevrilirken) fork'lar
  tembel hidrate edilir (kullanılan nesneler fork'a kopyalanır); silmeden önce fork sayısı > 0 ise owner uyarılır. Her okuma ek bir DO isteği olduğundan
  sık okunan nesneler fork'ta kopyalanıp önbelleğe alınır (ilk okumada).
- Dosya gövdeleri R2'de, anahtar içerik hash'i; fork ve dedup R2 tarafında da bedava (aynı anahtar). R2'de proje başına ayrı kova yok, tek `pano-files`.
- R2 kapalı (`deploy:r2siz`, `wrangler.r2siz.jsonc`, `/api/files` 503): 8a (proje, üye, davet) ve pano içeriği R2'siz çalışır. 8b'de dosya tipleri iki katmanlıdır:
  inline (metin/kod <= 1 MB, ProjectDO SQLite) R2'siz çalışır; görsel, PDF ve büyük dosya R2 ister. R2 kapalıyken 8b "yalnız metin/kod" modunda yayınlanır,
  ikili yükleme 503 ile "bu kurulumda kapalı" döner; Differ'lar yine kayıtlı. 8c'nin görsel/PDF farkı R2 açılınca açılır, kabul testleri R2'li ve R2'siz ayrı koşulur.
  R2 açma kararı İlayda'dadır (kart bilgisi); bu tasarım ona bağlı değildir, yalnız kapsamı belirler.
- Depolama sınırı: DO başına ~10 GB; proje başına toplam yükleme kotası (örn. 200 MB ücretsiz) `project.quota` ile denetlenir.

## 6. Güvenlik
- Davet jetonu: 32 bayt `crypto.getRandomValues`, base64url (256 bit). Veritabanında yalnız SHA-256 özeti (`token_hash`); URL `…/join/<token>`.
  Süre varsayılanı 7 gün (en çok 30), `max_uses` varsayılan sınırsız ama ayarlanabilir, rol tavanı oluşturanın rolü (maintainer, editor üstü link üretemez).
  İptal = `revoked_at`; kabul `uses` artırımı DO içinde atomik (yarış yok). Kabulde jeton referrer'a sızmasın: sayfa `Referrer-Policy: no-referrer`, kabulden sonra URL `history.replace` ile temizlenir. `RATE_INVITE` ile brute-force kapalı (256 bit zaten yetiyor). Owner rolü linkle verilemez.
- Herkese açık projede yazma yüzeyi: girişsiz hiçbir yazma yok. Girişli üye olmayan yalnız fork ve fork'tan öneri/yorum. Okuma uçları `RATE_EXPLORE`.
  Yorum ve öneri gövdesi düz metin/markdown, boyut sınırı (örn. 20 KB), proje başına açık öneri sınırı (kullanıcı başına 20). Spam: yeni hesap (< 1 gün) için düşük sınır.
  Görünürlük public -> private anında fork'lar mevcut içeriği korur (mevcut kopya), yeni değişiklik akmaz; owner bunu görünürlük değiştirirken görür.
- Yüklenen dosya: sunucu `Content-Type`'a güvenmez; uzantı + ilk baytlardan (magic) tür çıkarır, uyuşmazlık reddedilir. Boyut: tek dosya 25 MB (mevcut `MAX_FILE` ile hizalı), proje kotası, tek commit en çok 500 dosya. Raw ucu üyelik/visibility denetler; anahtar bilmek yetmez (eski HMAC kapaklığı kalkar).
- HTML/SVG/XSS: kullanıcı dosyaları ayrı köken olmadan sunulmaz. `raw/:hash` yanıtı: `Content-Security-Policy: sandbox; default-src 'none'`, `X-Content-Type-Options: nosniff`,
  `Content-Disposition: attachment` (görsel/pdf/ses/video dışında; mevcut `INLINE` listesi kalır, `image/svg+xml` ve `text/html` dahil değil, SVG görsel olarak `<img>` ile sunulur, doğrudan açılmaz).
  Metin/kod dosyası `text/plain` döner, arayüzde `textContent` ile yazılır, `dangerouslySetInnerHTML` yok. Markdown önizleme sanitize edilir (HTML kapalı). PDF pdf.js ile sandbox'lı canvas, gömülü script çalışmaz.
  Yorum ve kart metni her yerde metin düğümü olarak render edilir.
- Yetki: her uç ve WebSocket el sıkışması rolü ProjectDO'dan okur; istemcinin gönderdiği rol/id'ye güvenilmez. Fork'tan açılan öneride kaynak commit'ler hedefte yeniden doğrulanır (hash'ler, boyut, dosya türü kuralları).
- Denetim kaydı: davet oluştur/iptal, rol değişimi, görünürlük, birleştirme `audit` tablosuna (8a'dan).

## 7. Uygulama planı
Büyüklük: S = 1-2 gün, M = 3-5 gün, L = 1-2 hafta (tek geliştirici, testler dahil).
| Parça | Kapsam | Büyüklük |
|---|---|---|
| 8a | `ProjectDO`, Project/Membership/InviteLink şeması, rol denetimi (HTTP + WS), davet linki (oluştur, kabul, iptal, süre/kullanım), üye listesi + rol değiştirme + çıkarma arayüzü, e-posta alanı için hazır (devre dışı) davet kutusu, mevcut panoların projeye taşınması (tembel), `/api/boards/*` proxy, yeni rate limit binding'leri | L |
| 8b | Proje dosya ağacı (tree/blob/file), dosya yükleme + raw ucu (güvenlik başlıkları, magic kontrolü, kota), commit'in pano + dosyaları kapsaması, dosya gezgini, metin/kod görüntüleyici, R2'siz "yalnız metin" modu | L |
| 8c | Proposal/Review/Comment, `Differ` kaydı + text/image/pdf/board/binary farkları, çapalı yorum, onay/değişiklik iste, birleştirme (CAS, çakışma çözümü), tuval fark vurgusu | L (gerekirse 8c1: öneri + text + board, 8c2: image + pdf) |
| 8d | Herkese açık görünürlük, girişsiz okuma, fork (alternates), fork'tan öneri, keşfet (`DirectoryDO`), kaynak silinince hidrate | M |
Kabul ölçütleri:
- 8a: (1) iki kullanıcı: owner link üretir (editor), ikincisi link ile girer, canlı panoyu düzenler; viewer rolü yazamaz (WS op reddedilir). (2) Süresi geçen, iptal edilen, kullanım sınırı dolan link 410 verir; jeton veritabanında düz saklanmaz. (3) Rol değiştirme ve çıkarma anında etki eder (açık WS kapanır). (4) Mevcut her pano taşıma sonrası aynı içerik ve aynı commit geçmişiyle açılır; mevcut e2e ve vitest yeşil. (5) Maintainer owner'ı çıkaramaz.
- 8b: (1) Yüklenen aynı dosya iki yerde tek nesne (dedup testi). (2) Commit pano + dosya değişimini tek CAS'ta kaydeder, revert ikisini birlikte geri alır. (3) SVG/HTML yüklenen dosya sayfa kodu çalıştıramaz (XSS testi). (4) Türü uyuşmayan, kota ve boyut aşan yükleme reddedilir. (5) R2'siz kurulumda metin/kod çalışır, ikili yükleme 503.
- 8c: (1) Aynı akış text, görsel, PDF ve pano kartında çalışır: öneri aç, fark gör, çapalı yorum, değişiklik iste, düzelt, onay, birleştir. (2) Pano farkı tuvalde eklenen/silinen/değişen kartı vurgular. (3) Taban kaymışsa birleştirme çakışma listesi verir, veri kaybı yok. (4) Yeni bir Differ yalnız kayıt eklenerek (çekirdek değişmeden) çalışır. (5) Commenter onay veremez, kendi önerisi için editor birleştiremez.
- 8d: (1) Public proje girişsiz görünür, hiçbir yazma yok. (2) Fork saniyeler içinde, nesne kopyası olmadan; fork'tan açılan öneri hedefte görünür ve birleşir. (3) Private proje keşfette ve fork'ta görünmez. (4) Kaynak silinince fork içeriğini korur.

## 8. Sahibe açık kararlar
1. R2 ne zaman açılsın? 8b'nin ikili dosya (görsel/PDF) kısmı ve 8c'nin görsel/PDF farkı buna bağlı. Öneri: 8a bitince aç (ücretsiz katman 10 GB, çıkış ücreti yok); o zamana kadar 8b "yalnız metin/kod" yayınlanır.
2. Korumalı ana dal: ana dala doğrudan commit yasak olsun mu? Öneri: evet, varsayılan açık; ana dala yalnız öneri birleştirilir (owner kapatabilir). Tek kişilik projede sürtünme yaratır, o yüzden ilk üyeye kadar kapalı başlasın.
3. Bir editor kendi önerisini birleştirebilsin mi? Öneri: hayır, en az bir maintainer/owner onayı; tek üyeli projede owner kendi önerisini birleştirebilir.
4. Fork nesneleri: kaynak silinirse ne olsun? Öneri: silmeden önce fork'lar hidrate edilir (içerik korunur), owner'a "N fork var" uyarısı gösterilir; alternatif "fork'lar boşalır" reddedildi.
5. Pano kartı tuval farkı için yorum "eski" sayılınca ne olsun, ve proje URL biçimi? Öneri: yorumlar silinmez, "eski sürüme ait" etiketiyle kalır; URL `/p/<slug>` (slug sahip başına benzersiz, değişince eskisi yönlendirir). Kısa not: görünürlük "herkese açık" yapılınca lisans alanı (varsayılan boş, owner seçer) eklensin mi sorusu 8d'ye kalır.

## Verilen kararlar (19 Aralık 2026)
1. R2: 8a bitince açılır. O zamana kadar 8b yalnız metin/kod.
2. Ana dal: ilk üye girince korumalı olur; owner kapatabilir.
3. Editor kendi önerisini birleştirebilir mi: proje ayarı, owner seçer (izin ver / onay gerekir). Varsayılan: onay gerekir. Yetki matrisindeki "~" bu ayara bağlıdır.
4. Kaynak proje silinirse fork'lar yaşar: silmeden önce içerik fork'lara kopyalanır, silen "N fork var" uyarısını görür.
5. Eski çapalı yorumlar ve URL biçimi: öneriler aynen kabul (yorum silinmez, `/p/<slug>`, eski slug yönlendirir).
