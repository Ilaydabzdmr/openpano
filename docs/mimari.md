# Mimari ve kararlar (M1 - M6)

Bu belge neyin neden öyle yapıldığını anlatır. Mesaj biçimi için [protocol/PROTOCOL.md](../protocol/PROTOCOL.md).

```
 tarayıcı A ──┐                          ┌─> WAL (fsync)  ─> snapshot
 tarayıcı B ──┼─ WebSocket ─> ws ─> inbox ─> pano actor (tek goroutine) ─> yayın ─> A, B, C
 tarayıcı C ──┘                          └─> bellekteki durum (doc.State)
```

## 1. Pano başına tek yazıcı

"Herkes tek bir instance'a mı yazıyor?" Evet, ama tek sunucu değil, **pano başına tek yazıcı**: her pano için
bir goroutine (actor) var. Bütün istemcilerin işlemleri onun gelen kutusuna (inbox) düşer; actor sırayla

1. doğrular,
2. `seq` verir,
3. WAL'a yazıp `fsync` eder,
4. durumu günceller,
5. herkese yayınlar.

Neden böyle:

- **Total order tek yerde karar verilir.** `seq` panonun tek gerçek sırasıdır. Resync ("son gördüğüm 41, gerisini ver"),
  WAL yeniden oynatma ve yedekleme hep buna dayanır. Dağıtık sıra uzlaşması (consensus) gerekmez.
- **Kilit yok.** Durum yalnız actor'a ait; paylaşılan bellek, mutex ve yarış (race) yok. `go test -race` bunu doğrular.
- **Ölçek birimi pano.** İki pano birbirinden bağımsız; ileride panoları süreçlere dağıtmak (shard) için tek şart
  "bir pano aynı anda tek süreçte yaşar".
- Bedeli: bir panonun yazma hızı tek çekirdeğe ve diskin fsync hızına bağlı. Bunu **group commit** hafifletir:
  actor gelen kutusunda biriken işlemleri bir turda alır, hepsini tek `write` + tek `fsync` ile yazar, sonra yayınlar.
  "Tampon + sabit tick mi?" sorusunun cevabı: sabit tick yok, tampon "diskin meşgul olduğu süre" kadar kendiliğinden birikir
  (en çok 256 olay/tur). Yük yoksa gecikme tek fsync, yük varsa fsync maliyeti işlemlere bölüşülür.
- Yavaş okuyucu yazıcıyı geciktirmez: her istemcinin sınırlı bir giden kuyruğu var; dolarsa istemci kesilir ve resync ister.

İmleç ve varlık (presence) de aynı actor'dan geçer ama `seq` almaz ve diske yazılmaz.

## 2. Çakışma: alan bazlı LWW

Her istemcinin doğrudan veritabanına yazdığı ilk tasarımda kart bazında last-write-wins vardı: biri kartı taşırken öbürü yazıyı değiştirirse
sonradan gelen **bütün kartı** ezerdi. Burada birleştirme birimi **alan**:

- Kartın her alanı (`pos`, `text`, `title`, `items`, `color`, `size`) ayrı bir LWW kaydı: `{değer, damga}`.
- İşlem içindeki her alan kendi damgasıyla yalnızca **aynı alandaki daha eski** yazıyı geçer.
- Böylece "A taşıdı, B yazıyı düzenledi" iki yazı da kalır. "A ve B aynı yazıyı düzenledi" ise damgası büyük olan kalır.

