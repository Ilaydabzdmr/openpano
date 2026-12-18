# pano-playground

Milanote benzeri ortak pano ve gerçek zamanlı ortak düzenlemenin küçük, test edilmiş bir
playground'u. Go sunucusu, React + React Flow ön yüzü, aralarında WebSocket üzerinden JSON op'ları.

Şu an (M1) çalışan: not, başlık ve to-do kartları, kartları bağlayan kenarlar (edges), imleç ve
varlık (presence). Yol haritası: [docs/yol-haritasi.md](docs/yol-haritasi.md).

## Neyi kanıtlıyor

| Soru | Cevap | Nerede |
| --- | --- | --- |
| Herkes tek bir instance'a mı yazıyor? | Pano başına tek yazıcı (actor); sıra numarasını (seq) o verir | [docs/mimari.md](docs/mimari.md#1-pano-basina-tek-yazici) |
| Aynı anda yazanlar çakışınca ne olur? | Alan bazlı last-writer-wins, hybrid logical clock | [docs/mimari.md](docs/mimari.md#2-cakisma-alan-bazli-lww) |
| Biri silerken öbürü düzenlerse? | Silme kalıcıdır (tombstone); normal bir işlem kartı geri getiremez | [docs/mimari.md](docs/mimari.md#3-silme-tombstone) |
| Yarım kalan işlem? | Transaction: ya hep ya hiç | [docs/mimari.md](docs/mimari.md#4-transaction) |
| Sunucu çökerse? | Write-ahead log + snapshot, CRC, `kill -9` testi | [docs/mimari.md](docs/mimari.md#5-write-ahead-log) |
| Bağlantı koparsa? | Optimistic istemci, seq ile eksik op'ları ister | [docs/mimari.md](docs/mimari.md#6-istemci) |
| Eski bir hâle dönülebilir mi? | Commit, log, alan bazlı diff, revert (tek transaction, geri alma da bir commit); silinen kart aynı id ile döner | [docs/mimari.md](docs/mimari.md#7-geri-getirme-restore-karari-m2) |
| Pano dallanabilir mi? | Dal ayrı bir canlı pano (kendi actor ve WAL'ı); alan bazlı üç yönlü merge, çakışma listesi ya da LWW | [docs/mimari.md](docs/mimari.md#8-versiyonlama-depo-dal-merge-m2) |
| Merge çakışması nasıl çözülür, başkası commit atınca görürüm mü? | Geçmiş panelinde alan alan seçim (`picks`); commit, merge ve dal olayları `vc.event` (WS) ve `Board.Watch` (gRPC) ile açık sekmelere ve kopyalara anında gider | [docs/mimari.md](docs/mimari.md#8-versiyonlama-depo-dal-merge-m2) |
| Commit ve dallar çökmeye dayanır mı? | İçeriğe göre adreslenen nesne deposu (SHA-256), önce nesne sonra ref, atomik yazım; `kill -9` + `fsck` testi | [docs/mimari.md](docs/mimari.md#8-versiyonlama-depo-dal-merge-m2) |
| Tarayıcı dışından yazılıp okunabilir mi? | gRPC kapısı: `Board.Subscribe` (commit akışı, `since` ile devam) ve `Board.Submit` (çift yönlü); WebSocket ile aynı doğrulama ve aynı actor | [protocol/PROTOCOL.md](protocol/PROTOCOL.md#grpc-kapisi-m3) |
| Okuma ölçeklenir mi, tek yazıcı bozulur mu? | Salt okunur kopya (`-replica-of`): lideri `Subscribe` ile izler, yazmayı lider bilgisiyle reddeder; lider düşerse kaldığı `seq`'ten devam eder | [docs/mimari.md](docs/mimari.md#9-grpc-kapisi-ve-salt-okunur-kopya-m3) |
| Yavaş abone sistemi yavaşlatır mı? | Hayır: tamponu dolan abone kesilir (`UNAVAILABLE`), `since` ile geri döner | [docs/mimari.md](docs/mimari.md#9-grpc-kapisi-ve-salt-okunur-kopya-m3) |
| Aynı notu iki kişi aynı anda yazarsa? | `-ytext`: not metni Yjs CRDT'si; sunucu birleştirmez, sıralar, WAL'a yazar, yayar; sürüm ve kopya aynı listeyi taşır, revert metni geri getirir, merge iki tarafın metnini birleştirir | [docs/mimari.md](docs/mimari.md#10-zengin-metin-yjs-m4) |
| Sütun, tablo, belge, harita? | Sütun çocukları `parent` + `order` (kesirli indeks) alanlarıyla sıralanır, CRDT yok; tablo hücre başına alandır; belge Yjs yolunu paylaşır; harita yalnız koordinat tutar | [docs/mimari.md](docs/mimari.md#12-sütun-tablo-belge-ve-harita-m5-parça-2) |
| Dosya ve bağlantı kartları nasıl tutulur? | Kart yalnız alanlarını ve dosyanın SHA-256'sını taşır; baytlar panonun içerik adresli deposunda (`POST /api/blobs`, tekilleştirme, boyut ve tür sınırı). Her tür kendi alan listesini bildirir | [docs/mimari.md](docs/mimari.md#11-kart-türleri-ve-dosyalar-m5-parça-1) |
| Aynı eskize iki kişi aynı anda çizerse? | Her çizgi kendi alanı (`strokes.<id>`), yazma-bir-kez; silme tombstone. İkisinin çizgisi de kalır; sınırlar sunucuda | [docs/mimari.md](docs/mimari.md#13-çizgi-eskiz-ve-çizim-m5-parça-3) |

Mesaj biçimi: [protocol/PROTOCOL.md](protocol/PROTOCOL.md).

## Gerekenler

- Go 1.26 veya üstü
- Node 22 veya üstü, npm
- Tarayıcı testleri için Chrome ya da Playwright'ın Chromium'u

## Çalıştırma

İki terminal:

```sh
# 1. sunucu (WebSocket + sağlık kontrolü), port 8787, veri ./data altında
cd server
go run ./cmd/panod

# 2. ön yüz (Vite dev sunucusu), port 5173
cd web
npm install
npm run dev
```

İlk açılışta kayıt ekranı çıkar: ilk hesap yönetici olur. Başka biri için ya `panod -open-registration`
ile açık kayıt, ya da yöneticinin hesap açması gerekir. Aynı panoyu iki tarayıcı profilinde dene: panoyu
ilk açan sahibi olur, ikinci kullanıcı kapıyı çalar, sahip sağ üstteki kutudan "İçeri al" der.
Adres: <http://localhost:5173/?board=demo> (`board` yoksa pano seçme formu çıkar).

Tek süreçte (derlenmiş ön yüzü sunucu sunar):

```sh
cd web && npm run build
cd ../server && go run ./cmd/panod -static ../web/dist   # http://127.0.0.1:8787
```

Sunucu bayrakları: `-addr` (127.0.0.1:8787), `-data` (./data), `-static`, `-origins`
(izin verilen WebSocket origin kalıpları), `-snapshot-every` (1000 commit), `-ytext` (not metni için Yjs; varsayılan kapalı), `-max-blob` (bir dosya yüklemesinin sınırı, 25 MiB).
Kimlik ve erişim: `-open-registration` (herkes hesap açabilsin; kapalıyken yalnız ilk hesap ve yöneticinin açtıkları),
`-trust-proxy` (ters vekilin arkasında `X-Forwarded-*` oku), `-leader-token-file` (kopya: liderin yönetici token'ı; ya da
`PANO_LEADER_TOKEN`), hız sınırları `-limit-ops` (200/sn), `-limit-blobs` (60/dk), `-limit-knocks` (6/dk), `-limit-logins`
(20/dk); 0 sınırı kapatır. Hesaplar `<data>/.auth/` altındadır. Kapı izinleri bellektedir, sunucu açılınca konuklar yeniden
kapıyı çalar. Eski (hesaplardan önceki) panoların sahibi yoktur: yalnız yönetici girer, başkası kapı çalar, yönetici devredebilir.
Ayrıntı: [docs/mimari.md](docs/mimari.md#14-kimlik-kapı-çalma-ve-hız-sınırı-m6-parça-2).

## Komut satırı (pano) ve gRPC

`panod` WebSocket'in yanında gRPC dinler (`-grpc-addr`, varsayılan `127.0.0.1:8788`, boş bırakılırsa kapalı).
gRPC ve CLI kişisel token ister: önce `./pano login -u ad` (parola `PANO_PASSWORD` ya da stdin; token
`~/.config/pano/token`, 0600; `PANO_TOKEN` onu ezer), `./pano logout` çıkarır. Açık ağda TLS sonlandırıcı koy.

```sh
cd server && go build -o pano ./cmd/pano       # --addr ya da PANO_ADDR ile adres
./pano watch oda                       # commit'leri canlı izle (-n 5: beş commit sonra çık, --since 40)
./pano apply op.json                   # {"board":"oda","ops":[...]} ya da yalın op dizisi; damgasız op damga alır
./pano export oda > oda.json           # görünen kartlar ve kenarlar
./pano import yeni < oda.json          # birleştirir: olmayanı yaratır, olana alan yazar
./pano commit oda -m "ilk hâl"         # sürüm kaydı
./pano log oda                         # --json ile makine okuması için
./pano revert oda <commit|dal>
./pano branch oda deneme            # dal aç; ./pano branch oda listeler
./pano merge oda deneme --into main     # çakışmayı yalnız bildirir; --strategy ya da --pick card/ab/text=theirs ile çözülür
```

Salt okunur kopya: `panod -addr :8789 -grpc-addr 127.0.0.1:8790 -data ./kopya -replica-of 127.0.0.1:8788`.
Aynı makinede ayrı `-data` ve ayrı adresler gerekir.

`.proto` değişirse üretilen Go kodu yenilenir (üretilen dosyalar repoda, derlemek için protoc gerekmez):

```sh
# bir kerelik: protoc, protoc-gen-go, protoc-gen-go-grpc PATH'te olmalı
go install google.golang.org/protobuf/cmd/protoc-gen-go@latest
go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@latest
cd server && make proto
```

## Testler

```sh
# sunucu: birim, simülasyon, WebSocket ve kill -9 testleri (race detector açık)
cd server && go test -race ./...

# ön yüz: birleştirme kuralları, istemci motoru, rastgele yakınsama
cd web && npm test

# iki tarayıcı sekmesiyle uçtan uca (sunucuları kendisi başlatır; 5173 ve 8787 boş olmalı)
cd web && PW_CHANNEL=chrome npm run e2e     # sistem Chrome'u ile
cd web && npm run e2e                       # Playwright'ın kendi Chromium'u ile (npx playwright install chromium)
cd web && PW_CHANNEL=chrome npm run e2e:ytext   # yalnız Yjs spec'i (e2e sunucusu zaten -ytext ile açılır; kapatmak için PANO_NO_YTEXT=1)
```

Birleştirme kuralları iki dilde yazıldı ve aynı test dosyasıyla sınanıyor:
[protocol/testdata/merge-vectors.json](protocol/testdata/merge-vectors.json).

## Düzen

```
server/     Go modülü
  cmd/panod        sunucu programı
  internal/doc     veri modeli, doğrulama, birleştirme kuralları (I/O yok)
  internal/wal     write-ahead log + snapshot
  internal/board   pano başına actor, yayın, resync
  internal/ws      WebSocket kapısı
  internal/grpc    gRPC kapısı (Board, Version) ve pb/ (üretilen kod)
  internal/replica salt okunur kopyanın lideri izleyen döngüsü
  cmd/pano         komut satırı istemcisi
  e2e              gerçek ikili dosyayla kill -9 testi
web/        Vite + React + TypeScript
  src/sync         istemci motoru (arayüzsüz) ve testleri
  src/ui           React Flow arayüzü
  e2e              Playwright testleri
protocol/   mesaj şeması belgesi ve ortak test vektörleri
docs/       mimari, kararlar, yol haritası
```

## Sınırlar

Kimlik, kapı çalma ve hız sınırı var (WS, blob, gRPC); OAuth, parola sıfırlama ve TLS yok, izinler bellekte. Ayrıntı:
[docs/mimari.md](docs/mimari.md#bilinen-sinirlar).

## Lisans

MIT, bkz. [LICENSE](LICENSE).
