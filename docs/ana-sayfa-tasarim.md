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

---

## v2 (B2, 20 Aralık)

Kapsam: yukarıdaki §0-§11 düzen ve akış olarak geçerli kalır. Bu bölüm girişsiz karşılamayı (§2b) yeniden yazar ve görünümü eski mavi/gri tokenlardan B2'ye (Gece Masası v2) taşır. Token kaynağı: `tasarim/yon-b2/tokens-onerisi.md`. Statik maket: `tasarim/ana-sayfa-v2/index.html` (tasarım arşivi, `projeler/pano-playground/` altında).

Neden yeni metin: eski hero ("Fikirleri tuvale dök, geçmişiyle birlikte paylaş") ürünü yalnız bir pano aracı gibi gösteriyor. Asıl fark şu: git'in yaptığını (sürüm, geçmiş, dal, öneri, review) kod dışında her içerik için yapıyor ve bunu canlı bir panoyla birleştiriyor. Metin bu iki yarıyı aynı cümlede taşımalı, ama ana başlıkta "git/commit/branch" geçmemeli.

**Dil kararı (20 Aralık, İlayda):** ürün global, arayüz ve sayfa metni KOMPLE İngilizce. Aşağıdaki sayfa metinleri nihai İngilizce metindir; Türkçe karşılık tutulmaz. Doküman notları Türkçe kalır. Metinde başka marka adı geçmez; "Git" yalnız hero altındaki küçük satırda geçer. Bu belgenin eski bölümlerindeki (§0-§11) Türkçe arayüz metinleri §2.5'teki sözlükle İngilizceye çevrilir.

### 1. Hero headline options

| | Headline | Subhead |
|---|---|---|
| A | Work together. Lose nothing. | A live board with the full history behind it. Images, PDFs, text, plans: every change is saved, and you can go back to any moment. |
| B | Every project keeps its history. | Work on the same board in real time. Every change is saved, and proposed changes get reviewed before they land. Not just for code. |
| C | Version control for everything. | Save versions, branch, review and restore, for any kind of work. All on a live board your team edits together. |

Recommendation: **A**.
- Anyone gets it: the fear of losing work is universal, and "history" is implied without a single technical word.
- Two halves in two short sentences: "Work together" is the live board, "Lose nothing" is version history.
- 28 characters, two lines at 40px on mobile, one punchy pair on desktop. "nothing." takes the accent color.
- B is a fair second but "keeps its history" is passive and real time shows up only in the subhead. C is the most literal but "version control" sends non-developers away; keep it for SEO/meta description, not the H1.

Meta description (SEO, not on page): "openpano is version control for everything, on a live board. Work together, review changes, restore any version."

Kicker (mono, accent, above H1): `LIVE BOARDS + VERSION HISTORY`. Small line under the hero (muted, 14px, the only place Git appears): "Git's idea, for every kind of work."

### 2. Page copy (signed-out)

**Top bar:** Hydra mark + "openpano"; right side [Log in] secondary, [Sign up] primary.

**Hero CTAs:** primary [Get started free] (`/giris?kayit`, route unchanged), secondary [Browse public projects] (scrolls to Explore). Micro text under CTAs: "No credit card. Keep a project private or make it public, your call."

**Three steps** (section title: "Three things, one place"; mono label `HOW IT WORKS`):

1. **Live board.** Title: "Same canvas, same moment." Text: "Drop in notes, images, PDFs and task cards. See your team's cursors and edits as they happen." Visual: canvas, two colored live cursors, a card being dragged.
2. **Every change is a version.** Title: "Going back is one click." Text: "Save the board whenever you like. Look at an older version, see what changed, restore it if you want. Try ideas on a branch without touching the main work." Visual: vertical timeline, three version rows, a "Restore" hint on one.
3. **Propose and review, for any content.** Title: "Suggest a change. Decide together." Text: "Want to change an image, a text or a plan? Open a proposal. The owner sees exactly what changed, leaves comments, and approves it into the main work. Same flow for code and for homework." Visual: old and new side by side + [Approve] button.

Rules: "commit" and "pull request" never appear; the verb is "save", the noun is "version". "Branch" appears once, in step 2.

**Use-case strip** (one row of chips, mono label "For any kind of work"): Design, Homework, Documents, Plans, Code, Idea boards. Purpose: "not just code". Chips are not clickable.

**Explore section:** Title "Browse public projects"; mono label `EXPLORE`; text "Projects anyone can see. Open one you like and ask to join." Search ("Search public projects...") + sort (Recently updated / Most boards / Name) + card grid as in §2a. Card: name, description, owner, board count, updated, `Public` badge. 6 cards, then [Show more]. No Fork, no "coming soon" (§0 rule stands).

