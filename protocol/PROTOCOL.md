# Protokol, sürüm 1

Tarayıcı (ya da herhangi bir istemci) ile sunucu arasında tek bir WebSocket üzerinden
JSON metin çerçeveleri (text frame) gider. İkili çerçeve kullanılmaz. Sürüm numarası `v` alanında
taşınır; bu belge `v: 1` içindir. Uyumsuz değişiklik sürümü artırır.

Adres: `GET /ws?board=<pano-id>[&branch=<dal-adı>]`. Pano id: `[A-Za-z0-9_-]{1,64}`. Pano ilk bağlantıda kendiliğinden oluşur.
`branch` verilmezse `main` (panonun kendisi). Dal adı da aynı biçimde; olmayan dal `404` ile reddedilir, sessizce yeni pano açılmaz.

## Kavramlar

**Stamp** (hybrid logical clock değeri), her alan yazısının damgası:

```json
{ "w": 1797255515982, "c": 0, "n": "u8f3a" }
```

`w` milisaniye cinsinden duvar saati, `c` aynı `w` içindeki sayaç, `n` yazan istemcinin id'si.
Sıralama: önce `w`, sonra `c`, sonra `n` (metin sırasıyla). Büyük olan kazanır. İstemci her yazısında
`tick` eder (saat geri gitmez, aynı milisaniyede sayaç artar) ve sunucudan gördüğü her damgayı
`observe` eder, yani bir sonraki damgası gördüğü hepsinden büyük olur.

**Op**, tek bir değişiklik:

| `type` | alanlar | anlamı |
| --- | --- | --- |
| `card.create` | `id`, `kind`, `fields`, `stamp` | Yeni kart. `kind`: `note`, `heading`, `todo`, `link`, `swatch`, `boardlink`, `comment`, `image`, `audio`, `video`, `file`, `column`, `table`, `document`, `map`, `line`, `sketch`, `drawing`. Her türün alan listesi sabittir (aşağıda). |
| `card.set` | `id`, `fields`, `stamp` | Verilen alanları yazar; her alan ayrı birleşir. |
| `card.delete` | `id`, `stamp` | Kartı siler (kalıcı, bkz. mimari belgesi). |
| `edge.create` | `id`, `from`, `to`, `fields`, `stamp` | İki kart arasında kenar. İki uç da canlı olmalı. |
| `edge.set` | `id`, `fields`, `stamp` | Kenar alanları. |
| `edge.delete` | `id`, `stamp` | Kenarı siler. |

