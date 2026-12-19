# openpano: Ana sayfa tasarımı

Uygulayan: Ragnar. Stil kaynağı: `cf/web/src/styles/tokens.css` (+ docs/DESIGN.md). Yeni token yok, hepsi mevcut değişkenlerden. Yeni bileşenler kendi `.module.css` dosyasını kullanır; inline stil yok (Login'deki inline stil bu işte `Home` ile birlikte modüle taşınır).

## 0. İlkeler
- Ana sayfa bir "iş masası": ilk ekranda tek bir birincil eylem var, "Yeni proje". Keşfet ikincil.
- Kart, liste, düğme; hepsi `--color-surface` zemin, `--color-line` 1px çizgi, `--radius-lg` köşe. Sayfa zemini `--color-ground`.
- Birincil düğme: `--color-action` zemin, `--color-on-dark` metin, `--radius-full`, min yükseklik `--tap-min`. İkincil: `--color-surface` + `--color-line` çizgi.
- Yazı: başlık `--text-headline-sm`, bölüm başlığı `--text-title-lg`, kart başlığı `--text-title`, meta `--text-caption` + `--color-muted`.
- Odak halkası `--focus-color`. Tüm tıklanabilirler >= 44px. Hata metni `--color-danger` + `role="alert"`.
- Görünürlük rozeti: Açık = `--color-pastel-green` zemin, Gizli = `--color-pastel-yellow` zemin, ink metin; rozette ikon + yazı (renk tek başına anlam taşımaz).
- Fork düğmesi: bu sürümde hiç yok (ne devre dışı ne "yakında"). Proje sayfası eylem satırında düğme dizisi esnek (flex, wrap) kurulsun, 8d'de Fork araya eklenebilsin. Kart ve sayfada yerini bozacak sabit genişlik kullanma.

## 1. Rotalar
| Yol | Ekran | Giriş |
|---|---|---|
| `/` | Ana sayfa (girişli: Projelerim + Keşfet; girişsiz: karşılama + Keşfet) | gerekmez |
| `/yeni` | Yeni proje (mobilde tam sayfa; masaüstünde `/` üstünde modal, aynı bileşen) | gerekli |
| `/p/:id` | Proje sayfası (panolar listesi, katılma durumu) | açıksa gerekmez |
| `/pano/:id` | Tuval (mevcut; `:id` = pano) | proje kuralına göre |
| `/join/:token` | Davet (mevcut, değişmez) | gerekli |

Mevcut `Gate`: girişsizse her şeyi `Login`'e atıyor. Değişecek: `/`, `/p/:id`, `/pano/:id` (açık projede) girişsiz de açılır; yalnızca eylem (oluştur, katıl) girişi ister ve giriş sonrası aynı yere döner (`?sonra=` ile). `*` yönlendirmesi `/pano` yerine `/` olur. `Login` bir sayfa olarak kalır (`/giris`), ana sayfadaki "Giriş yap" oraya gider.

## 2. Ana sayfa düzeni

Üst çubuk (`--header-height` 72px, `--color-surface`, alt çizgi): sol logo "openpano", ortada boş, sağda girişliyse [Yeni proje] düğmesi + kullanıcı adı menüsü (Çıkış), girişsizse [Giriş yap] ikincil + [Kayıt ol] birincil. İçerik `--content-max` ortalı, kenar boşluğu `--gutter`.

### 2a. Girişli
```
+--------------------------------------------------------------+
| openpano                          [+ Yeni proje]  (Ayşe v)   |
+--------------------------------------------------------------+
|  Projelerim                                  [Hepsi|Sahibi|Üyesi]
|  +---------+ +---------+ +---------+                         |
|  | Ad   [A]| | Ad   [G]| | + Yeni  |                         |
|  | açıkl.  | | açıkl.  | |  proje  |                         |
|  | 4 pano  | | 2 pano  | |         |                         |
|  +---------+ +---------+ +---------+                         |
|                                                              |
|  Keşfet                                                      |
|  [ Açık projelerde ara...        ]  Sırala: [Son güncellenen v]
|  +---------+ +---------+ +---------+                         |
|  | kart    | | kart    | | kart    |                         |
|  +---------+ +---------+ +---------+                         |
|                    [Daha fazla göster]                       |
+--------------------------------------------------------------+
```
- Izgara: `repeat(auto-fill, minmax(280px, 1fr))`, aralık `--space-4`. Bölümler arası `--space-12`.
- Projelerim ilk gelir. Son kart her zaman kesik çizgili "+ Yeni proje" kartıdır (tek tık erişim).
- Projelerim filtresi segment düğmesi: Hepsi / Sahibi olduğum / Üyesi olduğum. Varsayılan Hepsi; istemci tarafı süzer.
- Projelerim kartı: ad, görünürlük rozeti, benim rolüm (etiket), pano sayısı, güncelleme. Keşfet'te benim üyesi olduğum proje çıkmaz (zaten Projelerim'de).
- Keşfet kartı içeriği: ad, açıklama (en çok 2 satır, kesilir), sahip adı, pano sayısı, "güncellendi: 3 gün önce". Katılma durumu varsa küçük etiket: "İstek beklemede".
- Kartın tamamı bağlantıdır (`/p/:id`). Kartta ayrı "Katıl" düğmesi yok; katılma proje sayfasında (iki adımda: kart tık, "Katılma isteği gönder"). Neden: kullanıcı neye katıldığını görmeden istek atmasın.

