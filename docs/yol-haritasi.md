# Yol haritası

Durum: **M1 ve M2 bitti** (çekirdek senkron motoru, versiyonlama). Sıradakiler bağımsız; sıra bir öneridir.

## M1 çekirdek senkron motoru (bitti)

Go sunucu, WebSocket + JSON op protokolü (sürümlü), pano başına tek yazıcı (actor) ve group commit, alan bazlı LWW + HLC,
tombstone, atomik işlemler, WAL + snapshot + CRC, çökme kurtarma, iyimser istemci + resync, throttle, imleç/presence.
Kartlar: not, başlık, to-do; kenarlar. Ayrıntı: [mimari.md](mimari.md).

## M2 versiyonlama (git benzeri, bitti)

Yapılanlar (ayrıntı: [mimari.md](mimari.md#7-geri-getirme-restore-karari-m2), [mimari.md](mimari.md#8-versiyonlama-depo-dal-merge-m2)):

- İçeriğe göre adreslenen nesne deposu (blob, tree, commit; SHA-256), atomik yazım, `fsck`.
- Ref'ler ve compare-and-swap; önce nesne, en son ref (çökmeye dayanıklı).
- Commit, log, alan bazlı diff, revert (geri alma da bir commit). Geri getirme kararı: kart aynı id ile döner,
  yalnız sunucunun ürettiği `card.restore`/`edge.restore` işlemleriyle.
- Dallar (her biri ayrı canlı pano) ve alan bazlı üç yönlü merge (`ours`, `theirs`, `lww` ya da çakışma listesi).
- WebSocket `vc` komutları ([PROTOCOL.md](../protocol/PROTOCOL.md)), arayüzde "Geçmiş" paneli.
- Testler: birim, `-race`, WebSocket, `kill -9` sonrası commit ve ref, tarayıcı e2e.

Kalanlar:

- Görsel baytları için HTTP uç noktası (`/api/blobs`): M5 birinci parçada yapıldı.
- Yeni bir commit'in açık diğer sekmelere canlı bildirimi (şimdilik panel kendi işlemlerinde ve açılırken tazelenir).
- Çapraz (criss-cross) tarihçelerde tek ortak ata seçimi; birden çok aday için özyinelemeli birleştirme.
- Merge canlı `ours` ile `from` dalının **commit'lenmiş** ucunu karşılaştırır.
- Alan alan çakışma çözme arayüzü (panelde yalnız `lww` merge var; çakışma listesi protokolde hazır).
- Tombstone GC ile commit geçmişinin etkileşimi; "tam saklamak yerine delta" ne zaman gerekir.
- CAS yalnız süreç içi: aynı veri dizinini iki süreç açamaz.

## M3 gRPC (bitti)

Tarayıcıda çift yönlü gRPC akışı yok; bu yüzden WebSocket kalır. gRPC sunucu-sunucu ve CLI için.

- Bitti: `protocol/pano.proto`; `Board.Subscribe` (snapshot, commit ve `Synced` akışı, `since` ile devam),
  `Board.Submit` (çift yönlü), `Version` servisi (Commit, Log, Diff, Revert, CreateBranch, ListBranches, Merge).
  Aynı doğrulama ve aynı actor; yavaş abone kesilir.
- Bitti: `pano watch/apply/export/import/log/commit/revert`, `--json`.
- Bitti: salt okunur kopya (`-replica-of`), lider düşüp dönünce kaldığı yerden devam, art arda (cascade) kopya.
- Kalan: gRPC kimlik doğrulaması ve TLS; kopya yalnız ana dalı izler (dal ve sürüm komutları lidere gider);
  kopyayı lider olarak terfi ettirme (failover) yok; `watch` dal akışı için tek dal.

## M4 zengin metin için CRDT (bitti, not kartı)

Alan bazlı LWW, aynı metni iki kişi aynı anda yazınca birini kaybeder. Not kartının metni için **Yjs** ile metin CRDT'si,
`panod -ytext` bayrağının arkasında (varsayılan kapalı).

- Bitti: `card.yupdate` işlemi: Yjs güncellemesini (base64) taşır. Sunucu birleştirmez; tek yazıcıdan sıralar, WAL'a yazar,
  yayar, `Card.Y` listesinde saklar. Snapshot, sürüm nesneleri ve gRPC snapshot'ı bu listeyi taşır; kopya yakınsar.
- Bitti: ön yüzde `YNote` (Y.Text'e bağlı textarea, uzak düzenlemede imleç korunur); eski düz `text`'i olan not, sabit
  istemci id'li bir güncellemeyle tohumlanır (iki sekme aynı anda tohumlarsa tek kayıt olur).
- Bitti: sürümleme ilişkisi (mimari bölüm 10): commit ve dal Y'yi taşır; diff/revert/merge ona dokunmaz.
- Bitti: testler: sıralama, WAL oynatma, snapshot, kopya yakınsaması, gRPC snapshot, doğrulayıcı, iki istemci (vitest) ve
  iki sekme (Playwright, `PANO_YTEXT=1 npm run e2e:ytext`).
- Kalan: sıkıştırma (compaction). Sunucuda Yjs yok, güncelleme listesi yalnız büyür (üst sınır: 100 bin güncelleme ya da
  64 MiB, dolunca reddeder). Çözüm: bir istemci birleşik durumu gönderir, sunucu eski listeyi bir snapshot işlemiyle
  değiştirir; ya da sunucu tarafında Yjs (Node yan süreci).
- Kalan: Tiptap/ProseMirror (kalın, liste vb.); şimdi düz metin. Başlık ve belge kartları, to-do maddeleri (`items.<id>`).
- Kalan: Y metninin diff/revert/merge'e girmesi: güncelleme listelerini birleştirmek (merge) ve "o commit'teki liste
  önekine dön" (revert) mümkün ama bu turda yapılmadı.
- Kalan: Yjs güncellemesinin içeriği sunucuda doğrulanmaz (yalnız base64 ve boyut); bozuk bir güncelleme istemcide
  atlanır, ama kötü niyetli biri metni silebilir. Yetki işi ile birlikte.

## M5 kalan kart türleri (bitti)

Üç parçaya bölündü; üçü de bitti.

**Parça 1 (bitti):**

- Tür başına alan beyaz listesi ve doğrulaması: `internal/doc/validate.go` içinde `cardSpecs` (tür -> alan kümesi) ve
  `checkFieldType` (alan adı -> tür denetimi). Yeni tür bir satır. `card.set` kartın kendi türünün listesine göre denetlenir
  (tür aynı işlemde, aynı gruptaki önceki işlemde ya da durumda aranır).
- Yalnız alanlardan oluşan türler: `link` (url, title, description; sunucu adrese hiç gitmez, yalnız http/https kabul),
  `swatch` (value = hex renk), `boardlink` (board = hedef pano kimliği), `comment` (text, author, resolved).
- Dosya yükleme: `internal/blob`, `POST /api/blobs?board=ID` ve `GET /api/blobs/HASH?board=ID`. SHA-256 ile tekilleştirme
  (aynı bayt ikinci kez yazılmaz), boyut sınırı (`-max-blob`, 25 MiB), tür izin listesi, tür ve içerik uyumu (görsel
  denen bayt görsel olmalı). Kart yalnız `hash` taşır. Dosya türleri: `image`, `audio`, `video`, `file`.
- Arayüz: araç çubuğunda + Link, + Color, + Board link, + Comment, + File (dosyanın türüne göre kart türü seçilir).
- M2'deki "büyük yüklemede gizli, sonra görünür" davranışı bu uç nokta için geçerli değil: yükleme eşzamanlıdır, kart
  yüklemeden sonra yaratılır; ayrı bir gizli durum yok.

**Parça 1'den kalanlar:**

- Blob'lar hiçbir şeyden erişilemez sayılmıyor ve silinmiyor (kart silinse de bayt depoda kalır); blob GC yok.
- Kart yaratılırken `hash`'in depoda olup olmadığına bakılmaz (doğrulayıcı depoya erişmez); istemci önce yükler.
- Salt okunur kopyada `/api/blobs` kapalı (kopya blob'ları çoğaltmıyor).
- Yükleme belleğe okunur (en çok `-max-blob`); akışlı yazma ve parça parça yükleme yok.

**Parça 2 (bitti):** sütun (iç içe kartlar), tablo, belge, harita. Ayrıntı: [mimari.md](mimari.md#12-sütun-tablo-belge-ve-harita-m5-parça-2).

- Sıralı liste birleştirme CRDT'siz, **kesirli indeks** ile: çocuk kartın `parent` ve `order` alanları sıradan LWW alanlarıdır; eşzamanlı taşıma ve araya ekleme birleşir, eşit anahtarda kart id'si karar verir.
- Sütun silinince çocuklar yeniden yazılmaz; kendi `pos`'larıyla tuvale düşer, sütun geri gelirse (revert/merge) yine içine girer. `parent` silinmiş ya da sütun olmayan karta ayarlanamaz; sütun sütuna giremez.
- Tablo hücre başına alandır (`cell.<satır>.<sütun>`); farklı hücrelere eşzamanlı yazı ikisini de korur. Satır ve sütun sırası da kesirli indeks.
- Belge `-ytext` açıkken Yjs yolunu (`card.yupdate`) not kartıyla paylaşır, kapalıyken LWW. Harita `lat`, `lng`, `zoom`, `label` tutar; sunucu karo çekmez, arayüz OSM gömmesi kullanır.
- Kalan (parça 2): tabloda satır/sütun sayısı sınırı yok; haritada yer araması yok (yalnız enlem/boylam); sütundaki çocuk sürüklenerek başka sütuna taşınır ama çok seçimli taşıma yok; sütun boyutlandırma yok.
- Parça 1 kartlarının referans arayüze göre görsel eksikleri (yeniden yapılmadı): bağlantı kartında önizleme görseli, site adı ve alt çizgili başlık yok (yalnız sol çizgi); renk kartının yüzü referansta 130 px yüksekliğinde büyük bir alan ve altında ad, bizde 64 px'lik küçük bir örnek; dosya kartında 40x46 simge ve üzerinde uzantı etiketi yok; görsel kartı kartın boyuna `cover` ile oturmuyor; yorum kartında rozet/menü yok.

**Parça 3:** çizgi, eskiz/çizim (stroke listesi; stroke'lar değişmez, tek tek eklenir/silinir).

**Parça 3 (bitti):** çizgi, eskiz, çizim ve parça 1 kartlarının görsel eksikleri. Ayrıntı: [mimari.md](mimari.md#13-çizgi-eskiz-ve-çizim-m5-parça-3).

- Çizgi (`line`): uç noktalar (`x1,y1,x2,y2`), `bend`, ok başları, kesikli, kalınlık, etiket; uçlar ve ortadaki tutamakla sürüklenir.
- Eskiz (`sketch`) ve çizim (`drawing`): her çizgi (stroke) değişmez ve kendi alanıdır (`strokes.<id>`); eklemek ve silmek
  (tombstone) tek tek olduğundan iki kişi aynı anda çizince ikisinin çizgisi de kalır. Çizgi, kart ve değer sınırları var.
- Çizim modu: araç çubuğundaki "+ Draw" tüm tuvale çizdirir, "Done" ile tek bir `drawing` kartı olur.
- Parça 1 kartları: link önizleme görseli, site adı ve altı çizili başlık; büyük renk yüzü; dosya simgesi ve uzantı etiketi;
  görselde `cover`; yorum rozeti ve menüsü.

**Açık kalanlar (M5):**

- Silinen çizgilerin tombstone'ları hiç temizlenmez; kart başına 2000 alan ve 4 MiB sınırına dolana dek yer tutar. Çöp toplama yok.
- Sunucuda çizgi başına geri alma yok (revert/merge tüm kartın alanlarıyla çalışır).
- Link önizleme görselini sunucu getirmez; yalnız kullanıcının yazdığı adres gösterilir. (CF sürümünde M8'de önizleme eklendi: sunucu sayfayı SSRF korumalı çeker, görseli yine getirmez; bkz. mimari.md.)
- Çizgi kartlara bağlanmaz (uçlar serbest noktadır); `drawing` kartı yaratıldıktan sonra yalnız taşınır ve boyutlanır.
- Çizim fırçaları basittir: tek kalem, sabit renk ve boyut listesi, silgi bir çizgiyi bütün siler.

## M6 birleştirmeyi tamamla (bitti)

- [x] **Revert/merge ve Yjs metni** (parça 1). Sunucu `card.yreset` ile Y listesini değiştirir; merge iki listenin birleşimidir. Karar: mimari.md bölüm 10.
- [x] **Alan alan çakışma çözümü** (parça 1). Geçmiş panelinde her çakışma için `ours`/`theirs` seçimi; protokolde `merge` `picks`. CLI'da `pano branch` ve `pano merge` (`--pick kind/id[/field]=ours|theirs`) var.
- [x] **Canlı bildirim** (parça 1). WS `vc.event`, gRPC `Board.Watch`, kopya lider olaylarını iletir; Geçmiş paneli kendini yeniler.
- [x] **Kimlik ve pano erişimi, "kapı çalma"** (parça 2). Yerel hesaplar (argon2id), oturum çerezi ve kişisel token; sahip ve yönetici doğrudan girer, başkası kapıyı çalar, sahip bekleme kutusundan "İçeri al" ya da "Reddet" der. İzin oturum başınadır (ayrılınca yaklaşık 1 dakika tolerans, en çok 8 saat). WS katılımı, op gönderimi, `/api/blobs`, gRPC ve kopya bağlantısında sunucuda zorlanır; kullanıcı ve adres başına hız sınırı vardır. Karar ve tehdit modeli: mimari.md bölüm 14.

**Açık kalanlar (M6):**

- Harici kimlik sağlayıcı (OAuth/OIDC) yok; arayüz takılabilir (`auth.Auth` kimliği `Identify` ile çözer) ama uygulaması yok.
- Parola sıfırlama, e-posta doğrulama ve iki adımlı doğrulama yok; yönetici hesabı yeni parola veremez (yalnız yeni hesap açar).
- Kapı izinleri bellektedir: sunucu yeniden başlarsa herkes yeniden kapıyı çalar (üyeler ve sahip etkilenmez).
- Hız sınırı sayaçları süreç içidir; birden çok süreç (kopya dahil) her biri kendi sınırını tutar.
- Sahip yalnız yönetici eliyle devredilir (`PUT /api/boards/{id}/members`, `owner`); pano silme ve yönetici arayüzü yok (hesap açmak için `POST /api/admin/users`).
- Dallar kendi panosu sayılmaz: erişim ana panonun sahibine göre, ama dal kendi canlı panosu olarak bağlanır; dal başına ayrı üye listesi yok.

## Ayrıca (sıra bağımsız)

- Tombstone ve `clients` işaretleri için GC.
- Snapshot'ı arka planda yazmak; boşta panoları bellekten boşaltmak.
- Pano başına dosya yerine gömülü depo (SQLite/Pebble) gerekirse; WAL biçimi buna taşınabilir (`seq` + JSON kayıt).
- Birden çok süreçte panoları dağıtmak (pano id'sine göre shard) ve "bu pano şu süreçte" yönlendirmesi.
- Ön yüz: boyutlandırma, kenar uç noktaları, geri al/yinele (undo/redo, kendi işlemlerimizi tersleyen yeni işlemler).

## M7 Cloudflare'e taşı (parça 1–2 bitti, parça 3 kısmen)

Karar: sunucu Cloudflare'de olacak (Go sunucusu `server/` referans olarak duruyor). Eski arayüz (Milanote benzeri tuval, 17 kart türü) alınıp bu deponun git mantığı üstüne oturtulacak. Mimari: pano başına bir Durable Object (SQLite), dosyalar R2'de, kimlik Supabase Auth.

- [x] **Parça 1: arayüz + DO motoru, yerel** (`cf/`). `cf/worker` (BoardDO, WebSocket hibernation, alan alan LWW + mezar taşı, `txn`/`commit`/`reject`), `cf/shared` (sunucu ve tarayıcının ortak kullandığı `doc`, `validate`, `specs`, `stamp`), `cf/web` (arayüz, `sync/client.ts` ile canlı eşitleme, bağlantı kopunca bekleyen yazıların yeniden gönderilmesi). Yerel giriş `DEV_AUTH=1` ile ad yazarak. Çalıştırma: `cd cf && npm install && npm run dev` (http://127.0.0.1:8787). Test: `npm test` (vitest), `PW_CHANNEL=chrome npm run e2e` (iki sekmeli Playwright, yerel wrangler dev).
- [x] **Parça 2: sürümleme + Yjs.** Commit/dal/birleştirme DO üstünde, zengin metin için Yjs, geçmiş paneli. Ayrıntı: [mimari.md](mimari.md#15-cloudflare-sürümleme-dal-ve-yjs-m7-parça-2). Dallar ayrı DO değil, aynı DO'da ayrı canlı durum (gerekçe orada). Test: `npm test` (41), `PW_CHANNEL=chrome npm run e2e` (12).
- [ ] **Parça 3: canlıya çıkış (kısmen).** Bitenler: Cloudflare'e deploy (`cf/`, `npm run deploy:r2siz`) ve giriş ekranının Supabase Auth'a bağlanması (e-posta + şifre, Google düğmesi). Sunucu Supabase jetonunu JWKS ile (ES256) doğrular; HS256 yolu yerel geliştirme için durur. Canlıda giriş → pano → kart → ikinci sekme akışı Playwright ile doğrulandı. Kalanlar: kapı çalma ve sahiplik, ~~bağlantı önizlemesi (SSRF korumalı)~~ (M8'de bitti), hız sınırları, atama listesi için üyelik; R2 (dosya kartları) ve Google girişi hesap ayarı bekliyor.

- [x] **M8 8b: proje dosyaları, yalnız metin/kod.** Biten: dosya ağacı, satır içi (en çok 1 MB) metin/kod yükleme, ham uç, pano+dosya tek commit/revert, dosya gezgini ve Markdown önizleme. Kalan (8c): R2 ile görsel/PDF, dosya diff görüntüleyici, dal seçici. Ayrıntı: [dosyalar.md](dosyalar.md).

**Açık kalanlar (M7 parça 1):**

- Yetki: giriş yapmış herkes pano id'sini bilirse açabilir; kapı çalma ve sahiplik parça 3'te.
- Bağlantı önizlemesi M8'de eklendi (`/api/preview`, SSRF korumalı; mimari.md). Assign listesi yalnız kendini gösterir.

**Açık kalanlar (M7 parça 2):**

- Ücretsiz plan: her Yjs güncellemesi bir satır yazısı (günde 100 bin satır); istemci 250 ms'de bir toplar ama yoğun ortak yazım günlük payı yer. Y listeleri sıkıştırılmaz (sunucuda Yjs yok), kart başına 6 MB ve pano başına 20 bin güncelleme sınırı var.
- Dal açmak tüm kart satırlarını kopyalar (5000 kart yaklaşık 50 bin satır yazısı); pano başına en çok 20 dal.
- Depolama: ücretsiz planda tüm DO'lar için toplam SQLite depolaması 5 GB ile sınırlı; büyük panolar denenmedi. Satır başına 2 MB sınırı için büyük nesneler 500 bin karakterlik parçalara bölünür, çok büyük commit'ler `big` işaretlenir ve delta yerine tam görüntüyle eşitlenir.
- R2'deki dosyalar için çöp toplama yok; dosya adresi `JWT_SECRET` ile anahtarlı HMAC-SHA256 (gizliyi değiştirmek yalnız tekilleştirmeyi bozar, erişimi bozmaz).
- Canlı durumdan açılan dal ölü kart (mezar taşı) damgalarını taşımaz; merge mezar taşlarını yalnız commit ağaçları üzerinden bilir.
- Çapraz tarihli (criss-cross) geçmişte ortak ata olarak ilk bulunan seçilir. Eski (Yjs'siz) notun tohumu iki sekmede aynı anda atılırsa `clientID=1` ile deterministik ve tekilleşir, ama yarış riski belgededir.
- Geri dön, kaydedilmemiş değişiklikleri önce "Geri dönmeden önce otomatik kayıt" olarak commit'ler.
- Geçmiş paneli yalnız tuvaldeki not kartlarını Yjs ile ortak yazdırır; sütun içi not, başlık ve belge penceresi hâlâ alan düzeyinde son yazan kazanır.

**Deploy notları (M7 parça 3, ilk bölüm):**

- Canlı adres: https://app.openpano.workers.dev (openpano Cloudflare hesabı, worker adı "app", ücretsiz plan). `wrangler.jsonc` açık değerleri taşır (`SUPABASE_URL`, publishable anahtar); `JWT_SECRET` yalnız `wrangler secret put`/`secret bulk` ile girilir, repoda yok. Yerel `dev` ve e2e komutları Supabase değişkenlerini boşaltır, giriş ekranı dev moduna düşer.
- R2 bu hesapta etkin değil (etkinleştirmek kart ister), bu yüzden `wrangler.r2siz.jsonc` ile R2 bağlamasız deploy edildi: dosya yükleme 503 verir (Türkçe uyarı), dosya kartları ve görsel yükleme çalışmaz. R2 açılınca `npm run build && wrangler deploy` (R2'li `wrangler.jsonc`) yeterli.
- Supabase e-posta onayı açık (`mailer_autoconfirm: false`) ve Google sağlayıcısı kapalı: yeni kayıt e-postadaki bağlantıyla onaylanmadan girilemez. Dahili e-posta gönderimi saatte birkaç postayla sınırlı.
- Ücretsiz plan sınırları: Workers 100 bin istek/gün; DO SQLite günde 100 bin satır yazısı ve 5 GB toplam depolama; DO istekleri günde 100 bin; hibernation kullanıldığı için boştaki WebSocket süre yemez. Aşılınca istekler hata verir (ücretli plana geçilmez).

- [ ] **M8 8c1: öneri, inceleme, yorum (kısmen).** Biten: `cf/shared/differ.ts` (Differ kaydı: `register`/`run`, öncelik sırası, null dönünce sonrakine düşme; Myers metin farkı, bağlam 3, 2000 satır sınırı, D tavanı; pano farkı; binary yedeği) ve `cf/tests/differ.test.ts` (yeni Differ'ın yalnız kayıtla eklendiğinin kanıtı). Dosya gezgini cilası bitti.
  Kalan, sırayla: (1) `worker/proposals.ts`: kök BoardDO içinde `proposal`/`review`/`comment` tabloları (CREATE TABLE IF NOT EXISTS, yeni migration ve rate binding gerekmez; `RATE_REVIEW` 7109 var). (2) `files.ts`'e seçimli `mergeFiles` (ours/theirs seçimi), `vcMerge`'ün uygulama kısmını `applyMerge`'e ayırıp öneri birleştirmeyi aynı `transactionSync` içinde `merged` işaretlemek; taban kaymışsa 409 ile `conflicts` + `fileConflicts` listesi, hiçbir şey uygulanmaz. (3) `projects.ts` yönlendirmesine `proposals` (liste/aç/detay/diff/yorum/review/merge/close/reopen). (4) Yetki: commenter onay veremez; editor kendi önerisini `editorSelfMerge` yoksa birleştiremez; `changes_requested` birleştirmeyi engeller; `protectMain` ise güncel kafaya onay şart. (5) Arayüz: öneri listesi/detay, birleştirilmiş satır diff'i + satıra çapalı yorum, birleştirme penceresinde 8b çakışma listesi (sessiz seçim yok), tuvalde eklenen/silinen/değişen kart vurgusu, image/pdf için "8c2'de gelecek" yuvası. (6) e2e akışı.