**Empty state (Explore, no public project):** "Nothing here yet. Open the first public project and let everyone see it." + primary [Create a public project] (signed-out: [Sign up]). Visual: dashed empty canvas frame, Hydra mark in `--faint` at the center.
No search result: "No public project matches '{q}'." + [Clear search].

**Contact section (replaces the closing band):** see §2.6.

**Footer:** "openpano" left; right: Privacy · Contact (Contact scrolls to the section; /iletisim stays as the standalone page).

### 2.5 Interface glossary (EN), for every screen

| Turkish (old UI) | English | Note |
|---|---|---|
| pano | board | |
| tuval | canvas | the board surface only |
| proje | project | |
| kart | card | |
| sürüm | version | noun; never "commit" |
| kaydet | Save version | button; autosave note: "Saved" |
| geçmiş | History | |
| dal | branch | |
| ana dal (main) | Main | label "Main" |
| geri al / geri dön | Restore | "Restore this version" |
| öneri | proposal | chosen over "change request": shorter, one word, reads fine as verb: "Open a proposal" |
| öneri aç | Open a proposal | |
| onayla / reddet | Approve / Reject | |
| yorum | comment | |
| birleştir | Merge | on protected Main: button becomes "Open a proposal" |
| korumalı proje | Protected Main | 409 text: "Main is protected. Open a proposal instead." |
| fark | changes / diff | UI: "Changes"; "diff" only in tooltips |
| review | review | |
| kapı çalma / katılma isteği | request to join | button "Request to join"; states "Request pending", "Request declined"; "Withdraw request" |
| davet | invite | "Invite link" |
| paylaş | Share | |
| Gelen istekler | Join requests | |
| üye | member | |
| sahip | owner | |
| yönetici | maintainer | |
| düzenleyen | editor | |
| yorumcu | commenter | |
| izleyen | viewer | |
| Açık / Gizli | Public / Private | badges; descriptions in /yeni: "Private: only people you add can see it. Not listed in Explore." / "Public: anyone can view it; editing needs your approval." |
| Keşfet | Explore | |
| Projelerim | My projects | filter: All / Owned by me / Member |
| Yeni proje | New project | |
| Giriş yap / Kayıt ol / Çıkış | Log in / Sign up / Log out | |
| Tekrar dene | Try again | |
| yükleniyor | Loading | |
| gizlilik / iletişim | Privacy / Contact | |
| fork | fork | not shown yet |

Style: sentence case on buttons and titles, no exclamation marks, no emoji, short verbs ("Save", "Restore", "Approve"). Dates in English format ("3 days ago"). Number/date formatting via `Intl` with `en`; the `lang` attribute is `en`.

### 2.6 Contact section (replaces "Start your first board")

Recommendation: a short inline form on the home page that posts to the same endpoint /iletisim already uses (into InboxDO, to the owner). Why: the visitor never leaves the page, no mail client opens, no personal address is exposed; reusing the endpoint means no new backend. A bare link to /iletisim would add a click for nothing; keep /iletisim as the standalone page and as the footer link.

Copy:
- Mono label `CONTACT`; title "Say hello"; text "Questions, ideas or something broken? Write to us. We read everything."
- Fields: Email (required; signed-in users get it prefilled and read-only), Message (required, 2000 chars max, counter), hidden honeypot field.
- Button [Send message]; sending: "Sending..." and disabled.
- Success (`role="status"`): "Thanks, your message is on its way. We reply by email." Form clears.
- Errors (`role="alert"`): invalid email "Enter a valid email address."; empty message "Write a message first."; 429 `LimitNotice`; other: "Message could not be sent. Try again."
- Note under the button (faint, 13px): "We use your email only to reply."
- No personal email address anywhere on the page, also not in `mailto:` or in the page source.
- Layout: two columns on desktop (left text and a note, right form card), single column on mobile; form card `--card` + `--line`, fields 48px high with `--edge` border, focus ring `--accent`.

Ragnar: confirm /iletisim's request shape and its rate limit; the home form must use the identical limits and spam protection.

### 3. Düzen notları (B2 tokenlarıyla)

Zemin `--bg`, kartlar `--card` + 1px `--line`, `--r-card` 12px. Tuval bölümlerinde `--grid-img` ızgarası. Varsayılan tema Koyu + `lime`; açık tema ve vurgu tercihi sistemdeki gibi `data-theme` / `data-accent` ile gelir (girişsizde tercih localStorage).

