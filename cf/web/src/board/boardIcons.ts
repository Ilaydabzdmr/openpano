// Pano kapağı için ikonlar (Milanote'taki "Icon" paneli gibi).
// Kapak değeri tek bir dizgi: "i:<ikon>", "t:<harf/rakam>" ya da "e:<emoji>". Görsel kapak ayrı alanda (cover).

export type BoardIcon = { id: string; d: string; words: string };

/** 24×24 çizgi ikonlar; `words` aramada kullanılır (Türkçe + İngilizce). */
export const BOARD_ICONS: BoardIcon[] = [
  { id: 'star', d: 'M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3l-5.5 2.9 1-6.2L3 9.6l6.2-.9z', words: 'yıldız star favori önemli' },
  { id: 'heart', d: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z', words: 'kalp heart sevgi love' },
  { id: 'flag', d: 'M5 21V4M5 4h11l-2 4 2 4H5', words: 'bayrak flag hedef milestone' },
  { id: 'rocket', d: 'M12 3c3 2 5 6 4 11l-4 3-4-3c-1-5 1-9 4-11zM12 10h.01M8 14l-3 3 1 3 3-2M16 14l3 3-1 3-3-2', words: 'roket rocket lansman launch' },
  { id: 'calendar', d: 'M5 6h14v14H5zM5 10h14M9 4v4M15 4v4', words: 'takvim calendar etkinlik event tarih' },
  { id: 'chat', d: 'M4 5h16v11H9l-4 3v-3H4zM8 9h8M8 12h6', words: 'sohbet chat mesaj yorum' },
  { id: 'code', d: 'M9 8l-4 4 4 4M15 8l4 4-4 4', words: 'kod code yazılım software' },
  { id: 'book', d: 'M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 19V5M8 7h7', words: 'kitap book ders eğitim doküman' },
  { id: 'camera', d: 'M4 8h4l2-3h4l2 3h4v11H4zM12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z', words: 'kamera camera fotoğraf photo' },
  { id: 'music', d: 'M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z', words: 'müzik music ses' },
  { id: 'bulb', d: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c1 1 1 2 1 2.5h6c0-.5 0-1.5 1-2.5A6 6 0 0 0 12 3z', words: 'fikir ampul idea bulb' },
  { id: 'target', d: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h.01', words: 'hedef target amaç goal' },
  { id: 'home', d: 'M4 11l8-7 8 7v9H4zM10 20v-5h4v5', words: 'ev home ana sayfa' },
  { id: 'briefcase', d: 'M4 8h16v11H4zM9 8V5h6v3M4 13h16', words: 'çanta iş work briefcase kariyer' },
  { id: 'megaphone', d: 'M4 10v4h3l8 4V6l-8 4zM18 9a4 4 0 0 1 0 6', words: 'duyuru megafon megaphone sosyal medya pazarlama' },
  { id: 'users', d: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20a6 6 0 0 1 12 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14a6 6 0 0 1 3 6', words: 'ekip takım team kişiler users topluluk' },
  { id: 'trophy', d: 'M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 20h8', words: 'kupa ödül trophy hackathon yarışma' },
  { id: 'pin', d: 'M12 21s-6-6-6-11a6 6 0 0 1 12 0c0 5-6 11-6 11zM12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', words: 'konum yer pin harita location' },
  { id: 'globe', d: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18', words: 'dünya web globe site internet' },
  { id: 'folder', d: 'M3 6h6l2 2h10v11H3z', words: 'klasör folder arşiv dosya' },
  { id: 'check', d: 'M5 12l5 5 9-10', words: 'tamam check bitti done görev' },
  { id: 'bolt', d: 'M13 3L5 14h6l-1 7 8-11h-6z', words: 'şimşek bolt hızlı enerji' },
  { id: 'palette', d: 'M12 3a9 9 0 0 0 0 18c1.5 0 2-1 2-2s-1-2 0-3 2-.5 3-.5a4 4 0 0 0 4-4c0-4.5-4-8.5-9-8.5zM7.5 11h.01M9.5 7h.01M14.5 7h.01', words: 'palet tasarım design renk palette' },
  { id: 'gear', d: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1', words: 'ayar settings gear teknik' },
  { id: 'mail', d: 'M3 6h18v12H3zM3 6l9 7 9-7', words: 'posta mail e-posta email' },
  { id: 'clock', d: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 3', words: 'saat zaman clock time süre' },
  { id: 'chart', d: 'M4 20V10M10 20V4M16 20v-7M3 20h18', words: 'grafik chart rapor istatistik analiz' },
  { id: 'cup', d: 'M5 8h12v6a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5zM17 10h2a2 2 0 0 1 0 4h-2M8 3v2M12 3v2', words: 'kahve çay cup coffee mola' },
  { id: 'gift', d: 'M4 10h16v10H4zM3 7h18v3H3zM12 7v13M12 7c-2-4-6-3-5 0M12 7c2-4 6-3 5 0', words: 'hediye gift sponsor çekiliş' },
  { id: 'mic', d: 'M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6', words: 'mikrofon mic konuşma talk sunum podcast' },
];

export const BOARD_LETTERS = [...'ABCÇDEFGĞHIİJKLMNOÖPRSŞTUÜVYZ0123456789'];

const ICONS_BY_ID = new Map(BOARD_ICONS.map((i) => [i.id, i]));

export type ParsedIcon = { type: 'icon'; icon: BoardIcon } | { type: 'text'; text: string } | { type: 'emoji'; emoji: string } | null;

/** Saklanan kapak değerini çözer; tanınmayan değer null (varsayılan pano simgesi). */
export const parseBoardIcon = (value: string | undefined): ParsedIcon => {
  if (!value) return null;
  const kind = value.slice(0, 2);
  const rest = value.slice(2);
  if (kind === 'i:') {
    const icon = ICONS_BY_ID.get(rest);
    return icon ? { type: 'icon', icon } : null;
  }
  if (kind === 't:' && rest.length > 0 && rest.length <= 2) return { type: 'text', text: rest };
  if (kind === 'e:' && rest.length > 0 && rest.length <= 16) return { type: 'emoji', emoji: rest };
  return null;
};