### 2b. Girişsiz
```
+--------------------------------------------------------------+
| openpano                        [Giriş yap] [Kayıt ol]       |
+--------------------------------------------------------------+
|  Fikirleri tuvale dök, geçmişiyle birlikte paylaş.           |
|  Açık kaynak panolar; her değişiklik sürüm olarak saklanır.  |
|  [Kayıt ol, ücretsiz]   [Açık projelere göz at v]            |
|                                                              |
|  Keşfet  (arama + sıralama + kartlar, 2a ile aynı)           |
+--------------------------------------------------------------+
|  Gizlilik · İletişim                                         |
+--------------------------------------------------------------+
```
- Karşılama bloğu: tek başlık + tek cümle + iki düğme; görsel yok, Keşfet hemen altında görünür (girişsiz kullanıcı için asıl içerik). İkincil düğme sayfayı Keşfet'e kaydırır.
- Girişsiz kullanıcı karta tıklayınca proje sayfasını salt okunur görür; [Katılma isteği gönder] yerine [Katılmak için giriş yap] görünür.

### 2c. Mobil (< 720px)
- Üst çubuk: logo + tek [+] yuvarlak düğme (44px) + kullanıcı menüsü; girişsizse yalnız [Giriş yap] düğmesi.
- Izgara tek sütun; kartlar tam genişlik. Projelerim yatay kaydırma yapmaz, dikey akar; filtre segmenti yatay kaydırılabilir satır.
- Arama alanı tam genişlik, sıralama onun altında tam genişlik `select`.
- "Yeni proje" tam sayfa; klavye açılınca gönder düğmesi görünür kalsın (alt yapışkan çubuk).
- Sağ alttaki yüzen [+] yok (üst çubukta var, kopya olmasın).

## 3. Yeni proje akışı (`/yeni`)
Tek form, tek adım. Alanlar:
1. Ad (zorunlu, 1-60 karakter), `autoFocus`.
2. Açıklama (isteğe bağlı, en çok 280, sayaç).
3. Görünürlük: iki büyük seçenek kartı (radio grubu, varsayılan Açık değil, **seçim zorunlu değil, varsayılan Gizli**: yanlışlıkla herkese açmaktan iyidir).

```
 Görünürlük
 (o) Gizli    Yalnız eklediğin kişiler görür. Keşfette çıkmaz.
 ( ) Açık     Herkes görüp gezebilir; düzenleme için senin onayın gerekir.
 [Vazgeç]                                   [Projeyi oluştur]
```
- Metinler tek cümle, yukarıdaki gibi sabit. Seçili kart `--color-action` 2px çerçeve + `--color-action-tint` zemin.
- Açık seçilirse formun altında `--color-pastel-yellow` uyarı satırı: "Açık projedeki panoları giriş yapmayanlar da okuyabilir." (onay kutusu yok, sürtünme eklemiyoruz).
- Oluştur: düğme yüklenirken "Oluşturuluyor..." ve devre dışı. Başarıda `/p/:id` (yeni proje), kullanıcı owner.
- Hatalar: ad boş (alan altında), 409 aynı adlı projen var (alan altında), 429 (mevcut `LimitNotice`), diğer (form üstünde `role="alert"`, "Proje oluşturulamadı. Tekrar dene.").
- Esc / Vazgeç: dönülecek sayfa.
- Görünürlüğü sonradan değiştirme bu işin dışında (açık sorulara bak).