**Bölüm sırası (yukarıdan aşağı):**
1. Üst çubuk, 64px, `--bar-bg`, alt çizgi `--line`. Logo 28px + "openpano" 800 ağırlık.
2. Hero: ortalı değil, sola yaslı iki sütun (>= 960px). Sol: kicker, H1, alt başlık, CTA, mikro metin, git satırı. Sağ: canlı tuval vitrini (statik maketteki gibi 3-4 kart, 2 imleç). H1: 800, -0.045em, 56px (mobilde 40px), "nothing." kelimesi `--accent` rengi. Alt başlık 18px `--muted`, en çok 52ch.
3. Üç adım: 3 sütun kart (`--card`, `--r-card`, 28px iç boşluk), üstte mono numara `01 02 03` vurgu renginde. Kart içi görsel 160px yükseklik, `--img-bg`. Kartlar arasında ince bir `--accent-line` bağ çizgisi (yalnız masaüstü), okuma yönünü verir.
4. Kullanım alanları şeridi: `--bg-2` zemin, chip'ler 999px, mono 13px.
5. Keşfet: §2a ızgarası, bölüm `--gutter`.
6. İletişim bölümü (§2.6): iki sütun, sağda `--card-2` form kartı `--glow` çerçeveli; kapanış bandının yerini alır.
7. Footer.

**Hareket (token'lar `--dur-*`, `--ease-*`):**
- Açılışta hero öğeleri 14px aşağıdan + opaklık, `--stagger` 60ms aralıkla (kicker, H1, alt, CTA).
- Sağ tuvaldeki iki imleç 8sn'lik yavaş dolaşım; bir kart yavaşça sürüklenip yerine oturur (`--ease-spring`). Sonsuz ama yavaş, dikkat çalmaz.
- Üç adım kartları görünüm alanına girince (IntersectionObserver, 1.4sn yedek) sırayla girer; hover'da `translateY(-3px)` + `--glow`.
- Adım 2'deki zaman çizgisinde sürüm satırları 80ms arayla belirir.
- Hepsi `prefers-reduced-motion` ve `data-motion="reduced"` ile kapanır; kapalıyken içerik doğrudan görünür ve imleçler sabit durur.

**Mobil (< 720px):** hero tek sütun, tuval vitrini metnin altına iner ve 3 karta düşer (imleçler kalır). CTA'lar tam genişlik, alt alta, 44px+. Üç adım tek sütun, kartlar arası bağ çizgisi gizli. Keşfet tek sütun (§2c). Üst çubukta yalnız logo ve [Giriş yap]. Yatay kaydırma yok (360px'de doğrulanacak). Chip şeridi yatay kaydırılabilir tek satır.

**Hydra logo:** `tasarim/logo-2/mark-hydra.svg` (viewBox 32x32, `currentColor`; satır içi SVG olarak kullan ki renk CSS'ten gelsin).
- Üst çubukta 28px, rengi `--accent`; yanında "openpano" `--text`. Eski dönen elmas (`.logo i`) kalkar; hover'da Hydra'nın üç başı 220ms `--ease-spring` ile hafifçe büyür (`scale(1.06)`).
- Boş durumda 64px, `--faint`.
- Favicon ve `<title>` için aynı işaret; açık temada `--a-d` rengi.
- Hero'da büyük filigran olarak kullanma (okunurluğu bozar, başlıkla yarışır).

**Erişilebilirlik:** başlık hiyerarşisi tek H1, üç adım H3, bölümler H2; vitrin tuvali `aria-hidden` (süs), onun yerine adımların metni anlamı taşır; tüm düğmeler >= 44px; odak halkası `--accent`.

### 4. Ragnar için

- `Welcome.tsx` (§7) bu bölümdeki yapıyla değişir: `Hero`, `ThreeSteps`, `UseCases`, `ContactSection` alt bileşenleri; `Explore` değişmez (yalnız görünüm).
- Metinler tek yerde (`home/copy.ts`, İngilizce) dursun; başlık A/B/C denenecekse değiştirmek tek satır olsun. Uygulamanın tüm ekranları §2.5 sözlüğüyle İngilizceye geçer (ayrı iş; ortak `strings` dosyası önerilir).
- `ContactSection`: /iletisim'in kullandığı uca bağlanır (InboxDO), aynı limit ve spam koruması; kişisel e-posta hiçbir yerde yok.
- Eski mavi/gri tokenlar bu sayfada kalmaz; B2 tokenlarının geçişi sitenin geri kalanıyla aynı işte yapılırsa sayfalar arası tutarsızlık olmaz.

### 5. Açık sorular (İlayda)
1. Başlık: A (önerim) mı, B mi, C mi?
2. "Get started free" doğru mu, ücretli plan düşünülüyor mu? Düşünülüyorsa "Get started" daha güvenli.
3. Hero'da git satırı ("Git's idea, for every kind of work.") kalsın mı? Önerim: kalsın, git bilenleri hemen yakalar, bilmeyene zarar vermez.
4. "proposal" mı "change request" mı? Önerim proposal (kısa, fiil olarak da çalışıyor).