**Damga = hybrid logical clock** (duvar saati ms, sayaç, istemci id'si):

- Duvar saati insanın "sonra yaptım"ına yakın sonuç verir; sayaç aynı milisaniyedeki yazıları ayırır.
- İstemci gördüğü her damgayı `observe` eder; böylece bir şeyi gördükten sonra yaptığı düzenleme, o şeyin damgasından büyük olur
  (nedensellik korunur) ve saati yavaş bir istemci sürekli kaybetmez.
- Eşitlikte istemci id'si karar verir, yani sonuç her yerde aynıdır (deterministik).
- Saati ileri duran ya da kötü niyetli istemci herkesin yazısını ezebilir; bu yüzden sunucu şimdiki zamandan 5 dakikadan
  fazla ileri damgayı reddeder.

Birleştirme işlemi **idempotent** (aynı op iki kez uygulanırsa fark yok) ve nedensel sırada gelen op'lar için
**değişmeli** (concurrent op'ların uygulanma sırası sonucu değiştirmez). Bu, `merge-vectors.json` testinde her
permütasyon denenerek sınanıyor.

Bilinen sınır: `items` (to-do maddeleri) tek alan. İki kişi aynı anda farklı maddeleri işaretlerse biri kaybolur.
Madde başına alan ya da CRDT sonraki iş (yol haritası M4/M5). Aynı şekilde yazı alanları tek LWW değeri;
aynı notu iki kişi aynı anda yazarsa biri kazanır (not kartı için `-ytext` ile CRDT var, bölüm 10).

## 3. Silme: tombstone

İlk tasarımdaki hata: biri silerken öbürü düzenleyince silinen kart geri geliyordu (düzenleme "kartı upsert ediyordu").
Burada:

- `card.delete` kartın üzerine bir **tombstone** koyar ve alanlarını atar. Kart sonradan hiçbir op ile canlanmaz:
  ne eski ne yeni damgalı düzenleme, ne aynı id ile `card.create`.
- Tombstone'a gelen `card.set` hata değil, **etkisiz** op'tur (işlem kabul edilir, durum değişmez). Böylece bağlantısı
  kopuk istemcinin sonradan gelen düzenlemesi sessizce yutulur ve istemci silmeyi delta ile öğrenir.
- Silinen kartın kenarları otomatik gizlenir (görünürlük kuralı: kenar canlı ve iki ucu canlı). Sunucu ayrıca kenar
  silme op'u üretmez; bu hem basit hem yakınsar.
- Kenar oluştururken uçlardan biri silinmişse işlem reddedilir (A silinmiş karta bağlantı çizmeye çalışırsa kart + kenar
  birlikte geri alınır).

Neden "silme her zaman kazanır" ve damgaya bakmıyoruz: "silme ile sonraki düzenleme" için iki makul davranış var,
(a) damgası büyük olan kazanır (silmeyi düzenleme geri alabilir), (b) silme kalıcı. (a)'da kartın canlı/ölü durumu
op sırasına bağlı kalır ve silinen kartın alanlarını tutmak gerekir. (b) basit, yakınsaması ispatlı ve istenen hatayı
kökten kapatır. Eski commit'e dönünce silinmiş bir kartın nasıl geri geldiği M2 kararıdır, bölüm 7.

Bedel: tombstone'lar şimdilik silinmiyor (kart başına birkaç yüz bayt). Sıkıştırma (GC), tüm istemcilerin belli bir
`seq`'i geçtiği bilindiğinde yapılabilir; M2 ile birlikte düşünülecek.

## 4. Transaction

Bir `txn` mesajındaki op'lar atomik:

- **Doğrulama önce, hepsi için.** `doc.Validator` işlemi, o ana kadar uygulanmış durum ve aynı group-commit turunda daha önce
  kabul edilmiş işlemlerin etkisi üzerinde baştan sona dener (aynı işlemde yaratılan kart sonraki op'ta görülür). Bir op
  başarısızsa işlemin hiçbir etkisi hatırlanmaz.
- **Uygulama hata veremez.** Doğrulanmış işlem `State.Apply` ile koşulsuz uygulanır; yarım uygulama yolu yok.
- **Reddedilen işlem `seq` tüketmez** ve WAL'a girmez.
- WAL'a bir işlem tek kayıt olarak yazılır; yarım yazılmış kayıt CRC'den geçemez, yani işlemin yarısı asla geri yüklenmez.

Sınır: işlem tek panoyla sınırlı (çok panolu işlem yok).

## 5. Write-ahead log

Sıra katıdır: **önce diske, sonra bellek, sonra yayın.** İstemci bir `commit` görüyorsa o değişiklik `fsync` edilmiştir.

Pano başına dizin (`-data/<pano-id>/`):

| Dosya | İçerik |
| --- | --- |
| `wal.log` | 8 bayt sihirli sayı `PANOWAL1`, sonra kayıtlar |
| `snapshot.json` | `seq` anındaki tüm durum (atomik: `.tmp` yaz, fsync, `rename`, dizini fsync) |
| `wal.corrupt-<ns>` | WAL kuyruğundan kesilip atılan bozuk baytlar (inceleme için saklanır) |

Kayıt biçimi:

```
uint32 LE  payload uzunluğu
uint32 LE  CRC-32C(payload)
payload    JSON: doc.Commit {seq, client, cs, at, ops}
```

Yeniden oynatma (recovery):

1. `snapshot.json` varsa yükle (`seq = S`).
2. `wal.log`'u baştan oku. Kayıt eksik, uzunluk saçma (> 16 MiB), CRC yanlış ya da JSON çözülemiyorsa **log orada biter**.
   `seq ≤ S` olan kayıtlar atlanır (snapshot zaten kapsıyor); sıradaki `seq` tam `S+1` değilse log orada biter (boşluk = hasar).
3. Geçerli son bayttan sonrası kesilir (önce `wal.corrupt-*` dosyasına kopyalanır), `fsync`, ve log tekrar eklemeye hazır.

Snapshot: her `-snapshot-every` (varsayılan 1000) commit'te. Önce snapshot atomik yazılır, sonra log kırpılır.
İkisinin arasında çökme zararsız: log'da snapshot'ın kapsadığı kayıtlar kalır, oynatma bunları atlar. Test: `TestCrashBetweenSnapshotAndTrim`.

Neden CRC-32C ve "ilk bozukta dur": çökmede yalnızca **kuyruk** yarım kalabilir (yazma sırayla yapılır). Ortadaki bozulma disk arızasıdır;
yine de ilk bozuk kayıttan sonrasını güvenle yorumlayamayız (sıra bağımlı), o yüzden durup baytları saklıyoruz.

Doğrulama: `server/e2e` testi gerçek ikili dosyayı başlatıp işlem sürerken `SIGKILL` gönderir, yeniden başlatır ve
(a) onaylanan her işlemin durumda olduğunu, (b) uçuştaki işlemin ya bütün ya hiç olduğunu kontrol eder; 5 çökme turu, snapshot'lar araya girerek.

Sınır: `fsync` yalnız dosya sistemi ve disk yalan söylemiyorsa dayanıklılık verir. Snapshot şu an actor içinde eşzamanlı yazılıyor
(büyük panolarda yazıcıyı kısa süre durdurur); arka plana almak sonraki iş.

## 6. İstemci

`web/src/sync/client.ts` arayüzden bağımsız (React yok):

- **confirmed**: sunucunun söylediği durum (snapshot + `seq` sırasıyla commit'ler).
- **pending**: henüz cevaplanmamış kendi işlemlerimiz (`cs` numaralı).
- **view**: ekranda görünen = confirmed + pending (iyimser, optimistic).

Her alan yazısı kendi damgasını taşıdığı için uzaktan gelen op **doğrudan görünüme birleştirilir**; bekleyen yazılarımızı
yeniden sıraya dizmek (rebase) gerekmez, damgası büyük olan kazanmaya devam eder. Görünüm yalnız bir bekleyen işlem
uygulanmadan ortadan kalkınca (reddedildi, ya da `ack dup`) `confirmed + pending`'den yeniden kurulur.

Bağlantı kopunca üstel geri çekilmeyle (400 ms .. 5 sn) yeniden bağlanır: `hello(since = confirmed.seq)`. Sunucu bellekteki son
5000 commit'ten delta verir; yetmezse ya da `since` sunucunun ilerisindeyse snapshot. Bekleyen işlemler aynı `cs`'lerle tekrar
gönderilir; sunucu `cs`'yi tanıyıp çift uygulamaz.

**Throttle**: sürüklerken konum ve yazı yazarken metin `update()` ile görünüme anında uygulanır, ağa en çok 60 ms'de bir
(o sırada dokunulan tüm kartların son değeriyle tek işlemde) gider. Bırakınca (`flush`) kesin değer hemen gönderilir. Değişiklikten
sonra sabit bir süre bekleyip tek yazan debounce yerine bu: sürüklerken diğerleri de hareketi canlı görür, ama WAL'a olay başına değil
en çok 60 ms'de bir işlem gider.

## 7. Geri getirme (restore) kararı, M2

Soru: revert ya da bir commit'e dönüş, tombstone'lu bir kartı nasıl geri getirir?

- **Yeni id** seçeneği: kart başka kimlikle yeniden yaratılır. Basit, ama kenarlar eski id'ye bağlı kalır (yeniden
  bağlamak gerekir), kartı ve geçmişteki halini kimse "aynı kart" diye izleyemez, iki dal aynı kartı geri getirirse
  birleşirken iki ayrı kart çıkar (merge'de aynı kart olduğu bilgisi kaybolur).
- **Id korunur, yalnız sunucunun üretebildiği `card.restore` / `edge.restore` işlemi** seçeneği: bu seçildi.

Kurallar:

1. Normal op'lar (`card.set`, `card.create`) tombstone'u asla kaldırmaz; yukarıdaki "silinen kart canlanmaz" garantisi
   istemciler için aynen geçerli.
2. `card.restore` yalnız sunucu kodunun (revert, checkout, merge) ürettiği bir op'tur. Doğrulayıcı (`Validator`) normal
   istemci modunda onu "unknown op type" diye reddeder. Sunucu op'larının damgası `$server`, `$` işareti istemci id
   desenine uymaz, yani hiçbir bağlantı bu kimliği taşıyamaz.
3. Restore, silme damgasından büyük bir damga taşır ve kartın **tüm alanlarını** getirir (silme alanları attığı için
   eski değerler tombstone'da yoktur). Kartta `revived` damgası tutulur; restore'dan eski damgalı bir `card.delete`
   artık kazanamaz. Sıra yine tektir (`seq`), yani istemciler aynı sonuca varır.
4. Revert'in ürettiği damga, durumdaki en büyük damgadan büyüktür (sunucu saati ile durumun en büyüğünden hangisi
   büyükse onun üstü), bu yüzden revert o anda durumda olan her yazıyı geçer.
5. `null` değerli alan (yalnız sunucu op'larında) "alanı kaldır" demektir: eski commit'te olmayan bir alan (sonradan
   eklenen renk gibi) revert ile gerçekten kalkar. İstemci görünümü `null`'ı yok sayar.
6. Eski bir istemci `card.restore`'u tanımaz. Bu yüzden sync mesajı `caps: ["vc"]` bildirir ve versiyonlamaya
   yönelik her şey bu yeteneğe bağlıdır (PROTOCOL.md).

## 8. Versiyonlama: depo, dal, merge (M2)

**Depo** (`server/internal/vcs`), panonun dizininde `objects/` ve `refs/` olarak durur. Nesne dosyası
`<tür> <uzunluk>\0<içerik>` biçimindedir, SHA-256 ile adreslenir (`objects/ab/cdef...`); okurken hash yeniden
doğrulanır. Üç tür: `blob` (bir kartın ya da kenarın içeriği, görsel baytları için de aynı API: `PutBlob/GetBlob`),
`tree` (sıralı blob hash listesi, tombstone dahil), `commit` (`tree`, `parents`, `author`, `message`, `time`, `seq`).
İstemci işaretleri ve `seq` ağaca girmez; durum değişmediyse ağaç hash'i de değişmez, aynı nesne ikinci kez yazılmaz.

**Yazma sırası ve çökme.** Nesne dosyası önce geçici dosyaya yazılır, `fsync`, `rename`, sonra dizin `fsync`.
Sıra: önce bütün nesneler, **en son ref**. Süreç arada ölürse ref eski commit'i gösterir, yetim nesne zararsızdır.
`Repo.Fsck` bütün commit zincirini ve nesnelerini okuyup hash'lerini doğrular; `kill -9` testi bunu çalıştırır.

**Ref ve CAS.** `refs/<ad>` bir dosyadır, içinde commit hash'i. Taşıma compare-and-swap ile: beklenen eski değer
(`""` = "olmamalı") tutmuyorsa temiz bir `ref_moved` hatası döner. CAS tek süreç içinde mutex ile korunur; aynı veri
dizinini iki süreç açarsa korunmaz (sınır, aşağıya bakın). 30 eşzamanlı commit testi hiçbirini kaybetmez.

**Nesneleri kim yazar.** Panonun durumu actor içinde `Inspect` ile okunup yalnız ağaca çevrilir (`Prepare`, saf CPU).
Dosyaya yazma (fsync'li) actor'ün **dışında** yapılır, böylece commit almak canlı düzenlemeyi bekletmez.

**Revert.** Hedef içeriğe göre şimdiki durumdan op listesi üretilir (`Reconcile`) ve tek bir sunucu transaction'ı
olarak `Board.Exec` ile actor'e verilir; herkes onu normal bir `commit` mesajı olarak görür. Sonra bu hâl yeni bir
commit olarak kaydedilir (ebeveyni önceki uç). Aynı hedefe ikinci revert 0 op üretir.

**Dal.** Ana dal panonun kendisidir (`<veri>/<pano>`). Başka bir dal `<veri>/<pano>/branches/<ad>` altında ayrı bir
canlı panodur (kendi actor'ü, WAL'ı, snapshot'ı); depo (nesneler, ref'ler) ortaktır. Dal açılırken dizin geçici
yerde snapshot ile kurulup `rename` edilir, ref **en son** yaratılır; ref'siz kalan dizin çökme artığıdır ve yeniden kurulur.
Kaynak commit hash'i ise dal tam oradan başlar; kaynak dal adı ise kaynağın **canlı** hâlinden, ve o hâl yeni dalda
bir commit olarak kaydedilir (kaynak ref ilerlemez).

**Merge.** `doc.Merge3(base, ours, theirs)`: ortak ata, iki uç. Her alan için: yalnız bir yan değiştirdiyse o alınır
(bir yan taşıyıp öbürü yazıyı değiştirdiyse ikisi de kalır), ikisi aynı değeri yazdıysa o, ikisi farklı yazdıysa
**çakışma**. Bir yan sildi öbürü değiştirdiyse de çakışma. Strateji boşsa çakışma listesi döner ve hiçbir şey
uygulanmaz; `ours`, `theirs` ya da `lww` (damgası yeni olan) seçilirse sonuç tek transaction ile uygulanır ve iki
ebeveynli bir merge commit'i yazılır. Ortak ata: ortak atalar arasında başkasının atası olmayanlardan en yeni olan.

**Alan alan çözüm (M6).** Çakışma listesi her kalem için `ours` ve `theirs` değerini taşır. Çağıran `picks` ile
(`{kind, id, field, side}`, `side` = `ours` | `theirs`; bir yan sildi öbürü değiştirdiyse `field` boş) kalem kalem seçer;
`doc.Merge3Picks` seçimi stratejiden önce uygular, seçilmeyen çakışma kalırsa **hiçbir şey uygulanmaz** (tutarlılık: yarım
birleştirme yok). Seçimi tanınmayan `side` olan istek `bad_request`. Arayüz: Geçmiş panelinde her çakışma için iki seçenek,
hepsi seçilince "Seçimleri uygula"; aynı `merge` komutu `picks` ile yeniden gider. Seçim ile merge arasında dal ilerlediyse
yeni çakışmalar yeniden listelenir.

**Canlı bildirim (M6).** `board.Hub` pano kimliğine göre bir olay yolu (`Watchers`) tutar. `vcs.Service`, commit, revert, merge
ve dal açma bitince `VersionEvent{board, kind, branch, head, author, message, time}` yayınlar (`kind`: `commit`, `revert`,
`merge`, `branch`, `resync`). Yayın **asla bloklamaz**: izleyicinin tamponu 64; dolarsa olay atılır ve yer açılınca tek bir
`resync` kuyruğa girer ("bir şey kaçırdın, listeyi yeniden çek"). WebSocket kapısı bağlantıya `vc.event` karesi iter
(her bağlantı kendi panosunun tüm dallarındaki olayları alır; `branch` alanı hangisi olduğunu söyler); gRPC'de `Board.Watch`
aynı olayları akıtır. İstemci olayı alınca log ve dal listesini yeniler (150 ms'de birleştirir); WS yeniden bağlanınca da yerelde
bir `resync` üretir.

## 9. gRPC kapısı ve salt okunur kopya (M3)

**Kapı.** `internal/grpc`, `internal/ws` ile yan yana duran ikinci bir kapıdır. Doğrulama ve sıralama kopyalanmadı:
gRPC istemcisi de bir `board.Client` olarak actor'a katılır, actor'un JSON mesajlarını (`sync`, `commit`, `ack`, `reject`)
protobuf'a çevirir. İki kapıdan gelen yazılar aynı sıraya girer; testler WebSocket'ten yazılanı gRPC'den ve tersini görür.
gRPC istemcileri `Hidden` işaretlidir: presence ve imleç listesinde görünmezler.

**Akış.** `Subscribe` bir `Update` akışıdır (snapshot, commit ya da `Synced`). Yalın commit akışı yetmezdi: `since`
tarihçenin dışındaysa (yeni kopya, çok eski istemci) önce snapshot gerekir. `Synced` yakalama bitince bir kez gelir.
`Submit` çift yönlüdür: her `Txn` için bir `Result` (ack ya da reject) döner; ack'i kendi commit'imizin yankısından
eşleriz. İstemci akışı kapatınca bekleyen cevaplar (en çok 10 sn) boşaltılır.

**Geri basınç (backpressure).** Her abonenin sınırlı bir tamponu var. Dolarsa actor bu aboneyi keser, hiç beklemez;
abone `UNAVAILABLE` alır ve `since` ile devam eder. Bir yavaş abone diğerlerini ya da yazıcıyı geciktiremez.
Bağlam iptali ve sunucu kapanışı aboneyi temiz çıkarır (`GracefulStop`, 2 sn sonra `Stop`).

**Salt okunur kopya.** `panod -replica-of lider`, her pano için bir takipçi (follower) açar: lidere `Subscribe` eder,
snapshot gelirse `Reset` (yerel WAL'a snapshot yazar, bağlı istemcileri keser), commit gelirse `Replicate`.
`Replicate` yalnız `seq == yerel_head+1` kabul eder; tekrar atlanır, boşluk hata verir ve akış yeniden kurulur.
Böylece tek yazıcı kuralı bozulmaz: sıra numarasını yalnız lider verir, kopya onu aynen uygular. Kopya yazmayı
`reject{readonly:true, leader, leaderWs}` ile reddeder ve `readonly` yeteneğini bildirir. Lider düşerse takipçi
100 ms'den 3 sn'ye artan beklemeyle yeniden dener ve kendi `seq`'inden devam eder; kopya yeniden başlarsa da kendi
WAL'ından başlar. Kopya da `Subscribe` sunar (art arda kopya).

Kopya sürüm komutlarını sunmaz ama **olayları iletir**: takipçi, liderin `Board.Watch` akışını açar ve gelen olayları kendi
hub'ına yayınlar (`Follower.Publish`), böylece kopyaya bağlı sekmelerin Geçmiş paneli de canlı yenilenir. Akış her (yeniden)
bağlanışta bir `resync` yayınlar; lider düşünce kaçan olayın telafisi budur.

Kararlar: kopya yalnız ana dalı izler ve sürüm komutları (commit, merge) sunmaz; `Version` RPC'leri `Branch` yerine
`CreateBranch` ve `ListBranches` diye ikiye ayrıldı; gRPC'de kimlik doğrulama yok (aşağıdaki sınırlar).

## 10. Zengin metin: Yjs (M4)

`panod -ytext` açıkken not kartının metni LWW değil **Yjs** dokümanıdır. Sunucu yeni bir birleştirme yazmaz.

- **Op:** `card.yupdate`, `fields: {"text": "<base64 Yjs güncellemesi>"}`. Doğrulama: bayrak açık, kart canlı ve `note`,
  tek alan (`text`), boş olmayan geçerli base64, `MaxFieldBytes` altında. İçeriği çözmez.
- **Sıra:** güncelleme de bir `Commit` içindeki op'tur; actor `seq` verir, WAL'a yazar, yayar. Yjs güncellemeleri zaten
  değişmeli ve idempotent olduğundan sıranın doğruluğu yalnız "herkes aynı listeyi görür" demektir; bunu `seq` sağlar.
- **Durum:** `Card.Y["text"]` = güncellemeler, `seq` sırasıyla (`[][]byte`, JSON'da base64). Snapshot, WAL oynatma, sürüm
  nesnesi ve gRPC `Card.y` aynı listeyi taşır; kopya `ApplyCommit` ile aynı listeyi kurar, yakınsar.
  Kart silinince `Fields` düşer ama `Y` kalır (restore metni geri getirir). Silinmiş karta gelen güncelleme atılır.
- **İstemci:** `BoardClient.yDoc(id)` kart başına bir `Y.Doc` verir; yerel düzenleme `card.yupdate` olarak gider, gelen
  güncelleme `REMOTE` kökeniyle uygulanır (yankı yeniden gönderilmez). Yeniden bağlanınca snapshot/delta aynı listeyi
  idempotent uygular. Sunucu `caps: ["ytext"]` bildirmezse not eski `text` LWW alanıyla çalışır.
- **Eski notlar:** düz `text`'i olan not ilk açılışta, `clientID = 1` sabit kimlikli bir doküman gibi tohumlanır; iki sekme
  aynı anda tohumlarsa aynı kayıt iki kez gelir ve Yjs birini yok sayar.
- **Düz `text` yansısı:** istemci yazmayı bıraktıktan 1 sn sonra (ya da odak çıkınca) `text` LWW alanını Y metninin düz
  hâliyle günceller. Amaç: commit diff'inde okunur bir şey görünsün, `-ytext`'siz sunucuya dönülürse metin kalsın.

**Versiyonlama ile ilişki (karar, M6).** Y listesi sürümün parçası ve revert/merge onu da geri getirir.

- `commit` ve `dal`: kart blob'u `Card`'ın JSON'u olduğundan `y` içinde; ek depolama yok (`TestVersionKeepsRichText`).
- `diff`: yalnız düz `text` yansısını gösterir (Y baytları göstermek anlamsız).
- **Yeni op: `card.yreset`.** Yalnız sunucu üretir (`$server` damgası; istemciden gelirse `unknown op type`). `fields: {"text": [base64, ...]}`
  kartın Y listesini **değiştirir**; boş liste listeyi siler. `Reconcile` (revert ve merge'ün ortak yolu) hedef içerikteki Y
  listesi canlıdan farklıysa kart başına, alan başına bir `card.yreset` üretir. Silinmiş kartın Y'si `restore` ile birlikte geri gelir.
- **Neden böyle.** İki yol vardı: (a) istemci, eski metne götüren ters bir Yjs güncellemesi üretir; (b) sunucu listeyi eski
  listeyle değiştirir. (a) geri almayı o an bağlı bir istemciye bağlar ve sunucu tek başına revert yapamaz; (b) tek başına çalışır.
  Sürümde Y zaten saklı olduğundan (b) ek depolama istemez. Sunucu yine Yjs'i çözmez, listeyi opak bir küme olarak ele alır.
- **Merge = birleşim.** Yjs güncellemeleri değişmeli ve idempotent olduğundan iki tarafın listesinin birleşimi (önce bizimki,
  tekrarsız) doğru Yjs birleşimidir. Hiçbir taraf kaybolmaz (`TestMergeUnionsRichTextOfBothBranches`). Tek istisna: düz `text`
  yansısı çakışıp biri seçilmişse (pick ya da strateji) seçilen tarafın listesi kazanır; yoksa ekranda seçilmeyen taraf görünürdü.
- **İstemci.** Bir Yjs dokümanı güncelleme "unutamaz"; bu yüzden `card.yreset` gelince istemci `Y.Doc` nesnesini yenisiyle
  değiştirir (onaylı liste + bu istemcinin bekleyen güncellemeleri), editör `onYReset` ile yeni dokümana bağlanır.
  Yeniden bağlanmada snapshot eldeki dokümandan farklıysa (ör. araya bir revert girdi) doküman aynı yolla değişir.
- **Bedel.** Revert sırasında biri yazıyorsa o metin ezilir (geri alma "o hâle dön" demektir; sunucu "araya yazılanı koru" demez).
  Merge'de ezilen yoktur. Merge sonrası düz `text` yansısı birleşimden farklı olabilir; bir sonraki düzenlemede yansı düzelir.
  `-ytext`'siz sunucuda hiçbir şey değişmez; revert ve merge eskisi gibi `text` alanıyla çalışır.

Bilinen sınırlar: güncelleme listesi sıkıştırılmaz (sunucuda Yjs yok); büyük notta açılış, listenin tamamını uygulamak kadar
sürer. Sınır 100 bin güncelleme ya da 64 MiB; dolunca yeni güncelleme reddedilir.

## 11. Kart türleri ve dosyalar (M5, parça 1)

**Alan beyaz listesi.** Her kart türü hangi alanları taşıyabileceğini `cardSpecs` içinde bildirir
(`internal/doc/validate.go`). `pos`, `size`, `color` her türde vardır. Listede olmayan alan işlemi reddettirir. Alanın
değeri `checkFieldType` ile alan adına göre denetlenir (dize, boyut sınırı, url için http/https, `value` için hex renk,
`board` için pano kimliği, `hash` için 64 haneli küçük harfli hex). `note`, `heading`, `todo` eski geniş kümeyi korur,
çünkü daha önce yazılmış panolar geçerli kalmalı. `card.set` kartın türünü şu sırayla bulur: aynı işlem, aynı gruptaki
kabul edilmiş işlemler, durum. Reddedilen işlem türü de geride bırakmaz (atomiklik).

| tür | alanlar |
| --- | --- |
| `link` | `url`, `title`, `description` |
| `swatch` | `value`, `title` |
| `boardlink` | `board`, `title` |
| `comment` | `text`, `author`, `resolved` |
| `image` | `hash`, `title`, `alt`, `name` |
| `audio`, `video`, `file` | `hash`, `title`, `name` |

Go sunucusu `link` adresine hiç gitmez (önizleme, başlık çekme yok). Cloudflare sürümünde (`cf/`) önizleme vardır: `GET /api/preview?url=` (`cf/worker/preview.ts`), aşağıdaki "Bağlantı önizlemesi (SSRF)" bölümü. Arayüz adresi yalnız http/https ise bağlantı olarak gösterir.

**Dosyalar.** Baytlar kartta değil, panonun içerik adresli deposunda (`data/<pano>/objects`, M2 ile aynı depo, `PutBlob`)
durur; kart yalnız SHA-256'sını (`hash`) taşır. Böylece WAL, snapshot, gRPC ve versiyonlama büyük bayt görmez.
`POST /api/blobs?board=ID` gövdesi ham bayttır, `Content-Type` izin listesinde olmalıdır (SVG ve HTML yok: betik
taşıyabilir). Cevap `{hash,size,fresh}`; aynı bayt ikinci kez gelirse `200` ve `fresh:false` (yazılmaz). Sınır aşılırsa
`413` (`Content-Length` ya da okurken `MaxBytesReader`), tür dışıysa `415`, görsel denen bayt görsel değilse `415`.
`GET /api/blobs/HASH?board=ID` bayt döner; olmayan hash `404`, bayt olmayan bir nesne (commit, tree) de `404`.
Dönen tür **baytlardan** bulunur (yükleyicinin beyanından değil); görsel/ses/video/pdf satır içi, gerisi `attachment`
ve `application/octet-stream`. Her cevapta `nosniff` ve `Content-Security-Policy: sandbox` vardır. Tarayıcıdan çağrı,
WebSocket ile aynı `-origins` kalıplarına (ya da aynı kökene) bağlıdır. Kimlik doğrulama yok (aşağıda).

Sınırlar: blob GC yok, kart yaratılırken `hash`'in varlığı denetlenmez, salt okunur kopyada uç nokta kapalı.

## 12. Sütun, tablo, belge ve harita (M5, parça 2)

**Sıralı liste, CRDT'siz.** Sütundaki çocukların sırası için liste CRDT'si yok. Her çocuk iki sıradan LWW alanı taşır:
`parent` (sütunun id'si, `""` = tuval) ve `order` (kesirli indeks anahtarı). Bir kartı taşımak ya da araya eklemek tek bir
`card.set` ile `parent` + `order` yazmaktır, yani herhangi bir alan gibi birleşir.

**Kesirli indeks.** Anahtar `0-9A-Za-z` üzerinde bir dizedir, bayt sırasıyla karşılaştırılır, `0` ile bitmez, en çok 64 karakter.
`KeyBetween(a, b)` iki anahtar arasında yeni bir anahtar üretir; sona ekleme ve başa ekleme ilk basamağı 1 değiştirir, bu yüzden
anahtar yavaş uzar. İki istemci aynı aralığa ekleyip aynı anahtarı üretirse sıra kart id'siyle bozulur; ikisi de görünür kalır.
Go ve TypeScript uygulamaları `protocol/testdata/frac-vectors.json` ile aynı vektörlere karşı sınanır.

**Sütun silme kuralı.** Çocuklar yeniden yazılmaz. Silinmiş bir sütunun çocuğunun `Parent()` değeri `""` olur ve çocuk, kendi
sakladığı `pos` ile tuvalde görünür. Sütun geri gelirse (revert ya da merge) çocuklar yine içindedir. Doğrulayıcı, silinmiş ya da
sütun olmayan bir karta `parent` ayarını reddeder; sütun çocuk olamaz, bu yüzden döngü yoktur. Sunucunun kendi restore op'ları bu denetimi atlar.
Sınır: bir çocuk sütundayken `pos`'u arayüzde görünmez ama saklanır.

**Tablo.** Dinamik alanlar: `row.<rid>` ve `col.<cid>` (sıra anahtarı, `""` = kaldırıldı), `cell.<rid>.<cid>` (dize, en çok 2000 bayt).
Kimlikler `[A-Za-z0-9_-]{1,32}`. Her hücre ayrı alan olduğundan farklı hücrelere eşzamanlı yazı ikisini de korur; aynı hücrede
son damga kazanır. Satır/sütun sayısı sınırı yok (bilinen sınır).

**Belge.** Alanlar `title`, `text`. `-ytext` açıkken `card.yupdate` not ve belge için kabul edilir (bölüm 10), kapalıyken LWW.

**Harita.** `lat` [-90, 90], `lng` [-180, 180], `zoom` 0..19 tam sayı, `label`. Sunucu karo çekmez; arayüz OSM gömmesi kullanır.

Hepsi WAL tekrarı, snapshot, versiyonlama (commit/diff/revert/merge) ve gRPC kopyadan aynen geçer; alanlar genel olduğundan
`pano.proto` değişmedi.

## 13. Çizgi, eskiz ve çizim (M5, parça 3)

**Çizgi (`line`).** Alanlar `x1,y1,x2,y2` (kartın sol üstüne göre, en çok 1e6), `bend`, `startArrow`, `endArrow`, `dashed`, `weight` (1..32),
`label`, ortak `pos`, `size`, `color`. Tek bir kart, kendi başına LWW; uç sürüklemek `update` ile yoğun akar.

**Eskiz ve çizim (`sketch`, `drawing`).** Çizgilerin listesi tek bir alana konsaydı iki kişinin aynı anda eklediği çizgiden biri
LWW ile kaybolurdu. Bunun yerine her çizgi kendi alanıdır: `strokes.<id>` = `{"c":"#renk","w":kalınlık,"p":[x,y,...]}`. Farklı id'ler
farklı alan olduğundan eşzamanlı eklemeler birleşir. Silme `""` (tombstone) yazar.

- Çizgi yazma-bir-kez: var olan canlı çizgi yalnız `""` olabilir, silinmiş çizgi geri gelmez, içerik değişmez. Sunucunun kendi
  op'ları (revert/merge) bu kuraldan muaftır; `null` "yok" sayılır.
- Sınırlar (`internal/doc/strokes.go`): çizgi başına 4000 sayı (2000 nokta), kart başına 2000 çizgi alanı (tombstone dahil),
  kart başına 4 MiB, koordinat en çok 1e6, kalınlık en çok 64. İstemci noktaları yuvarlar, yakın tekrarları atar ve ince eler.
- Genel alan depolaması olduğundan WAL, snapshot, commit/diff/revert/merge ve gRPC kopya değişmeden çalışır; `pano.proto` aynı.
- `drawing` kartı "+ Draw" modunun çıktısıdır: çizgiler kartın sınır kutusuna göre normalize edilir.

**Parça 1 görselleri.** `link` iki alan kazandı: `image` (kullanıcının yazdığı http/https adresi, en çok 2048 bayt) ve `site` (en çok
120 bayt). Go sunucusu adrese gitmez, önizleme yalnız kullanıcı verdiyse çıkar (CF sürümünde sunucu önizlemeyi kendisi çeker, bkz. SSRF bölümü). Renk, dosya, görsel ve yorum kartlarındaki değişiklikler
yalnız arayüzdedir.

## 14. Kimlik, kapı çalma ve hız sınırı (M6, parça 2)

**Hesaplar.** Yerel hesaplar `<data>/.auth/state.json` içinde durur (nokta ile başladığı için pano kimliği sayılmaz, `Hub.Existing` onu atlar). Parola argon2id ile saklanır; oturum ve kişisel token'ın yalnız sha256'sı yazılır. İlk kaydolan hesap yönetici (admin) olur; sonrası için `-open-registration` ya da yöneticinin `POST /api/admin/users` ile hesap açması gerekir. Kimlik tek bir arayüzün arkasındadır (`Auth.Identify(r)`: çerez ya da `Authorization: Bearer`); OAuth uygulanmadı, ama aynı arayüze takılabilir.

**Oturum ve CSRF.** Çerez `HttpOnly`, `SameSite=Lax` ve TLS'te `Secure`. Çerezle gelen, durum değiştiren (GET dışı) HTTP isteği `X-CSRF-Token` ister (çift gönderim: `GET /api/auth/me` değeri verir); Bearer token'lı istek muaftır, çünkü tarayıcı onu kendiliğinden eklemez. Giriş ve kayıt `Origin` denetler, WebSocket'in `-origins` denetimi eskisi gibidir.

**Sahip.** Var olmayan bir panoyu ilk açan (ana dal) onun sahibi olur; kopya (`NoCreate`) kimseyi sahip yapmaz. **Eski panolar için kural (migration):** hesaplardan önce var olan panoların sahibi yoktur; onlara yalnız yöneticiler doğrudan girer, öbürleri kapı çalar. Yönetici `PUT /api/boards/{id}/members` içinde `owner` alanıyla panoyu birine devredebilir. Roller: yok, konuk (izinli), üye, sahip, yönetici; sahip ve yönetici kapıyı yönetir.

**Kapı.** Doğrudan girmeyen bağlantıya sunucu `{"t":"door","state":"closed"}` yollar ve pano verisi göndermez; yalnız `knock`, `cancel` kabul eder (kuyruktaki `txn`/`cursor` yok sayılır, bağlantı kapanmaz). Sahibin ve yöneticilerin bağlantısına `knocks` listesi canlı akar, `admit`/`deny` ile cevaplanır. Kabul bir izin (grant) yaratır: (pano, kullanıcı) başına, `now - kabul < 8 saat` ve (bağlı bağlantı var ya da son ayrılıştan en çok 1 dakika geçmiş). Böylece sayfa yenilemesi kapıdan geri çevrilmez. Bağlı biri her 3 saniyede ve her işlemde yeniden denetlenir; erişim biterse bağlantı "access ended" ile kapanır.

**Zorlanan yerler.** WS katılımı ve her `txn`/`cursor`/`vc`; `/api/blobs` yükleme ve indirme (`blob.Handler.Gate`); gRPC `Board` ve `Version` çağrılarının hepsi (`authorize`), akışlar her 5 saniyede yeniden denetlenip erişim giderse kesilir; kopya lider bağlantısı, yalnız yönetici token'ı ile (`-leader-token-file` ya da `PANO_LEADER_TOKEN`) veri alır. Kopyanın kendi hesapları ve erişim listesi vardır. gRPC'de `authorization: Bearer <token>` metadata'sı şarttır; token `POST /api/auth/token` ile alınır, CLI'da `pano login`.

**Hız sınırı (token bucket).** İşlem: kullanıcı başına 200/sn (adres 2 katı, patlama 2 katı); dosya yükleme 60/dk; kapı çalma 6/dk; giriş denemesi adres başına 20/dk. Bir (adres, kullanıcı adı) çifti art arda 5 kez yanlış girerse 2 sn'den başlayıp ikiye katlanan (en çok 15 dk) bekleme gelir. Bayraklar: `-limit-ops`, `-limit-blobs`, `-limit-knocks`, `-limit-logins`; 0 sınırı kapatır. Aşılırsa WS işlemi `rate limit: ...` nedeniyle reddedilir, gRPC `ResourceExhausted`, HTTP 429 ve `Retry-After` döner. Adres, `-trust-proxy` kapalıyken bağlantının uzak adresidir.

**Tehdit modeli.**

| Tehdit | Önlem |
|---|---|
| Girişsiz biri pano okur/yazar | WS, blob, gRPC kimlik ister (HTTP 401, `Unauthenticated`) |
| Girişli ama izinsiz biri | Rol yoksa kapı; veri, snapshot, blob ve gRPC `PermissionDenied` ile kapalı |
| Başka sitenin sayfası çerezle yazdırır | `SameSite=Lax`, CSRF belirteci, `Origin` denetimi |
| Parola tahmini | argon2id, giriş sınırı ve üstel bekleme |
| Çalınmış token | Yalnız hash saklanır; `DELETE /api/auth/tokens/{id}` ile iptal |
| Kapıyı çalarak yığmak | Dakikada 6 çalma; bekleyen sahibe tek satır |
| Pano kimliği ile dizin gezme | Kimlik regex'i; `.auth` regex'e uymaz |

**Bilinen sınırlar (özet).** İzinler bellektedir: **sunucu yeniden başlarsa tüm konuk izinleri düşer** ve konuklar yeniden kapıyı çalar (sahip, yönetici ve üyeler etkilenmez, onların kaydı diskte). Hız sınırı sayaçları da süreç içidir. TLS'i bir ters vekil (reverse proxy) sağlar; `-trust-proxy` ile `X-Forwarded-*` okunur.

## 15. Cloudflare: sürümleme, dal ve Yjs (M7 parça 2)

Go sunucusunun M2 + M4 işi `cf/` içindeki Durable Object'e (DO) taşındı. Referans Go kodu (`server/`) değişmedi.

**Depo.** `worker/repo.ts`: içerik adreslemeli nesne deposu (blob, tree, commit; hash = SHA-256 `"<tür> <bayt>\0<veri>"`, `shared/sha256.ts` eşzamanlı saf JS). Aynı içerik tek satır. Dallar `refs` tablosunda `heads/<dal>` ve ucu **CAS** ile ilerler (`expect` uymazsa 409 `ref_moved`). Bir commit'in ağacı değişmeyen kartların blob'unu yeniden yazmaz. Satır başına 2 MB sınırı için nesneler 500 bin karakterlik parçalara bölünür.

**Dal = aynı DO, ayrı canlı durum.** Ayrı DO denendi ve seçilmedi:

- Nesne deposu, ref'ler ve CAS dallar arasında tek atomik işlem ister; merge ve revert tek transaction olmalı. DO'lar arası RPC'de transaction yok.
- Her dal kendi DO'sunda olsa nesneler kopyalanır, merge iki DO'yu birden kilitleyemez.
- DO depolama sınırı DO başınadır; bölmek sınırı büyütmez, panoyu parçalar.

Bu yüzden her tablo bir `br` sütunu taşır (`cards`, `edges`, `fields`, `commits`, `yupd`), her dalın canlı `Doc`'u ve `seq`'i ayrı tembel yüklenir (`entry(br)`), WebSocket oturumu dalını `?branch=` ile seçer ve yayın dala göre süzülür. Dal adı `^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$`, `main` ana dal, pano başına 20 dal. Eski (v1) şema ilk açılışta `main`'e taşınır.

**Uçlar** (`/api/boards/:id/vc/...`): `GET log|branches|diff`, `POST commit|revert|branch|merge`, `DELETE branch?name=`. `diff` ucu bir commit hash'i ya da `live:<dal>` alır, alan alan fark verir. **Revert tek transaction ve kendisi de commit**: önce kaydedilmemiş durum otomatik commit'lenir, sonra hedef içerikle canlı durum arasındaki fark `reconcile` ile op'lara çevrilir ve sunucu damgasıyla (`srv`) yazılır, "Geri dön: <mesaj>" commit'i atılır. **Merge** üç yönlüdür (ortak ata, ours, theirs); çakışma alan alan döner (`ours`/`theirs`/`lww` stratejisi ya da kullanıcı `picks`), merge commit'inin iki ebeveyni vardır. Her yeni commit, geri dönüş, birleştirme ve dal olayı tüm bağlantılara `vc` mesajı olarak gider; geçmiş paneli 150 ms toplu yeniler.

**Yjs.** Sunucu Yjs bilmez: yalnızca sıralar ve saklar. `card.yupdate` (istemci gönderebilir, idempotent) güncellemeyi kartın listesine ekler; `card.yreset` yalnız sunucudan gelir (revert/merge) ve listeyi hedef içerikteki liste ile değiştirir. İstemci (`sync/client.ts`) kart başına bir `Y.Doc` kurar, yerel düzenlemeleri 250 ms'de toplayıp yollar, `yreset` gelince belgeyi atar ve editörü yeniden kurar. Notun `d.text`/`d.doc` alanları eski istemciler ve arama için ayna olarak yazılmaya devam eder. Eski bir notun düz metni, kartın Y listesi boşsa ve kart açılışta zaten oradaysa, `clientID=1` ile sabit bir tohuma çevrilir; tohum ilk gerçek düzenlemeye kadar gönderilmez.

**Go'dan ayrılıklar.** Notun ayna alanları (`d.doc`, `d.text`) Yjs'li kartta çakışmaz: Y'si değişen taraf kazanır, ikisi de değiştiyse `ours`. Y listeleri merge'de birleşir (önce `ours`). Dosyalar R2'de içerik özeti ile tekilleşir (`HMAC-SHA256`, adres içerikten türetilemez).

**Sınırlar.** Ücretsiz plan payı, dal maliyeti ve kalanlar için [yol-haritasi.md](yol-haritasi.md) M7 parça 2 açık kalanlar.

## Bilinen sınırlar

- Kimlik, kapı çalma ve hız sınırı bölüm 14'tedir; sınırları orada (izinler bellekte, harici kimlik sağlayıcı yok). Bir istemci başkasının adına yazamaz (damga `client` kontrolü); bağlantı kimliği hâlâ rastgele bir dizedir ama sunucu görünen adı hesaptan alır.
- Panolar bellekte yaşar ve süreç kapanana dek kapanmaz (boşta pano boşaltma yok).
- `cs` işaretleri 24 saat tutulur; daha eski bir yeniden gönderim çift uygulanabilir (kart yaratma yine "id kullanılmış" ile reddedilir,
  `set` ise zararsız).
- Sayfa yenilenince bekleyen (gönderilmemiş) işlemler kaybolur; yalnız bağlantı kopmaları korunur.
- Kart türleri: `note`, `heading`, `todo`, `link`, `swatch`, `boardlink`, `comment`, `image`, `audio`, `video`, `file` (bölüm 11), `column`, `table`, `document`, `map` (bölüm 12); eskiz ve çizgi yok. Kenar uç noktası (handle) bilgisi saklanmaz.
- Boyutlandırma arayüzde yok (`size` alanı protokolde var).
- Tombstone ve `clients` işaretleri dışında GC yok.
- Sürüm olayları en çok bir kez ve sırayla gelir ama garanti değildir (tampon dolarsa `resync` gelir); kopya yalnız ana dalın olaylarını yayınlar.
- Versiyonlama: ref CAS'ı yalnız süreç içi (bir veri dizini = bir süreç). Merge'de ortak ata, ortak atalar içinden en
  yenisidir (criss-cross tarihçede en iyi birleştirme değil). Eski istemciler `restore` işlemlerini tanımaz; sunucu ve
  istemci birlikte güncellenmeli. Tombstone GC ve delta saklama açık.
- gRPC kapısında TLS yok (token düz metin gider); açık ağda bir TLS sonlandırıcının arkasına konmalı. Kopya failover yapmaz, yalnız ana dalı izler.
- Zengin metin yalnız not ve belge kartında, düz metin olarak; sıkıştırma yok (bölüm 10). To-do ve başlık hâlâ LWW. Kalan kart türleri: [yol-haritasi.md](yol-haritasi.md).

## Bağlantı önizlemesi (SSRF) — Cloudflare sürümü

`GET /api/preview?url=...` (yalnız girişli kullanıcı). Worker adrese gider, başlık, site adı, açıklama ve og:image adresini çıkarır. Kod: `cf/worker/preview.ts`, testler: `cf/tests/preview.test.ts`.

- Yalnız http/https ve 80/443 portu; adreste kullanıcı:parola yok.
- Reddedilenler: localhost, `*.local`, `*.localhost`, `*.internal` ve benzeri iç ağ sonekleri, tek etiketli adlar, `metadata.google.internal`; IPv4 (10/8, 127/8, 169.254/16, 172.16/12, 192.168/16, 100.64/10, 0.0.0.0/8, multicast ve ayrılmış aralıklar) ve IPv6 (::, ::1, fc00::/7, fe80::/10, ff00::/8, ::ffff: eşlemesi, NAT64, 6to4 ve Teredo gömülü IPv4 denetimiyle). Ondalık (`2130706433`), onaltılık (`0x7f000001`), sekizlik (`0177.0.0.1`) ve kısa (`127.1`) yazımlar çözülüp aynı denetimden geçer.
- Yönlendirme elle izlenir (`redirect: 'manual'`), en çok 3; her adımda adres baştan doğrulanır (özel IP'ye yönlendirme kesilir).
- 5 sn zaman aşımı, gövdeden en çok 512 KB okunur, yalnız `text/html` ve `application/xhtml+xml` işlenir.
- Çıktı etiketlerden arındırılır, denetim karakterleri atılır, uzunluk sınırlıdır (başlık 200, site 80, açıklama 300). Başlık/açıklama düz metindir; arayüz React ile metin olarak basar.
- og:image sunucuda getirilmez. Yalnız `https` ise adres olarak döner; arayüz yine yalnız https'i `img src` yapar ve `referrerpolicy="no-referrer"` koyar.
- Önbellek: Cache API (başarı 6 saat, başarısızlık 10 dk). Hız sınırı: `RATE_PREVIEW` (namespace 7111, kullanıcı başına dakikada 20); önbellek isabeti sınıra sayılmaz.
- Bilinen sınır: Workers'ta DNS çözümlemesi yapılamaz; özel IP'ye çözülen herkese açık bir alan adı (DNS rebinding) burada görülmez. Cloudflare çıkışı iç ağlara ve loopback'e zaten erişemez; savunma yazım biçimlerini kapatır.
