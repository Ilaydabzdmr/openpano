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

- Görsel baytları için HTTP uç noktası (`/api/blobs`): depo API'si (`PutBlob/GetBlob`) hazır, uç nokta M5 ile birlikte.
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