## 4. Proje sayfası (`/p/:id`)
Başlık bölgesi: ad, rozet, açıklama, "Sahip: X · 4 pano · güncellendi ...". Eylem satırı (flex, wrap): rolüne göre değişir. Altında panolar listesi (kart ızgarası; her kart bir `/pano/:boardId`).

| Kullanıcı durumu | Eylem satırı |
|---|---|
| Girişsiz, açık proje | [Katılmak için giriş yap] (girişten sonra bu sayfaya döner) |
| Girişli, üye değil, istek yok | [Katılma isteği gönder] |
| İstek beklemede | pasif etiket "İstek beklemede" + [İsteği geri çek] |
| İstek reddedildi | etiket "İsteğin reddedildi" + [Yeniden iste] (en çok 3 deneme; sonra etiket "Tekrar istek gönderemezsin") |
| Üye | rol etiketi; owner/maintainer için [Paylaş] |
| Gizli proje, üye değil / girişsiz | 404 gibi davranır: "Bu proje bulunamadı." (varlığı sızdırılmaz; 403 değil) |

Salt okunur uyarı bandı (üye olmayana, `--color-action-tint` zemin): "Bu projeyi salt okunur görüyorsun." Tuvalde (`/pano/:id`) aynı bant ve tüm düzenleme araçları gizli/pasif (mevcut izleyen rolü davranışı).

### Katılma isteği akışı
1. [Katılma isteği gönder] tıklanır, küçük modal: "Katılma isteği" başlık, isteğe bağlı not (en çok 200, yer tutucu "Kendini kısaca tanıt (isteğe bağlı)"), [Gönder] / [Vazgeç]. Metin: "İstek proje sahibine ve yöneticilerine gider. Onaylanırsa izleyen olarak katılırsın; rolü onlar belirler." (Not: varsayılan rolü onaylayan seçer, §5.)
2. Gönderildi: modal kapanır, satır "İstek beklemede" olur, kısa `role="status"` bildirimi "İsteğin gönderildi."
3. Onaylandı: sayfa yenilendiğinde üye görünümü (rol etiketi). Anlık bildirim yok (ilk sürüm); Projelerim'de proje belirir.
4. Reddedildi: yukarıdaki tablo. Ret nedeni gösterilmez.
5. Hatalar: 409 zaten üye (sayfayı yenile), 409 bekleyen istek var (durumu beklemede göster), 429, ağ hatası (modal içinde `role="alert"`, "İstek gönderilemedi. Tekrar dene.").

## 5. Paylaş paneline ek: "Gelen istekler"
Yalnız owner/maintainer görür (`manage`). `SharePanel.tsx`'de "Üyeler" bölümünün hemen üstüne, yalnız bekleyen istek varsa görünen bölüm. Mevcut `historySection / historyList / historyRow` sınıfları kullanılır.

```
 Gelen istekler (2)
 Ali Y.    "openGym'i kullanıyorum, katkı vermek isterim"
   [ İzleyen v ]  [Onayla] [Reddet]
 Zeynep K.   (not yok)
   [ İzleyen v ]  [Onayla] [Reddet]
```
- Rol seçimi: `viewer`, `commenter`, `editor` (davetle aynı liste); varsayılan `viewer`. maintainer yalnız owner'ın seçimi, istekte sunulmaz (invite ile tutarlı).
- Onayla -> kişi Üyeler listesine geçer; liste anında yenilenir (`load()`). Reddet: tek tık, geri alma yok.
- Bölüm başlığındaki sayı bekleyen sayısı; Paylaş düğmesinde bekleyen varsa küçük nokta + `aria-label="2 bekleyen istek"`. Neden: owner paneli açmadan istek olduğunu görsün.
- Boş: bölüm hiç çıkmaz. Yükleme: üyeler yüklenirken mevcut davranış. Hata: mevcut `note` alanı ("Bunun için yetkin yok.", 404 istek yok: "İstek artık yok." deyip yenile).
- Ek: bu bölüm yalnız açık projede anlamlı; gizli projede kapı çalma yoktur, bölüm çıkmaz.

