import { Link } from 'react-router-dom';

import styles from './Gizlilik.module.css';

/** Herkese açık gizlilik sayfası (/gizlilik): girişsiz görünür. */
export const Gizlilik = () => (
  <main className={styles.page}>
    <article className={styles.card}>
      <Link className={styles.back} to="/pano">
        ← Pano
      </Link>
      <h1>Gizlilik</h1>
      <p className={styles.date}>Son güncelleme: 19 Aralık 2026</p>

      <h2>Hangi veriyi tutuyoruz</h2>
      <ul>
        <li>E-posta adresin.</li>
        <li>Google ile girersen adın, e-postan ve profil resmin.</li>
        <li>Oluşturduğun panoların içeriği ve sürüm geçmişi.</li>
      </ul>

      <h2>Nerede duruyor</h2>
      <ul>
        <li>Hesap ve giriş bilgileri Supabase Auth'ta (eu-central-1, Frankfurt) tutulur.</li>
        <li>Panolar ve sürüm geçmişi Cloudflare Durable Objects üzerinde tutulur.</li>
      </ul>

      <h2>Ne için kullanıyoruz</h2>
      <p>Yalnızca giriş yapman ve panonun çalışması için. Başka bir amaçla kullanılmaz.</p>

      <h2>Paylaşım</h2>
      <p>Verilerin kimseyle paylaşılmaz ve satılmaz. Reklam ve izleme yok.</p>

      <h2>Çerezler</h2>
      <p>Yalnızca oturumunu açık tutan bilgi saklanır. Başka çerez ya da izleyici kullanılmaz.</p>

      <h2>Silme talebi</h2>
      <p>
        Hesabının ve verilerinin silinmesi için <Link to="/iletisim?konu=silme">iletişim sayfasından</Link> yaz.
      </p>

      <h2>İletişim mesajları</h2>
      <p>
        İletişim formuna yazdığın ad, e-posta ve mesaj yalnızca sana yanıt vermek için saklanır. Silinmesini istersen{' '}
        <Link to="/iletisim?konu=silme">iletişim sayfasından</Link> yaz; mesajın silinir.
      </p>
    </article>
  </main>
);