`id`: `[A-Za-z0-9_-]{1,64}`, istemci üretir, panoda tekil olmalı (silinmiş kartın id'si de bir daha kullanılamaz).
Op'taki `stamp.n`, bağlantının `hello`'daki `client` değerine eşit olmalı.

**Alanlar** (`fields`, değerler JSON; sunucu türünü doğrular, tanınmayan alan reddedilir):

| Nesne | Alan | Biçim |
| --- | --- | --- |
| kart | `pos` | `{"x": sayı, "y": sayı}` |
| kart | `size` | `{"w": sayı > 0, "h": sayı > 0}` |
| kart | `text`, `title`, `color` | dize |
| kart | `items` | `[{"id": dize, "text": dize, "done": bool}]`, en çok 500 |
| kart (sütun hariç) | `parent` | sütun kartının id'si ya da `""` (tuval); silinmiş/sütun olmayan karta ayarlanamaz |
| kart (sütun hariç) | `order` | kesirli indeks anahtarı (`0-9A-Za-z`, `0` ile bitmez, en çok 64) |
| sütun | `collapsed` | bool |
| tablo | `row.<rid>`, `col.<cid>` | sıra anahtarı; `""` = kaldırıldı. Kimlik `[A-Za-z0-9_-]{1,32}` |
| tablo | `cell.<rid>.<cid>` | dize, en çok 2000 bayt |
| harita | `lat`, `lng`, `zoom`, `label` | sayı [-90,90], sayı [-180,180], tam sayı 0..19, dize |
| belge | `title`, `text` | dize (`-ytext` açıkken `text` için `card.yupdate` da kabul edilir) |
| kenar | `label`, `color` | dize |

Bir alan değeri en çok 64 KiB. Bir işlemde en çok 500 op. Bir çerçeve en çok 1 MiB (istemciden sunucuya).

**Transaction** (işlem): bir `txn` mesajındaki op'lar ya hep birlikte uygulanır ya hiç. Örnek: kart + kenar.
Bir op bile geçersizse işlemin tamamı reddedilir, panoda iz kalmaz, `seq` tüketilmez.

**Commit**: sunucunun kabul ettiği işlem. Panoya özel, boşluksuz artan bir `seq` (1'den başlar) alır.
Bütün istemciler commit'leri aynı sırayla görür. `at` sunucu saatidir (ms), yalnız bilgi içindir.

```json
{ "seq": 42, "client": "u8f3a", "cs": 7, "at": 1797255515990, "ops": [ ... ] }
```

`cs` (client sequence) istemcinin kendi işlem sayacıdır (1'den başlar, işlem başına artar). Sunucu her
istemci için kabul ettiği en yüksek `cs`'yi hatırlar (24 saat), tekrar gelen işlemi uygulamaz.

## İstemciden sunucuya

```json
{ "t": "hello", "v": 1, "client": "u8f3a", "name": "Ayla", "since": 41 }
```
Bağlantıdan sonraki ilk çerçeve (10 sn içinde). `since`: istemcinin elindeki son `seq`, hiç yoksa `null`.
`name` en çok 40 karakter.

```json
{ "t": "txn", "cs": 7, "ops": [ ... ] }
```
Bir işlem. Cevap: aynı `cs` için `commit` (kendi işlemimizin yankısı onaydır), `reject` ya da `ack`.

```json
{ "t": "cursor", "x": 120.5, "y": 80 }
```
İmleç konumu, pano koordinatında. İmleç panodan çıkınca `x` ve `y` `null`. Saklanmaz.

`{ "t": "ping" }` sayfa tarafı canlı tutma için; sunucu yok sayar.

## Sunucudan istemciye

```json
{ "t": "sync", "v": 1, "mode": "snapshot", "seq": 42, "you": "u8f3a", "state": { ... } }
{ "t": "sync", "v": 1, "mode": "delta",    "seq": 42, "you": "u8f3a", "commits": [ ... ] }
```
`hello`'ya cevap, her bağlantıda tam bir kez, başka her şeyden önce.
- `delta`: `since` sunucunun bellekteki geçmişi içindeyse `since+1 .. seq` arası commit'ler (boş olabilir).
- `snapshot`: aksi halde (ilk bağlantı, geçmiş çok eski, `since` sunucunun önünde) tüm durum.
  `state` biçimi: `{ "seq", "cards": {id: kart}, "edges": {id: kenar}, "clients": {id: {cs, seq, at}} }`.
  Silinmiş (tombstone) kart ve kenarlar da gelir; istemci aynı birleştirme kurallarını çalıştırır.

```json
{ "t": "commit", "commit": { ... } }
```
Her kabul edilen işlem, gönderen dahil herkese, `seq` sırasıyla.

```json
{ "t": "reject", "cs": 7, "reason": "op 1 (edge.create): edge end is missing or deleted" }
```
İşlem hiç uygulanmadı. İstemci işlemi bekleyenlerden çıkarır ve görünümü (view) yeniden kurar.

```json
{ "t": "ack", "cs": 7, "dup": true }
```
İşlem daha önce görülmüş (`cs` ≤ bilinen en yüksek). Ya zaten uygulanmıştı (commit'i `sync`'te geldi)
ya da daha önce reddedilmişti ve `reject` bağlantıyla birlikte kayboldu. İstemci işlemi bekleyenlerden
çıkarır ve görünümü yeniden kurar; ikisinde de doğru sonuç çıkar.

```json
{ "t": "presence", "peers": [ { "id": "u8f3a", "name": "Ayla" } ] }
{ "t": "cursor", "id": "u8f3a", "x": 120.5, "y": 80 }
```
Varlık ve imleç. WAL'a yazılmaz, `seq` almaz, kaybolması önemsizdir. İmleç gönderene geri gönderilmez.

Sunucu bir istemcinin gönderim tamponu (512 mesaj) dolarsa onu bekletmez, bağlantıyı `1013` koduyla
keser; istemci yeniden bağlanıp `since` ile eksiklerini ister.

## Kimlik ve kapı (M6)

Sunucu kimlik ayarlıysa (`panod` varsayılanı) `/ws` yükseltmesi çerez ya da `Authorization: Bearer` ister; yoksa HTTP 401, WebSocket açılmaz.
Görünen ad hesabın kullanıcı adıdır (`hello.name` yok sayılır). `hello`'dan sonra:

- Doğrudan girebilen (sahip, yönetici, üye, geçerli izni olan) için doğrudan `sync` gelir, ardından `{"t":"role","role":"owner|admin|member|guest","user":"<hesap id>"}`.
- Doğrudan giremeyen için önce `{"t":"door","state":"closed","owner":"<ad>"}` gelir ve pano verisi yoktur. Bu aşamada istemci
  `{"t":"knock"}` (bekleme: `door` `waiting`) ve `{"t":"cancel"}` yollar; sahip `admit`/`deny` derse `door` `open` (ardından `sync`, `role`) ya da `rejected` gelir.
  Çalma sınırı aşılırsa `door` `closed` ile `"limited": <sn>` gelir. Bu aşamada gelen `txn`/`cursor` yok sayılır; `open`'dan sonra yeniden gönderilmeli.
- Sahip ve yönetici bağlantısına `{"t":"knocks","list":[{"id":"<hesap id>","name":"...","at":<ms>}]}` canlı gelir; `{"t":"admit","user":"<id>"}` ve `{"t":"deny","user":"<id>"}` ile cevaplanır.
- Erişim biterse (izin süresi, üyelikten çıkarılma) sunucu bağlantıyı "access ended" ile kapatır; yeniden bağlanan kapıyı görür.
- İşlem hız sınırı aşılırsa `reject` `reason` `rate limit: ...` olur.

Bu çerçeveleri bilmeyen eski istemci kapıdan geçemez. Kimlik ayarsız sunucuda (yalnız test) hiçbiri gelmez.

## Sürüm kontrolü (version control), eklenti

Eski istemciler bu bölümü hiç bilmeden çalışmaya devam eder; `v` 1 kalır. Sunucu özelliği `sync`
mesajında `"caps": ["vc"]` ile duyurur; alan yoksa özellik yoktur. İstemci `vc` göndermeden önce bakar.

İstek/cevap, tek bir bağlantı üzerinden. `rid` istemcinin seçtiği, cevapta aynen dönen dizedir.

```json
{ "t": "vc", "rid": "7", "cmd": "commit", "args": { "message": "ilk taslak", "expect": "<hash>" } }
{ "t": "vc.ok",  "rid": "7", "data": { ... } }
{ "t": "vc.err", "rid": "7", "code": "ref_moved", "reason": "..." }
```

Komutlar, bağlantının dalı üzerinde çalışır (`?branch=`; yoksa `main`). Yazar adı `hello.name`'dir.

| `cmd` | `args` | `data` |
|---|---|---|
| `commit` | `message?`, `expect?` | `{hash, tree, parents, author, message, time, seq}`. `expect`: istemcinin son gördüğü dal ucu; dal ilerlemişse `ref_moved`. |
| `log` | `ref?` (dal adı ya da hash, varsayılan bağlantının dalı), `limit?` (en çok 200, varsayılan 50) | `[{hash, tree, parents, author, message, time, seq}]`, yeniden eskiye. Henüz commit'i olmayan dal için boş liste. |
| `diff` | `from`, `to?` | Alan düzeyinde değişiklik listesi `[{kind, id, type: added/removed/changed, fields: [{name, old, new}]}]`. Uçlar: commit hash'i, dal adı ya da `live` (panonun şimdiki hâli). `to` yoksa `live`. |
| `revert` | `to` (hash ya da dal), `message?` | `{commit: {hash, ...}, ops, seq}`. Pano `to` sürümünün içeriğine **tek bir transaction** ile döner; herkes bunu normal bir `commit` mesajı olarak görür. Geçmiş silinmez, geri dönüş de yeni bir commit'tir. |
| `branch.create` | `name`, `from?` | `{name, head}`. `from` bir hash ise dal o commit'ten, dal adı (ya da boş = `main`) ise o dalın **canlı** hâlinden başlar. Kaynak dal ilerlemez. Yeni dal ayrı bir canlı panodur (kendi WAL'ı). |
| `branch.list` | yok | `[{name, head}]`, `main` önce. |
| `merge` | `from`, `strategy?`, `picks?`, `message?` | `{merged, upToDate, conflicts, commit, ops}`. `from` dalının ucu, bağlantının dalının canlı hâline alan düzeyinde üç yönlü birleştirilir. `strategy`: boş (çakışma varsa `conflicts` döner, hiçbir şey uygulanmaz), `ours`, `theirs`, `lww` (damgası yeni olan kazanır). `conflicts` kalemleri `{kind, id, field?, base?, ours?, theirs?}` taşır. `picks`: `[{kind, id, field?, side}]`, `side` `ours` ya da `theirs` (bir yan sildi öbürü değiştirdiyse `field` yok); seçim stratejiden önce uygulanır, çakışma açıkta kalırsa hiçbir şey uygulanmaz. Geçersiz `side` `bad_request`. Sonuç iki ebeveynli bir commit. |

Hata kodları: `bad_request`, `not_found`, `ref_moved`, `conflict` (aynı adlı dal), `unsupported`, `storage`.
Hata sonrası bağlantı açık kalır.

**Geri getirme op'ları.** `revert` ve `merge`, silinmiş bir kartı geri getirmek için `card.restore` ve
`edge.restore` op'larını kullanır. Bunları yalnız sunucu üretir (damga istemcisi `$server`); istemciden
gelen `txn` içinde `unknown op type` ile reddedilir. Bunlar normal `commit` mesajlarında, diğer op'larla
aynı biçimde gelir. `fields` içindeki `null` "bu alan yok" demektir. Bu op'ları bilmeyen eski bir
istemci birleştirme kuralını yanlış çalıştırır; sürüm kontrolünü açan sunucu ile istemci birlikte güncellenmelidir.
Karar ve gerekçe: `docs/mimari.md`, bölüm 7.

**`card.yreset`** (yalnız sunucu, `-ytext` açıkken): `{"type":"card.yreset","id":"<kart>","stamp":...,"fields":{"text":["<base64>", ...]}}`
kartın Yjs güncelleme listesini değiştirir; boş liste siler. `revert` ve `merge` üretir. Alan başına bir op'tur ve listede en çok
100 bin güncelleme, 64 MiB olabilir. İstemci, bu op gelince o kartın `Y.Doc`'unu yenisiyle değiştirmelidir (Yjs güncellemeyi unutamaz).
Karar: `docs/mimari.md`, bölüm 10.

**Sürüm olayı (`vc.event`).** Sunucu, bağlantının panosunda (herhangi bir dalda) commit, revert, merge ya da dal açılınca bir kare iter:
`{"t":"vc.event","board":"...","kind":"commit|revert|merge|branch|resync","branch":"...","head":"<hash>","author":"...","message":"...","time":<ms>}`.
Cevap değildir, `rid` taşımaz. `resync`: tampon taştı, olay kaçmış olabilir; listeyi yeniden çek. Bu kare olmadan da eski
istemciler çalışır (bilinmeyen `t` yok sayılır).

## Kart türleri ve dosyalar (M5)

Her tür yalnız kendi alanlarını taşır; başka alan `field "x" not allowed` ile reddedilir. Ortak: `pos {x,y}`, `size {w,h}`,
`color` (dize). Türler: `link` (`url` boş ya da http/https, en çok 2048 bayt; `title`; `description`; `image` önizleme adresi, http/https, en çok 2048 bayt; `site` en çok 120 bayt), `swatch`
(`value` = `#rgb`, `#rrggbb` ya da `#rrggbbaa`; `title`), `boardlink` (`board` pano kimliği ya da boş; `title`),
`comment` (`text`, `author` en çok 64 bayt, `resolved` bool), `image` (`hash`, `title`, `alt`, `name`), `audio`, `video`,
`file` (`hash`, `title`, `name` en çok 255 bayt). `hash`: dosya baytlarının SHA-256 değeri, 64 küçük harfli hex. Kart
şekli (op, snapshot, `pano.proto`) değişmedi; yeni türler yalnız yeni `kind` değeri ve yeni alan adlarıdır.

**Çizgi, eskiz, çizim.** `line`: `x1,y1,x2,y2,bend` (sayı, en çok 1e6), `startArrow`, `endArrow`, `dashed` (bool), `weight` (1..32),
`label`, `color`, `pos`, `size`. `sketch` (`title`) ve `drawing`: `pos`, `size`, `color` ve çizgi alanları `strokes.<id>`
(`id` 1-32 karakter). Değer `{"c":"#rgb|#rrggbb","w":0..64,"p":[x,y,...]}` (`p` çift uzunlukta, 2..4000 sonlu sayı, her biri en çok 1e6 mutlak değer)
ya da silme için `""`. İstemci op'larında bir çizgi yazma-bir-kezdir: var olan canlı çizgi yalnız `""` olur, silinen geri gelmez.
Sınırlar: kart başına 2000 çizgi alanı (tombstone dahil) ve 4 MiB. Eşzamanlı farklı çizgi eklemeleri ikisi de kalır.

**Dosya yükleme (HTTP, WebSocket dışı):**

- `POST /api/blobs?board=ID`, gövde ham bayt, `Content-Type` izin listesinde (png, jpeg, gif, webp, mp3/ogg/wav/mp4/webm/aac ses,
  mp4/webm/ogg/quicktime video, pdf, zip, düz metin, octet-stream). Cevap `201 {"hash","size","fresh":true}`; aynı bayt
  daha önce yüklenmişse `200` ve `fresh:false`. Hatalar `{"error":...}`: `400` (pano kimliği, boş gövde), `403` (köken),
  `413` (`-max-blob`, varsayılan 25 MiB), `415` (tür).
- `GET /api/blobs/HASH?board=ID` baytları döner (`404` yoksa, `400` hash biçimi bozuksa). Tür baytlardan bulunur.
- Önce yükle, sonra `card.create` ile `hash`'i yaz. Sunucu kart yaratılırken hash'in varlığına bakmaz.

## Zengin metin, eklenti (M4)

`sync` mesajında `"caps": ["ytext"]` varsa sunucu `-ytext` ile açıktır. Not kartının metni için op `card.yupdate`:
`{"type":"card.yupdate","id":"<kart>","stamp":...,"fields":{"text":"<base64 Yjs güncellemesi>"}}`. Güncelleme tek
başına yeni bir `commit` olur, kartın `y.text` listesine eklenir (snapshot'ta `cards[id].y.text` = base64 dizisi,
`seq` sırasıyla). Bayrak kapalıyken op `unknown op type` ile reddedilir.

## gRPC kapısı (M3)

Şema: [`pano.proto`](pano.proto) (paket `pano.v1`). WebSocket ile aynı op, damga ve commit modeli; aynı doğrulama.
`Op.fields` içindeki değerler JSON baytlarıdır (WebSocket'teki ham JSON ile aynı). Her çağrı `authorization: Bearer <kişisel token>` metadata'sı taşır (token `POST /api/auth/token` ya da `pano login`); yoksa `Unauthenticated`, pano izni yoksa `PermissionDenied`, hız sınırı `ResourceExhausted`. Açık akışlar erişim giderse kesilir.

**`Board.Subscribe(SubscribeRequest{board, branch, since, full}) returns (stream Update)`**
`Update`, `Snapshot`, `Commit` ya da `Synced{seq}` taşır. `since` tarihçe içindeyse yalnız `seq > since` commit'leri gelir;
dışındaysa (ya da `full`) önce `Snapshot`. Yakalama bitince bir kez `Synced`, sonra canlı commit'ler. `branch` boşsa `main`.
Tamponu dolan abone `UNAVAILABLE` ile kesilir; istemci son `seq` ile yeniden abone olur. Geçersiz pano ya da dal kimliği
`INVALID_ARGUMENT`, olmayan dal `NOT_FOUND`.

**`Board.Submit(stream Txn) returns (stream Result)`**
İlk `Txn` `board`, `branch`, `client` taşır (sonrakilerde boş). Her `Txn{cs, ops}` için `Result{cs}` döner: `Ack{seq, dup}`
ya da `Reject{reason, leader}`. `cs` sıfır olamaz; aynı `cs` tekrarında `dup`. Salt okunur kopya her yazıyı
`Reject{reason, leader}` ile reddeder. İstemci akışı kapatınca bekleyen cevaplar gelir, sonra akış biter.

**`Board.Watch(WatchRequest{board}) returns (stream VersionEvent)`**
Panonun sürüm olaylarını akıtır (alanlar WebSocket'teki `vc.event` ile aynı; `time` ms). Geçersiz pano kimliği `INVALID_ARGUMENT`.
Tampon taşarsa `kind="resync"` gelir. Kopya da sunar: liderin olaylarını iletir ve her yeniden bağlanışta bir `resync` verir.

**`Version`** servisi WebSocket'teki `vc.*` komutlarının karşılığıdır: `Commit`, `Log`, `Diff`, `Revert`,
`CreateBranch`, `ListBranches`, `Merge` (`MergeRequest.picks` ile alan alan çözüm). Hata kodları: `bad_request` INVALID_ARGUMENT, `not_found` NOT_FOUND,
`ref_moved` ve `conflict` FAILED_PRECONDITION. Sürüm kontrolü kapalı ya da kopya ise UNIMPLEMENTED.

Kod üretimi: `cd server && make proto` (protoc ile `protoc-gen-go`, `protoc-gen-go-grpc` gerekir). Üretilen kod repoda.

## İstemci kuralları (özet)

1. Yerel yazıyı hemen görünüme uygula, `cs` ver, `pending` listesine koy, gönder.
2. `commit` gelince `confirmed` durumuna `seq` sırasıyla uygula. Kendi `cs`'imizse `pending`'den çıkar.
   Başkasınınsa görünüme de uygula (damgalar sayesinde kendi yeni yazılarımız kazanmaya devam eder).
3. `seq` boşluğu görürsen bağlantıyı kapat, yeniden bağlan, `since` ile iste.
4. `reject`, `ack` ya da snapshot ile bir bekleyen işlem elenirse görünümü `confirmed + pending`'den yeniden kur.
5. Yeniden bağlanınca `hello` + bekleyen tüm işlemleri (aynı `cs`'lerle) tekrar gönder.
6. Sık yazıları (sürükleme, yazı yazma) ağda `throttle` et (varsayılan 60 ms); bırakınca son değeri hemen gönder.

## Test vektörleri

`protocol/testdata/merge-vectors.json`: kurulum op'ları, "eşzamanlı" op kümesi (her sırayla uygulanır)
ve beklenen son görünüm. Go (`server/internal/doc`) ve TypeScript (`web/src/sync`) aynı dosyayı çalıştırır.