## 6. Boş, yükleniyor ve hata durumları
| Yer | Durum | Gösterim |
|---|---|---|
| Projelerim | yükleniyor | 3 iskelet kart (gri `--color-surface-muted`, sönük animasyon; `prefers-reduced-motion` ile durur) |
| Projelerim | boş | "Henüz projen yok." + [İlk projeni oluştur]; ardından "Aşağıdan açık projelere de göz atabilirsin." |
| Projelerim | filtre sonucu boş | "Bu filtrede proje yok." + [Hepsini göster] |
| Projelerim | hata | kartlar yerine satır: "Projelerin yüklenemedi." + [Tekrar dene]; Keşfet etkilenmez (bağımsız istek) |
| Keşfet | yükleniyor | 6 iskelet kart |
| Keşfet | hiç açık proje yok | "Henüz açık proje yok. İlkini sen aç." + [Açık proje oluştur] (girişsizse [Kayıt ol]) |
| Keşfet | arama sonucu yok | "'{q}' için açık proje bulunamadı." + [Aramayı temizle] |
| Keşfet | hata | "Açık projeler yüklenemedi." + [Tekrar dene] |
| Keşfet | sayfalama hatası | liste kalır; altta "Daha fazlası yüklenemedi." + [Tekrar dene] |
| Proje sayfası | yükleniyor | başlık ve 3 iskelet pano kartı |
| Proje sayfası | pano yok | "Bu projede henüz pano yok." (üye düzenleyen ve üstüyse + [Pano ekle]; yoksa yalnız metin) |
| Proje sayfası | 404 | "Bu proje bulunamadı." + [Ana sayfaya dön] (gizli proje ile aynı) |
| Genel | 429 | mevcut `LimitNotice` |

Arama: yazma durunca 300ms sonra istek (debounce), her harfte değil. Sonuç sayısı `aria-live="polite"` ile okunur.

## 7. Bileşen listesi
Yeni (`cf/web/src/home/` altında önerilir):
- `Home.tsx` – sayfa; girişliye göre bölümleri seçer.
- `TopBar.tsx` – logo, Yeni proje, kullanıcı menüsü / giriş düğmeleri.
- `Welcome.tsx` – girişsiz karşılama bloğu.
- `ProjectCard.tsx` – ortak kart; `variant="mine" | "explore"`.
- `ProjectGrid.tsx` – ızgara + iskelet + boş/hata durumları (prop ile).
- `MyProjects.tsx` – segment filtre + ızgara + "Yeni proje" kartı.
- `Explore.tsx` – arama, sıralama, ızgara, "Daha fazla göster".
- `VisibilityBadge.tsx`, `RoleTag.tsx`.
- `NewProject.tsx` – form; `VisibilityChoice.tsx` – radio kartları.
- `ProjectPage.tsx` – başlık, `JoinAction.tsx` (durum tablosu §4), pano kartları.
- `JoinRequestDialog.tsx` – not + gönder.
- `JoinRequests.tsx` – SharePanel içine konan "Gelen istekler" bölümü.
Mevcut: `SharePanel.tsx` (yalnız `JoinRequests` eklenir + bekleyen nokta), `Gate` (§1), `Login` (rota).

## 8. API uçları
Kimlik: mevcut `authedFetch` (girişsizde `fetch`; sunucu girişsizi `viewer`-benzeri okuma için kabul eder, yalnız açık projelerde). Hata biçimi mevcutla aynı (durum kodu). Zaman alanları ms (mevcut `expiresAt` gibi). Tüm listelerde sunucu tarafında gizli proje, yalnız üyeye döner.

Ortak `Project` nesnesi:
`{ id, name, description, visibility: "public"|"private", owner: { id, name }, boardCount, updatedAt, myRole: string|null, joinStatus: "none"|"pending"|"rejected"|null }`
(`myRole` üyeysen rol, değilsen null; `joinStatus` girişsizde null.)

| Uç | İstek | Yanıt / kurallar |
|---|---|---|
| `GET /api/projects?mine=1` | girişli. `role=owner\|member` isteğe bağlı | `{ projects: Project[] }` (güncelleme azalan). 401 girişsiz |
| `POST /api/projects` | `{ name, description?, visibility }` | 201 `Project` (çağıran owner). 400 geçersiz ad/görünürlük, 409 aynı ad, 429 |
| `GET /api/explore` | `q?`, `sort?=updated\|boards\|name` (varsayılan `updated`), `cursor?`, `limit?` (20, en çok 50) | `{ projects: Project[], nextCursor: string\|null }`. Yalnız `public`; arama ad+açıklamada; girişliyse kendi üyesi olduğu projeleri çıkarma tercihi istemcide değil sunucuda yapılır (`member` olanlar hariç). Girişsiz açık |
| `GET /api/p/:id` | | `Project` + `boards: [{ id, title, updatedAt }]`. Gizli ve üye değilsen 404 (403 değil). Açık ve üye değilsen okunur |
| `POST /api/p/:id/join-requests` | `{ note? }` (en çok 200) | 201 `{ status: "pending" }`. 401 girişsiz, 404 gizli/yok, 409 `{code: "member"\|"pending"}`, 409 `{code:"limit"}` 3. retten sonra, 429 |
| `DELETE /api/p/:id/join-requests/mine` | | 204; bekleyen isteği geri çeker. 404 yoksa |
| `GET /api/p/:id/join-requests` | owner/maintainer | `{ requests: [{ id, userId, name, note, createdAt }] }` (yalnız bekleyenler). 403 diğerleri |
| `POST /api/p/:id/join-requests/:rid/approve` | `{ role: "viewer"\|"commenter"\|"editor" }` | 200 `{ member: { userId, name, role } }`. 404 istek yok/işlenmiş, 400 geçersiz rol |
| `POST /api/p/:id/join-requests/:rid/reject` | `{}` | 204. 404 aynı şekilde |

