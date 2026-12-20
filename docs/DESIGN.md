# Tasarım: B2 "Gece Masası"

Bu belge tasarım değerlerinin tek kaynağıdır; `cf/web/src/styles/tokens.css` onun CSS hâlidir. Değer değişecekse önce burası, sonra tokens.css. Bileşenler renk, köşe, boşluk ve hareketi yalnız token'lardan alır. Tasarım kaynağı: `tasarim/yon-b2/` (maket ve token önerisi, tasarım arşivi), logo `tasarim/logo-2/mark-hydra.svg`.

## Mekanizma

- `<html data-theme="dark|light">` çözülmüş temadır; `<html data-accent="lime|cyan|violet|pink|orange|ice">` vurgudur. İkisini de yalnız `cf/web/src/theme.ts` yazar.
- Kullanıcı tercihi üçlüdür: Koyu, Açık, Sistem. Sistem, `prefers-color-scheme` ile çözülür ve değişimi izlenir.
- Varsayılan: Koyu + asit yeşil (lime).
- Seçim yalnız Profil (`/profil`) > Görünüm'de yapılır. Tercih hesapta durur: `GET/PUT /api/me/prefs` (yalnız oturum sahibi, beyaz listeli değerler, yazan uç olarak kullanıcı başına hız sınırı; kimlik Bearer jetonudur, çerez yok, bu yüzden CSRF belirteci gerekmez). İlk boyamada titreme olmasın diye aynı tercih `localStorage["pano.prefs"]` içinde önbelleklenir ve `index.html` içindeki satır içi betik CSS'ten önce `data-theme` ile `data-accent`'i yazar.
- Vurgu: her renk üç ham değer verir (`--a-n` koyu temada neon, `--a-d` açık temada koyulaştırılmış, `--a-i` neon üstü yazı). Tema bunlardan `--accent` ve `--on-accent`'i seçer, `--accent-soft/line/glow/hover/press` `color-mix` ile türer.

## Renk

| Token | Koyu | Açık |
|---|---|---|
| --bg (sayfa, tuval) | #0F1115 | #F3F5F8 |
| --bg-2 | #151820 | #E9EDF2 |
| --card | #1B1F29 | #FFFFFF |
| --card-2 | #232836 | #EEF1F6 |
| --line / --line-2 | #2C3242 / #3A4155 | #DDE2EA / #C5CCD8 |
| --edge (input, kesik kenar, UI sınırı 3:1) | #5A6479 | #7A8497 |
| --text / --muted / --faint | #ECEFF4 / #9AA3B5 / #8790A3 | #12151C / #4F596B / #637083 |
| --peer / --mint / --amber | #A99BFF / #6EE7B7 / #FFC857 | #5B45C7 / #0B7A55 / #8A5A00 |
| --danger | #FF8A8A | #C5221F |

`--faint` yalnız `--bg` ve `--card` üstünde kullanılır (açık temada bg-2 ve card-2 üstünde 4.5'in altına iner). Not kartı: `--note-bg/line/text`. Izgara: `--grid-line`. Perde: `--scrim`.

Vurgu paleti (`--a-n` / `--a-d` / `--a-i`): lime #C5F04A / #4D6A00 / #111508, cyan #22D3EE / #00708A / #04141A, violet #B18CFF / #6D3FD6 / #140A2E, pink #FF5DA8 / #C2185F / #2A0716, orange #FF9A3C / #B3470A / #1F0F00, ice #8FC8FF / #1F63C9 / #06121F. Hepsi iki temada WCAG AA (4.5) üstündedir. Açık temada dolgu üstü yazı hep beyazdır.

Kullanıcı verisi renkleri (kart zemin paleti, kalem, etiket, metin rengi) tema ile değişmez; kullanıcı seçimidir ve veriyle saklanır. Açık zeminli kartta yazı `--pastel-ink` (#10131A), koyu zeminde beyazdır. Pastel zeminler (`--pastel-*`) iki temada sabittir.

## Pano (React Flow)

`.canvas .react-flow` üstündeki `--xy-*` değişkenleri token'lara bağlıdır: zemin `--bg`, kenar çizgisi `--edge`, seçili çizgi ve bağlantı `--accent`, seçim kutusu `--accent-soft`, nokta deseni `--grid-line`. Çizginin ve kalemin varsayılan rengi `--text` ya da koyu/açık zeminde okunan mavidir (kalem #4C7CF5).

## Yazı, köşe, boşluk

- Yazı: `--font-sans` Inter Tight (Google Fonts), yedek Helvetica Neue, Arial, system-ui. Kod: `--font-code` ui-monospace yığını. Başlıklar 800 ağırlık, -0.04em.
- Köşe: `--radius-btn` 8, `--radius-md` 10, `--radius-lg` 12, `--radius-xl` 16, `--radius-full` 999.
- Boşluk 4px tabanlı (`--space-1..24`). Dokunma alanı en az 44px (`--tap-min`).
- Gölge: koyu `--shadow-float`; açık iki katmanlı hafif gölge. Sakin kartlar gölgesizdir, 1px kenarlıklıdır. Vurgu parıltısı `--glow`.

## Hareket

| Token | Değer | Kullanım |
|---|---|---|
| --duration-fast | 150ms | buton basma, renk geçişi |
| --duration-base | 220ms | hover yükselme + parıltı, tema geçişi |
| --duration-slow | 300ms | kart girişi |
| --stagger | 60ms | kart başına gecikme (açılış sırası) |
| --ease-out | cubic-bezier(.22,1,.36,1) | giriş, hover |
| --ease-spring | cubic-bezier(.34,1.4,.64,1) | onay işareti, seçenek noktası (hafif aşım) |
| --ease-io | cubic-bezier(.65,0,.35,1) | çıkış |

Tarif: kart girişi 14px aşağıdan + opaklık (`rise`); kart hover `translateY(-3px)` + vurgu kenarı + `--glow` ve üst şerit kenardan kenara açılır; buton `:active` `scale(.96)`; tema değişirken html'e kısa süre `.theming` eklenir (renk geçişi yumuşar). `@media (prefers-reduced-motion: reduce)` tüm animasyonu kapatır ve geçişi ~0'a çeker (`index.css`).

## Logo

Hydra: gövde ve üç baş (`web/src/ui/Logo.tsx`, `currentColor`; üst çubukta vurgu renginde). Favicon (`web/public/favicon.svg`) ayrı, okunur bir sürümdür: asit yeşil yuvarlak kare üstünde koyu işaret, kalın gövde. `<meta name="theme-color">` temaya göre `theme.ts` ile güncellenir.
