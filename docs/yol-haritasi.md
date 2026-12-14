# Yol haritası

Durum: **M1 bitti** (çekirdek senkron motoru). Sıradakiler bağımsız; sıra bir öneridir.

## M1 çekirdek senkron motoru (bitti)

Go sunucu, WebSocket + JSON op protokolü (sürümlü), pano başına tek yazıcı (actor) ve group commit, alan bazlı LWW + HLC,
tombstone, atomik işlemler, WAL + snapshot + CRC, çökme kurtarma, iyimser istemci + resync, throttle, imleç/presence.
Kartlar: not, başlık, to-do; kenarlar. Ayrıntı: [mimari.md](mimari.md).

## M2 versiyonlama (git benzeri)

Hedef: panoya commit atılır, pano dallanır (branch), eski hâle dönülür (revert).

- **Content-addressed nesne deposu.** Bir pano hâli, kartların ve kenarların içeriklerinin hash'inden (SHA-256) kurulan
  bir ağaç: `blob` (kart alanları, görsel baytları), `tree` (kart listesi), `commit` (tree + üst commit + yazar + mesaj).
  Aynı içerik aynı hash'e düşer, bu yüzden **yeni sürüm değişmeyen kartı ve aynı görseli tekrar saklamaz** (dedup).
- **Canlı oturum ile sürüm ilişkisi.** WAL'daki `seq` canlı düzenleme geçmişidir; "commit" ise kullanıcının koyduğu işaret:
  o anki durumun ağacı depoya yazılır. Snapshot'lar aynı depoyu kullanabilir (snapshot = örtük commit).
- **Dal.** Dal = bir commit'e işaret eden ad. Yeni dalda canlı düzenleme ayrı bir pano gibi yaşar (kendi actor'ü ve WAL'ı),
  başlangıcı dalın kaynak commit'i.
- **Revert.** Eski bir commit'in ağacına göre şimdiki duruma fark (diff) üretilip tek bir işlem olarak uygulanır
  (geçmiş silinmez, geri alma da bir commit'tir). Tombstone kuralıyla uyum: geri getirilen kart yeni id alır ya da
  tombstone'sız bir "durum yükleme" işlemi tanımlanır; bu karar M2'nin ilk işi.
- **Merge** (dalları birleştirme): alan bazlı üç yönlü birleştirme (ortak ata, iki uç); aynı alan iki yanda değiştiyse
  çakışma olarak kullanıcıya sorulur ya da LWW. Önce `diff` ve `revert`, merge sonra.
- Soru işaretleri: görsel baytları için dosya deposu mu nesne deposu mu (M5'te görsel kartlarıyla birlikte), tombstone GC ile
  commit geçmişinin etkileşimi, "tam saklamak yerine delta" ne zaman gerekir.

## M3 gRPC

Tarayıcıda çift yönlü gRPC akışı yok; bu yüzden WebSocket kalır. gRPC **sunucu-sunucu ve CLI** için:

- `protocol/` altına `.proto` (aynı op ve commit şeması); `Board.Subscribe(since) returns (stream Commit)` ve
  `Board.Submit(stream Txn) returns (stream Result)` çift yönlü akış.
- CLI: `pano watch <pano>`, `pano apply <op.json>`, `pano export/import`.
- Sunucu-sunucu: bir panonun başka bir süreçteki kopyasını (read replica) `Subscribe` ile beslemek; sonrasında pano
  başına tek yazıcı kuralını bozmadan okuma ölçeklemek.
- Aynı doğrulama ve actor kullanılır; gRPC yalnız yeni bir kapıdır (`internal/ws` ile yan yana bir `internal/grpc`).

## M4 zengin metin için CRDT

Alan bazlı LWW, aynı metni iki kişi aynı anda yazınca birini kaybeder. Not, başlık ve belge kartlarının metni için
**Yjs** (ya da Automerge) ile metin CRDT'si:

- Metin alanı, LWW değeri yerine Yjs güncellemelerini (update) taşıyan ikili/base64 bir alan olur; sunucu güncellemeleri
  yine tek yazıcı üzerinden sıralar, WAL'a yazar, birleştirmeyi yapmaz (yalnız sakla ve yay).
- Snapshot, Yjs doküman durumunu da içerir. Tiptap/ProseMirror ile bağlanır.
- To-do maddeleri için de aynı mekanizma ya da madde başına alan (`items.<id>`).
- Önce deneme: tek bir kart türünde (not) aç/kapa bayrağıyla.

## M5 kalan kart türleri

Bağlantı (link), görsel, sütun, pano bağlantısı, yorum, tablo, çizgi, eskiz, çizim, renk örneği, belge, ses, harita, video,
dosya. Gerektirdikleri:

- Dosya içeren türler (görsel, ses, video, dosya) için nesne deposu (M2'nin content-addressed deposu ile ortak) ve yükleme uç noktası.
- Sütun ve iç içe kartlar için sıralı liste birleştirme (CRDT ya da kesirli indeks).
- Çizim/eskiz (stroke listesi) için ekleme-ağırlıklı yapı: stroke'lar değişmez, tek tek eklenir/silinir.
- Her tür için alan beyaz listesi ve doğrulaması (`internal/doc/validate.go`).

## Ayrıca (sıra bağımsız)

- Kimlik doğrulama ve pano yetkisi (şu an yok), hız sınırı.
- Tombstone ve `clients` işaretleri için GC.
- Snapshot'ı arka planda yazmak; boşta panoları bellekten boşaltmak.
- Pano başına dosya yerine gömülü depo (SQLite/Pebble) gerekirse; WAL biçimi buna taşınabilir (`seq` + JSON kayıt).
- Birden çok süreçte panoları dağıtmak (pano id'sine göre shard) ve "bu pano şu süreçte" yönlendirmesi.
- Ön yüz: boyutlandırma, kenar uç noktaları, geri al/yinele (undo/redo, kendi işlemlerimizi tersleyen yeni işlemler).