Kurallar: aynı kişi için aynı anda tek bekleyen istek; gizli projede `join-requests` uçları 404; sayı için `GET /api/p/:id/members` yanıtına `pendingRequests: number` eklenir (manage olanlar için; Paylaş nokta göstergesi). Davet linki (`/api/invites/...`) değişmez ve gizli projede de çalışır.

## 9. Kabul ölçütleri
1. Girişsiz biri `/` açar: karşılama + Keşfet görünür, giriş duvarı çıkmaz. Gizli proje hiçbir listede ve aramada yoktur.
2. Girişsiz açık projenin `/p/:id` ve panosu salt okunur açılır; gizli proje URL'si "bulunamadı" verir, projenin var olduğu anlaşılmaz.
3. Girişli kullanıcı ana sayfada Projelerim'i (sahibi/üyesi filtresiyle) ve Keşfet'i görür; Keşfet'te kendi üyesi olduğu proje yoktur.
4. "Yeni proje" tek formla oluşur; varsayılan seçili görünürlük Gizli; iki seçeneğin tek cümlelik açıklaması görünür; oluşturunca `/p/:id` açılır ve kullanıcı owner'dır.
5. Açık proje sayfasında üye olmayan [Katılma isteği gönder] ile (notlu/notsuz) istek atar; durum sırasıyla beklemede, (geri çekince) yeniden istenebilir, (reddedilince) reddedildi görünür; mükerrer istek 409 verir ve arayüz bunu beklemede olarak gösterir.
6. Owner/maintainer Paylaş panelinde "Gelen istekler"i görür, rol seçip onaylar: kişi Üyeler'e geçer, Projelerim'inde proje belirir, tuvalde seçilen role göre yetkisi vardır. Reddedilen üye olmaz. editor ve altı bu bölümü görmez; uçlar 403 döner.
7. Keşfet'te arama (300ms), üç sıralama ve "Daha fazla göster" çalışır; kart ad, açıklama, sahip, pano sayısı, güncelleme gösterir.
8. Her tablo satırındaki yükleniyor, boş ve hata durumu (§6) ekrandadır; hata yalnız kendi bölümünü bozar.
9. 360px genişlikte yatay kaydırma yok, tüm dokunma alanları >= 44px, tek sütun düzen; klavye ile tüm akış tamamlanır, odak halkası görünür.
10. Ana sayfada Fork düğmesi veya "yakında" metni yoktur. Kontrast AA (mevcut tokenlarla sağlanır; rozetler pastel zemin + ink).
11. Arayüzde ve kayıtlarda yapay zekâ izi yok; marka adı "openpano" (başlık, `<title>`, logo).

## 10. Not: 8d (fork ve öneri)
Fork düğmesi proje sayfasının eylem satırına, [Katılma isteği gönder] / rol etiketinin yanına girecek (§4'teki esnek satır bunun için). Kartta fork yok. Bu sürümde hiçbir yer tutucu eklenmez.

## 11. Açık sorular (İlayda)
1. Açık proje oluşturulurken varsayılan Gizli mi kalsın (önerim: evet, yanlışlıkla açmayı önler), yoksa Açık mı?
2. Görünürlüğü sonradan değiştirme (Gizli <-> Açık) bu işe girsin mi? Önerim: ayrı iş, çünkü açık -> gizli geçişte bekleyen istekler ve keşif önbelleği temizliği gerekiyor.
3. Reddedilen kişi kaç kez yeniden isteyebilir? Önerim: 3 (sonra owner elle davet linkiyle alır).
