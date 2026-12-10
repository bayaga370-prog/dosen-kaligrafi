const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./password');
const { todayWIB, addDays } = require('./helpers');
const { writePdfIfMissing } = require('./pdf');

const ROOT = path.join(__dirname, '..');
const UPLOAD_DIR = path.join(ROOT, 'uploads');
const DATA_DIR = path.join(ROOT, 'data');
const DEMO_VIDEO = '/media/demo-kaligrafi.webm';
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });
for (const name of ['seed-karya.jpg', 'demo-kaligrafi.webm']) {
  const asset = path.join(ROOT, 'assets', name);
  const target = path.join(UPLOAD_DIR, name);
  if (fs.existsSync(asset) && !fs.existsSync(target)) fs.copyFileSync(asset, target);
}

const db = new DatabaseSync(process.env.DB_PATH || path.join(DATA_DIR, 'qalam.db'));
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','student')),
  full_name TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS classes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama_kelas TEXT NOT NULL,
  deskripsi TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT 'Dasar',
  urutan INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS enrollments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','EXPIRED')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, class_id)
);

CREATE TABLE IF NOT EXISTS lessons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  judul TEXT NOT NULL,
  ringkasan TEXT NOT NULL DEFAULT '',
  konten_teks TEXT NOT NULL DEFAULT '',
  video_url TEXT,
  pdf_url TEXT,
  urutan INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS assessments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  tipe TEXT NOT NULL CHECK (tipe IN ('theory','practice')),
  judul TEXT NOT NULL,
  instruksi TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assessment_id INTEGER NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  tipe TEXT NOT NULL CHECK (tipe IN ('mc','essay')),
  pertanyaan TEXT NOT NULL,
  opsi TEXT,
  jawaban_benar INTEGER,
  poin INTEGER NOT NULL DEFAULT 10,
  urutan INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assessment_id INTEGER NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tipe TEXT NOT NULL CHECK (tipe IN ('theory','practice')),
  jawaban TEXT,
  file_url TEXT,
  video_url TEXT,
  nilai_otomatis REAL,
  nilai_manual REAL,
  nilai REAL,
  catatan_guru TEXT,
  status TEXT NOT NULL DEFAULT 'menunggu' CHECK (status IN ('menunggu','dinilai')),
  submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
  graded_at TEXT,
  graded_by INTEGER REFERENCES users(id),
  UNIQUE (assessment_id, user_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  isi TEXT NOT NULL,
  gambar_url TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf TEXT NOT NULL,
  device TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  nama TEXT NOT NULL,
  deskripsi TEXT NOT NULL DEFAULT '',
  harga INTEGER NOT NULL DEFAULT 0,
  stok INTEGER NOT NULL DEFAULT 0,
  kategori TEXT NOT NULL DEFAULT 'Lainnya',
  foto_url TEXT,
  video_url TEXT,
  is_featured INTEGER NOT NULL DEFAULT 0,
  is_recommended INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  urutan INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS product_variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  nama TEXT NOT NULL,
  harga INTEGER NOT NULL DEFAULT 0,
  stok INTEGER NOT NULL DEFAULT 0,
  urutan INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS product_media (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  tipe TEXT NOT NULL DEFAULT 'image' CHECK (tipe IN ('image','video')),
  urutan INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT NOT NULL UNIQUE,
  customer_id INTEGER,
  nama TEXT NOT NULL,
  whatsapp TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  alamat TEXT NOT NULL DEFAULT '',
  catatan TEXT NOT NULL DEFAULT '',
  metode TEXT NOT NULL DEFAULT 'kirim' CHECK (metode IN ('kirim','ambil')),
  subtotal INTEGER NOT NULL DEFAULT 0,
  ongkir INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'menunggu_ongkir',
  bukti_url TEXT,
  admin_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  variant_id INTEGER REFERENCES product_variants(id) ON DELETE SET NULL,
  nama_produk TEXT NOT NULL,
  nama_varian TEXT,
  harga INTEGER NOT NULL DEFAULT 0,
  jumlah INTEGER NOT NULL DEFAULT 1,
  subtotal INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_products_active ON products(is_active, urutan);
CREATE INDEX IF NOT EXISTS idx_variants_product ON product_variants(product_id, urutan);
CREATE INDEX IF NOT EXISTS idx_product_media ON product_media(product_id, urutan);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, created_at);
CREATE INDEX IF NOT EXISTS idx_order_items ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_enroll_user ON enrollments(user_id);
CREATE INDEX IF NOT EXISTS idx_lessons_class ON lessons(class_id, urutan);
CREATE INDEX IF NOT EXISTS idx_assess_lesson ON assessments(lesson_id);
CREATE INDEX IF NOT EXISTS idx_questions_assess ON questions(assessment_id, urutan);
CREATE INDEX IF NOT EXISTS idx_subs_user ON submissions(user_id, status);
CREATE INDEX IF NOT EXISTS idx_subs_assess ON submissions(assessment_id);
CREATE INDEX IF NOT EXISTS idx_comments_lesson ON comments(lesson_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  whatsapp TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS customer_sessions (
  id TEXT PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_customer_sessions ON customer_sessions(customer_id);
`);

// Kolom baru untuk basis data lama: akun pembeli dan rekomendasi produk.
function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((item) => item.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}
ensureColumn('orders', 'customer_id', 'INTEGER');
ensureColumn('products', 'is_recommended', 'INTEGER NOT NULL DEFAULT 0');
db.exec('CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id, created_at)');

function ts(daysAgo = 0) {
  const d = new Date(Date.now() - daysAgo * 86400000);
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function seed() {
  const today = todayWIB();
  const hash = hashPassword;

  writePdfIfMissing(path.join(UPLOAD_DIR, 'panduan-naskhi.pdf'), {
    title: 'Panduan Khat Naskhi',
    subtitle: 'Modul bacaan - Kelas Naskhi Pemula',
    paragraphs: [
      'Naskhi adalah gaya dasar yang paling jelas dibaca. Huruf ditulis dengan lebar qalam yang tetap, sehingga setiap titik (nuqthah) punya ukuran yang sama.',
      'Alat latihan: qalam ukuran 3 mm, tinta hitam, kertas halus 100 gsm, dan alas tulis yang rata. Pegang qalam dengan tiga jari, ibu jari sebagai penopang, dan jaga sudut 45-60 derajat.',
      'Urutan latihan: titik, garis pendek, alif, ba, nun, lalu sambungkan huruf. Tulis perlahan. Kecepatan datang setelah bentuk huruf benar.',
      'Ukuran huruf: alif 5 nuqthah, tinggi huruf pendek 1 nuqthah, lebar qalam sama dengan satu nuqthah. Periksa hasil dengan meletakkan ujung qalam di samping tulisan.',
      'Tanda karya: tulis tanggal dan nomor latihan di sudut kertas. Simpan karya lama untuk membandingkan kemajuan setiap dua minggu.',
    ],
  });
  writePdfIfMissing(path.join(UPLOAD_DIR, 'panduan-tsuluts.pdf'), {
    title: 'Panduan Khat Tsuluts',
    subtitle: 'Modul bacaan - Kelas Tsuluts Klasik',
    paragraphs: [
      'Tsuluts adalah khat yang luwes dan berani. Lebar qalam biasanya dua kali qalam Naskhi, dengan lengkung besar dan harakat yang mengikuti alur huruf.',
      'Langkah awal: tentukan ukuran komposisi, lalu buat garis bantu tipis dengan pensil 2H. Jangan menebalkan garis bantu. Hapus setelah tinta kering.',
      'Latih huruf tunggal lebih dahulu: alif, lam, mim, dan waw. Perhatikan perbedaan tekanan pada bagian lebar dan bagian tipis. Ujung qalam diputar, bukan ditekan.',
      'Komposisi: letakkan huruf terbesar di tengah bidang. Beri ruang kosong yang cukup di sekeliling kaligrafi. Keseimbangan datang dari berat visual, bukan dari jumlah huruf.',
      'Sebelum menulis karya akhir, buat tiga sketsa kecil. Pilih satu sketsa, lalu pindahkan ke kertas final dengan garis bantu yang ringan.',
    ],
  });
  writePdfIfMissing(path.join(UPLOAD_DIR, 'panduan-lukis.pdf'), {
    title: 'Panduan Lukis Kaligrafi',
    subtitle: 'Modul bacaan - Kelas Lukis Kaligrafi',
    paragraphs: [
      'Lukis kaligrafi memadukan kaidah huruf dengan komposisi warna. Huruf tetap harus benar. Warna dan latar mendukung huruf, bukan menutupinya.',
      'Bahan: kertas watercolor 300 gsm, cat akrilik atau tinta warna, kuas datar, dan qalam untuk garis akhir. Siapkan dua air bersih: satu untuk warna terang, satu untuk warna gelap.',
      'Tahap 1: buat sket huruf dengan pensil. Tahap 2: sapukan warna latar tipis dan biarkan kering. Tahap 3: tulis huruf dengan tinta atau qalam. Tahap 4: tambahkan aksen daun atau ornamen tipis.',
      'Jaga nilai kontras. Huruf gelap di atas latar terang lebih mudah dibaca. Jika latar ramai, beri bidang kosong di belakang huruf.',
      'Foto karya di bawah cahaya tidak langsung. Arahkan kamera tegak lurus dengan bidang lukis agar proporsi tidak berubah.',
    ],
  });

  const insUser = db.prepare(
    'INSERT INTO users (username, password_hash, role, full_name) VALUES (?, ?, ?, ?)',
  );
  const insClass = db.prepare('INSERT INTO classes (nama_kelas, deskripsi, level, urutan) VALUES (?, ?, ?, ?)');
  const insEnroll = db.prepare(
    'INSERT INTO enrollments (user_id, class_id, start_date, end_date, status) VALUES (?, ?, ?, ?, ?)',
  );
  const insLesson = db.prepare(
    'INSERT INTO lessons (class_id, judul, ringkasan, konten_teks, video_url, pdf_url, urutan) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const insAssess = db.prepare(
    'INSERT INTO assessments (lesson_id, tipe, judul, instruksi) VALUES (?, ?, ?, ?)',
  );
  const insQuestion = db.prepare(
    'INSERT INTO questions (assessment_id, tipe, pertanyaan, opsi, jawaban_benar, poin, urutan) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const insSub = db.prepare(
    'INSERT INTO submissions (assessment_id, lesson_id, user_id, tipe, jawaban, file_url, video_url, nilai_otomatis, nilai_manual, nilai, catatan_guru, status, submitted_at, graded_at, graded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const insComment = db.prepare(
    'INSERT INTO comments (lesson_id, user_id, parent_id, isi, created_at) VALUES (?, ?, ?, ?, ?)',
  );

  db.exec('BEGIN');
  try {
    const adminId = Number(insUser.run('admin', hash('admin123'), 'admin', 'Ustadz Ahmad Fauzi').lastInsertRowid);
    const salmaId = Number(insUser.run('salma', hash('salma123'), 'student', 'Salma Nur Aisyah').lastInsertRowid);
    const adibaId = Number(insUser.run('adiba', hash('adiba123'), 'student', 'Adiba Rahma').lastInsertRowid);
    const rayhanId = Number(insUser.run('rayhan', hash('rayhan123'), 'student', 'Rayhan Hakim').lastInsertRowid);
    const nadiaId = Number(insUser.run('nadia', hash('nadia123'), 'student', 'Nadia Putri').lastInsertRowid);

    const naskhiId = Number(insClass.run(
      'Naskhi Pemula',
      'Fondasi menulis khat Naskhi: proporsi huruf, ukuran nuqthah, dan latihan Alif sampai Ya. Untuk pemula yang ingin tulisan rapi dan mudah dibaca.',
      'Dasar',
      1,
    ).lastInsertRowid);
    const tsulutsId = Number(insClass.run(
      'Tsuluts Klasik',
      'Kelas lanjutan untuk menguasai lengkung dan tarikan lebar khat Tsuluts, dari latihan huruf sampai komposisi utuh.',
      'Lanjutan',
      2,
    ).lastInsertRowid);
    const lukisId = Number(insClass.run(
      'Lukis Kaligrafi',
      'Kelas seni untuk membawa kaligrafi ke atas kanvas: komposisi, warna, dan penyelesaian karya.',
      'Khusus',
      3,
    ).lastInsertRowid);

    // Tanggal berbeda untuk mendemokan banner H-7, H-3, dan status EXPIRED.
    insEnroll.run(salmaId, naskhiId, addDays(today, -30), addDays(today, 30), 'ACTIVE');
    insEnroll.run(adibaId, naskhiId, addDays(today, -57), addDays(today, 3), 'ACTIVE');
    insEnroll.run(rayhanId, tsulutsId, addDays(today, -55), addDays(today, 5), 'ACTIVE');
    insEnroll.run(nadiaId, lukisId, addDays(today, -63), addDays(today, -3), 'EXPIRED');

    const naskhiPdf = '/media/panduan-naskhi.pdf';
    const tsulutsPdf = '/media/panduan-tsuluts.pdf';
    const lukisPdf = '/media/panduan-lukis.pdf';

    const n1 = Number(insLesson.run(
      naskhiId,
      'Mengenal qalam, tinta, dan kertas',
      'Kenali alat, cara memegang qalam, dan posisi duduk sebelum menarik garis pertama.',
      `Khat Naskhi adalah tulisan yang paling dekat dengan pembaca. Gaya ini dipakai untuk mushaf, buku pelajaran, dan teks sehari-hari. Sebelum menulis huruf, kenali alatnya lebih dahulu.

Alat yang disiapkan:
• Qalam ukuran 3 mm atau 4 mm
• Tinta hitam yang tidak cepat mengering di ujung pena
• Kertas halus 100 gsm atau lebih
• Alas tulis rata dan sedikit miring

Pegang qalam dengan ibu jari, telunjuk, dan jari tengah. Ibu jari menopang batang qalam. Jangan menggenggam terlalu kuat. Sudut qalam terhadap kertas sekitar 45–60 derajat.

Duduk tegak. Letakkan kertas di depan dada, bukan di samping. Tarik napas, lalu buat garis pendek berulang sampai tekanan terasa stabil. Garis yang rata lebih penting daripada garis yang cepat.

Sebelum menutup latihan, tulis tanggal di sudut kertas. Simpan lembar latihan pertama. Dalam dua minggu, bandingkan hasilnya.`,
      DEMO_VIDEO,
      naskhiPdf,
      1,
    ).lastInsertRowid);

    const n2 = Number(insLesson.run(
      naskhiId,
      'Proporsi huruf dengan nuqthah',
      'Satu nuqthah adalah lebar satu titik tinta. Ukuran inilah yang menjaga proporsi seluruh huruf.',
      `Nuqthah adalah satuan ukur dalam kaligrafi. Satu nuqthah sama dengan lebar satu titik tinta dari ujung qalam. Semua ukuran huruf dihitung dari satuan ini.

Tinggi huruf alif dalam Naskhi umumnya 5 nuqthah. Tinggi huruf pendek seperti ba dan nun sekitar 1 nuqthah. Jarak antar baris sekitar 2 nuqthah agar harakat tidak bertabrakan.

Cara mengukur: tekan ujung qalam ke kertas hingga terbentuk titik. Letakkan titik itu di samping tulisan. Bandingkan lebar goresan dengan titik tersebut. Jika goresan lebih lebar, tekanan atau ukuran qalam perlu diperbaiki.

Latihan hari ini: buat lima baris garis bantu dengan jarak 5 nuqthah. Tulis alif di antara garis. Ulangi sampai tinggi huruf konsisten. Jangan menghapus baris yang miring. Tandai dan pelajari penyebabnya.

Konsistensi lebih penting daripada keindahan pada tahap ini. Tangan sedang membangun kebiasaan.`,
      DEMO_VIDEO,
      naskhiPdf,
      2,
    ).lastInsertRowid);

    const n3 = Number(insLesson.run(
      naskhiId,
      'Alif, Ba, dan Nun',
      'Latihan tiga huruf dasar: tarikan tegak, lengkung bawah, dan mangkuk nun.',
      `Tiga huruf ini mewakili tiga gerakan dasar Naskhi: garis tegak, lengkung, dan mangkuk.

Alif: tarik qalam dari atas ke bawah dengan satu gerakan. Tekanan tetap. Kepala alif sedikit menyerong, tidak datar. Akhiri dengan ujung runcing tanpa mengangkat qalam terlalu cepat.

Ba: mulai dengan mangkuk tipis, lalu naik ke gigi pendek. Titik ba diletakkan di bawah mangkuk dengan jarak satu nuqthah. Jangan menumpuk titik pada mangkuk.

Nun: mangkuk lebih dalam dari ba. Titik nun berada di dalam mangkuk, bukan di bawahnya. Perhatikan arah putaran qalam saat membuat mangkuk.

Latihan: tulis setiap huruf satu baris penuh. Beri jarak antar huruf selebar satu titik. Setelah selesai, lingkari tiga huruf terbaik dan tulis alasan memilihnya.`,
      DEMO_VIDEO,
      naskhiPdf,
      3,
    ).lastInsertRowid);

    const t1 = Number(insLesson.run(
      tsulutsId,
      'Karakter khat Tsuluts',
      'Mengenal irama, lebar qalam, dan lengkung khas khat Tsuluts.',
      `Tsuluts berarti sepertiga, tetapi namanya bukan sekadar ukuran. Khat ini dikenal karena lengkungnya yang besar, harakat yang luwes, dan komposisi yang berani.

Lebar qalam Tsuluts umumnya dua kali qalam Naskhi. Karena itu, setiap gerakan terlihat jelas. Kesalahan kecil juga terlihat jelas. Latihan dilakukan perlahan.

Mulai dengan huruf tunggal: alif, lam, mim, dan waw. Perhatikan bagian tebal dan tipis. Bagian tebal terbentuk saat qalam diputar, bukan saat ditekan. Ujung qalam tetap ringan di kertas.

Harakat ditulis mengikuti alur huruf. Jangan menaruh harakat di tempat yang membuat huruf terbaca lain. Jarak harakat dari huruf sekitar satu titik.

Latihan hari ini: tulis alif dan lam masing-masing lima kali. Bandingkan lengkungnya. Pilih satu bentuk yang paling stabil, lalu ulangi bentuk itu.`,
      DEMO_VIDEO,
      tsulutsPdf,
      1,
    ).lastInsertRowid);

    const t2 = Number(insLesson.run(
      tsulutsId,
      'Komposisi dan tarikan lebar',
      'Menyusun huruf menjadi satu komposisi yang seimbang di atas bidang.',
      `Komposisi adalah cara huruf menempati bidang. Huruf yang benar bisa terlihat berantakan jika komposisinya salah.

Langkah pertama: tentukan bidang. Untuk latihan, gunakan kertas A4 dengan margin 3 cm. Buat garis bantu tipis dengan pensil 2H. Jangan menekan pensil.

Langkah kedua: tentukan titik berat komposisi. Letakkan huruf terbesar di sekitar tengah, sedikit di atas garis tengah. Mata pembaca bergerak dari atas ke bawah, jadi beri ruang lebih di bawah huruf.

Langkah ketiga: susun huruf pendukung. Beri jarak yang cukup agar lengkung tidak bertabrakan. Ruang kosong adalah bagian dari komposisi.

Langkah keempat: periksa dari jarak satu meter. Jika komposisi masih terbaca dan seimbang, lanjutkan dengan tinta. Jika belum, perbaiki sketsa. Jangan memaksakan tinta pada sketsa yang belum selesai.`,
      DEMO_VIDEO,
      tsulutsPdf,
      2,
    ).lastInsertRowid);

    const l1 = Number(insLesson.run(
      lukisId,
      'Menyiapkan bidang lukis',
      'Kertas, warna, dan lapisan dasar untuk karya kaligrafi lukis.',
      `Karya lukis kaligrafi dimulai dari bidang yang siap. Kertas watercolor 300 gsm menahan air tanpa menggulung. Jika memakai kertas lebih tipis, rekatkan tepinya dengan tape kertas.

Siapkan tiga lapisan: latar, bentuk huruf, dan aksen. Latar tidak perlu penuh. Biarkan sebagian kertas tetap kosong agar huruf bernapas.

Campur warna di palet, bukan langsung di kertas. Uji warna pada potongan kertas yang sama. Tunggu kering untuk melihat warna akhir, karena akrilik berubah lebih gelap saat kering.

Tulis huruf dengan qalam atau kuas datar. Jika memakai kuas, pegang seperti qalam. Sudut kuas menentukan ketebalan garis.

Foto tahap ini untuk arsip proses. Video proses membantu pengajar melihat urutan kerja, bukan hanya hasil akhir.`,
      DEMO_VIDEO,
      lukisPdf,
      1,
    ).lastInsertRowid);

    const l2 = Number(insLesson.run(
      lukisId,
      'Komposisi kaligrafi lukis',
      'Menggabungkan kaligrafi dengan warna, latar, dan ruang kosong.',
      `Komposisi lukis mengatur tiga hal: huruf, warna, dan ruang kosong. Ketiganya harus bekerja bersama.

Tentukan satu kata atau satu frasa. Jangan menambah frasa kedua jika bidang belum cukup. Huruf utama ditulis paling akhir agar tetap tajam.

Warna latar sebaiknya lebih muda atau lebih gelap dari huruf, bukan sama terang. Kontras menjaga huruf tetap terbaca dari jarak jauh.

Tambahkan aksen dengan hemat: satu atau dua goresan tipis, atau beberapa titik emas. Aksen yang terlalu banyak membuat mata kehilangan fokus.

Setelah selesai, lihat karya dari jauh dan dari dekat. Dari jauh, periksa keseimbangan. Dari dekat, periksa ketajaman ujung huruf. Perbaiki hanya bagian yang mengganggu kedua sudut pandang itu.`,
      DEMO_VIDEO,
      lukisPdf,
      2,
    ).lastInsertRowid);

    const theoryNaskhi = Number(insAssess.run(
      n2,
      'theory',
      'Ujian Teori: Proporsi & Nuqthah',
      'Kerjakan tanpa melihat catatan. Waktu pengerjaan 20 menit. Jawaban pilihan ganda dinilai otomatis. Jawaban essay dinilai oleh pengajar.',
    ).lastInsertRowid);
    const mc1 = Number(insQuestion.run(
      theoryNaskhi,
      'mc',
      'Satu nuqthah dalam khat Naskhi diukur dari ...',
      JSON.stringify(['Panjang satu alif', 'Lebar satu titik tinta dari ujung qalam', 'Lebar kertas', 'Jarak antar baris']),
      1,
      20,
      1,
    ).lastInsertRowid);
    const mc2 = Number(insQuestion.run(
      theoryNaskhi,
      'mc',
      'Tinggi huruf alif Naskhi yang lazim adalah ...',
      JSON.stringify(['2 nuqthah', '3 nuqthah', '5 nuqthah', '7 nuqthah']),
      2,
      20,
      2,
    ).lastInsertRowid);
    const essay1 = Number(insQuestion.run(
      theoryNaskhi,
      'essay',
      'Jelaskan mengapa lebar qalam harus konsisten saat menulis Naskhi. Hubungkan jawaban Anda dengan ukuran nuqthah.',
      null,
      null,
      60,
      3,
    ).lastInsertRowid);

    const practiceNaskhi = Number(insAssess.run(
      n2,
      'practice',
      'Ujian Praktik: Basmalah Naskhi',
      `Tulis basmalah dalam khat Naskhi pada kertas A4.

Ketentuan:
• Gunakan qalam dan tinta asli, bukan alat digital.
• Foto karya dari atas, tegak lurus, dengan cahaya terang. Pastikan seluruh kertas terlihat.
• Rekam video proses 30–60 detik. Video harus memperlihatkan tangan, qalam, dan urutan goresan.
• Tulis nama dan tanggal di sudut kertas.

Penilaian: proporsi huruf, kebersihan tarikan, dan komposisi di atas kertas.`,
    ).lastInsertRowid);

    const practiceNaskhi3 = Number(insAssess.run(
      n3,
      'practice',
      'Ujian Praktik: Alif, Ba, Nun',
      `Tulis huruf alif, ba, dan nun masing-masing satu baris pada satu lembar kertas.

Ketentuan:
• Tinggi huruf mengikuti 5 nuqthah untuk alif.
• Beri jarak antar huruf selebar satu titik.
• Foto karya dan rekam video proses 30–60 detik.

Penilaian: konsistensi tinggi huruf, arah goresan, dan penempatan titik.`,
    ).lastInsertRowid);

    const theoryTsuluts = Number(insAssess.run(
      t2,
      'theory',
      'Ujian Teori: Karakter & Komposisi Tsuluts',
      'Jawab dengan singkat dan jelas. Pilihan ganda dinilai otomatis. Essay dinilai pengajar.',
    ).lastInsertRowid);
    const tmc1 = Number(insQuestion.run(
      theoryTsuluts,
      'mc',
      'Ciri utama khat Tsuluts adalah ...',
      JSON.stringify(['Hurufnya kecil dan rapat', 'Tarikan lebar dan lengkung yang luwes', 'Hanya memakai titik tanpa harakat', 'Ditulis tanpa qalam']),
      1,
      20,
      1,
    ).lastInsertRowid);
    const tmc2 = Number(insQuestion.run(
      theoryTsuluts,
      'mc',
      'Sebelum menulis komposisi Tsuluts, langkah pertama adalah ...',
      JSON.stringify(['Mewarnai kertas', 'Menyiapkan sketsa komposisi dan garis bantu', 'Memotong kertas', 'Menutup ujung qalam']),
      1,
      20,
      2,
    ).lastInsertRowid);
    const tessay = Number(insQuestion.run(
      theoryTsuluts,
      'essay',
      'Sebutkan dua hal yang membuat komposisi Tsuluts terasa seimbang, lalu jelaskan alasannya.',
      null,
      null,
      60,
      3,
    ).lastInsertRowid);

    const practiceTsuluts = Number(insAssess.run(
      t2,
      'practice',
      'Ujian Praktik: Komposisi Tsuluts',
      `Buat satu komposisi Tsuluts pada kertas A4 dengan satu kata pilihan.

Ketentuan:
• Sertakan sketsa tipis sebagai bagian dari proses.
• Foto karya akhir dari atas, tegak lurus.
• Unggah video proses 30–60 detik yang memperlihatkan cara memegang qalam dan urutan goresan.
• Tulis nama dan tanggal di belakang kertas.

Penilaian: keseimbangan komposisi, kualitas tarikan lebar, dan kebersihan harakat.`,
    ).lastInsertRowid);

    const practiceLukis = Number(insAssess.run(
      l2,
      'practice',
      'Ujian Praktik: Karya Lukis Kaligrafi',
      `Buat satu karya lukis kaligrafi berukuran minimal A4.

Ketentuan:
• Gunakan satu kata atau satu frasa. Jangan menambah frasa kedua.
• Foto karya akhir dengan cahaya tidak langsung. Kamera tegak lurus dengan bidang lukis.
• Unggah video proses minimal 60 detik: persiapan bidang, penulisan huruf, dan penyelesaian aksen.
• Sertakan judul karya dan keterangan bahan pada catatan pengumpulan.

Penilaian: kaidah huruf, komposisi warna, kebersihan bidang, dan keaslian proses.`,
    ).lastInsertRowid);

    const karya = '/media/seed-karya.jpg';

    insSub.run(
      theoryNaskhi, n2, salmaId, 'theory',
      JSON.stringify({
        [mc1]: { pilihan: 1 },
        [mc2]: { pilihan: 2 },
        [essay1]: { teks: 'Lebar qalam menentukan besar satu nuqthah. Jika lebar qalam berubah di tengah tulisan, ukuran titik juga berubah, sehingga tinggi dan jarak huruf tidak lagi seimbang. Qalam harus dipotong rata dan tekanan tangan dijaga agar semua goresan memakai satuan yang sama.', skor: 45 },
      }),
      null, null, 40, 45, 85,
      'Pemahaman nuqthah sudah baik. Perbaiki kalimat terakhir agar lebih ringkas dan tambahkan contoh pengukuran.',
      'dinilai', ts(12), ts(10), adminId,
    );
    insSub.run(
      practiceNaskhi, n2, salmaId, 'practice',
      null, karya, null, null, 88, 88,
      'Goresan alif sudah tegas dan bersih. Mangkuk ba sedikit terlalu dalam. Pertahankan jarak titik pada latihan berikutnya.',
      'dinilai', ts(11), ts(9), adminId,
    );
    insSub.run(
      practiceNaskhi3, n3, salmaId, 'practice',
      null, karya, null, null, 90, 90,
      'Konsistensi tinggi huruf sangat baik. Titik nun sudah tepat di dalam mangkuk. Lanjutkan ke huruf sambung.',
      'dinilai', ts(6), ts(5), adminId,
    );

    insSub.run(
      theoryTsuluts, t2, rayhanId, 'theory',
      JSON.stringify({
        [tmc1]: { pilihan: 1 },
        [tmc2]: { pilihan: 1 },
        [tessay]: { teks: 'Ruang kosong yang cukup membuat huruf besar terlihat jelas, dan berat visual terbagi antara huruf utama dan huruf pendukung. Garis bantu juga membantu menjaga lengkung tetap sejajar.' },
      }),
      null, null, 40, null, null, null, 'menunggu', ts(2), null, null,
    );
    insSub.run(
      practiceTsuluts, t2, rayhanId, 'practice',
      null, karya, null, null, null, null, null,
      'menunggu', ts(1), null, null,
    );

    insSub.run(
      practiceLukis, l2, nadiaId, 'practice',
      null, karya, null, null, 78, 78,
      'Komposisi warna sudah hangat. Huruf utama perlu lebih tegas agar tidak tenggelam di latar. Perbaiki kontras pada karya berikutnya.',
      'dinilai', ts(20), ts(18), adminId,
    );

    const q1 = Number(insComment.run(
      n1, salmaId, null,
      'Ustadz, saat menarik huruf ba, ujung qalam sering pecah. Apakah tekanan saya terlalu kuat?',
      ts(8),
    ).lastInsertRowid);
    insComment.run(
      n1, adminId, q1,
      'Kemungkinan besar iya. Kurangi tekanan dan putar qalam perlahan, jangan ditekan. Pastikan juga ujung qalam dipotong rata. Coba tiga garis pendek dahulu sebelum menulis huruf.',
      ts(8),
    );
    insComment.run(
      t2, rayhanId, null,
      'Untuk komposisi bundar, apakah boleh memakai garis bantu pensil?',
      ts(1),
    );

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function runExpiry() {
  const result = db
    .prepare("UPDATE enrollments SET status = 'EXPIRED' WHERE status = 'ACTIVE' AND end_date < ?")
    .run(todayWIB());
  return Number(result.changes);
}

if (Number(db.prepare('SELECT COUNT(*) AS c FROM users').get().c) === 0) {
  seed();
}
function seedShop() {
  const insSetting = db.prepare('INSERT INTO site_settings (key, value) VALUES (?, ?)');
  const insProduct = db.prepare(`
    INSERT INTO products (slug, nama, deskripsi, harga, stok, kategori, foto_url, is_featured, is_active, urutan)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `);
  const insVariant = db.prepare('INSERT INTO product_variants (product_id, nama, harga, stok, urutan) VALUES (?, ?, ?, ?, ?)');
  const insMedia = db.prepare('INSERT INTO product_media (product_id, url, tipe, urutan) VALUES (?, ?, ?, ?)');

  const photo = '/static/img/atelier.jpg';
  const settingRows = [
    ['hero_eyebrow', 'Kelas privat · seni & khat'],
    ['hero_title', 'Belajar khat dengan bimbingan, lalu miliki alat dan karyanya.'],
    ['hero_text', 'Qalam Studio membuka ruang belajar kaligrafi Arab untuk pemula sampai lanjutan. Kelas berjalan privat, karya dinilai langsung oleh pengajar, dan toko menyediakan alat tulis serta karya kaligrafi pilihan.'],
    ['about_title', 'Satu ruang untuk belajar dan berkarya'],
    ['about_text', 'Setiap siswa mendapat kelas privat, materi bertahap, koreksi tashih dari pengajar, dan sertifikat setelah semua ujian dinilai.\n\nToko Qalam Studio menyediakan qalam, tinta, kertas latihan, dan karya kaligrafi. Pembeli tidak harus menjadi siswa. Semua pesanan dikirim dari studio di Yogyakarta.'],
    ['quote', 'Kaligrafi adalah geometri yang lahir dari jiwa.'],
    ['quote_ref', '— Qalam Studio'],
    ['wa', '6281234567890'],
    ['email', 'halo@qalamstudio.id'],
    ['address', 'Jl. Kaliurang KM 5, Sleman, Yogyakarta'],
    ['instagram', '@qalamstudio'],
    ['bank_name', 'Bank Syariah Indonesia'],
    ['bank_account', '7123456789'],
    ['bank_holder', 'Qalam Studio'],
    ['pay_note', 'Transfer sesuai total pesanan, lalu unggah foto bukti transfer di halaman pesanan. Pesanan diproses setelah bukti diverifikasi.'],
    ['shipping_note', 'Ongkos kirim dihitung oleh pengajar setelah pesanan masuk. Anda akan melihat total akhir sebelum membayar.'],
  ];

  const products = [
    {
      slug: 'qalam-handam-3mm',
      nama: 'Qalam Handam 3 mm',
      deskripsi: 'Qalam potong tangan dari bambu pilihan. Ujung sudah diraut dan siap dipakai untuk latihan khat Naskhi.\n\nSetiap qalam diperiksa satu per satu. Lebar mata 3 mm cocok untuk pemula.',
      harga: 85000,
      stok: 12,
      kategori: 'Alat tulis',
      featured: 1,
      urutan: 1,
    },
    {
      slug: 'tinta-kaligrafi-hitam-50ml',
      nama: 'Tinta Kaligrafi Hitam 50 ml',
      deskripsi: 'Tinta hitam pekat dengan daya lekat baik di kertas halus. Tidak cepat mengering di ujung qalam sehingga tarikan tetap lancar.',
      harga: 65000,
      stok: 20,
      kategori: 'Alat tulis',
      featured: 0,
      urutan: 2,
    },
    {
      slug: 'kertas-latihan-a4-50-lembar',
      nama: 'Kertas Latihan A4 (50 lembar)',
      deskripsi: 'Kertas halus 100 gsm untuk latihan khat. Permukaan rata, tidak mudah tembus tinta, dan cocok untuk qalam maupun kuas.',
      harga: 45000,
      stok: 30,
      kategori: 'Kertas',
      featured: 0,
      urutan: 3,
    },
    {
      slug: 'set-pemula-khat-naskhi',
      nama: 'Set Pemula Khat Naskhi',
      deskripsi: 'Paket lengkap untuk memulai kelas Naskhi: qalam, tinta, kertas latihan, dan panduan cetak. Tersedia dua ukuran qalam.',
      harga: 185000,
      stok: 8,
      kategori: 'Paket',
      featured: 1,
      urutan: 4,
    },
  ];

  db.exec('BEGIN');
  try {
    for (const [key, value] of settingRows) insSetting.run(key, value);

    for (const item of products) {
      const id = Number(insProduct.run(
        item.slug,
        item.nama,
        item.deskripsi,
        item.harga,
        item.stok,
        item.kategori,
        photo,
        item.featured,
        item.urutan,
      ).lastInsertRowid);
      insMedia.run(id, photo, 'image', 0);
      if (item.slug === 'set-pemula-khat-naskhi') {
        insVariant.run(id, 'Qalam 3 mm', 185000, 5, 1);
        insVariant.run(id, 'Qalam 5 mm', 195000, 3, 2);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function seedCustomer() {
  const username = 'pembeli';
  if (db.prepare('SELECT id FROM customers WHERE username = ?').get(username)) return;
  db.prepare('INSERT INTO customers (username, password_hash, full_name, whatsapp, address) VALUES (?, ?, ?, ?, ?)')
    .run(
      username,
      hashPassword('pembeli123'),
      'Rina Pembeli',
      '081234567890',
      'Jl. Melati No. 12, Sleman, Yogyakarta 55281',
    );
}

runExpiry();
if (Number(db.prepare('SELECT COUNT(*) AS c FROM site_settings').get().c) === 0) seedShop();
if (Number(db.prepare('SELECT COUNT(*) AS c FROM customers').get().c) === 0) seedCustomer();

module.exports = { db, runExpiry, UPLOAD_DIR, DEMO_VIDEO };
