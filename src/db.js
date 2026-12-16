const path = require('node:path');
const fs = require('node:fs');
const pg = require('./postgres');
const { hashPassword } = require('./password');
const { todayWIB, addDays } = require('./helpers');
const { writePdfIfMissing } = require('./pdf');

const ROOT = path.join(__dirname, '..');
const UPLOAD_DIR = path.join(ROOT, 'uploads');
const DEMO_VIDEO = '/media/demo-kaligrafi.webm';
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
for (const name of ['seed-karya.jpg', 'demo-kaligrafi.webm']) {
  const asset = path.join(ROOT, 'assets', name);
  const target = path.join(UPLOAD_DIR, name);
  if (fs.existsSync(asset) && !fs.existsSync(target)) fs.copyFileSync(asset, target);
}

const { query, one, all, run, transaction } = pg;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (id SERIAL PRIMARY KEY, username TEXT NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('admin','student')), full_name TEXT NOT NULL, whatsapp TEXT NOT NULL DEFAULT '', must_change_password INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')));
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_idx ON users (LOWER(username));
CREATE TABLE IF NOT EXISTS classes (id SERIAL PRIMARY KEY, nama_kelas TEXT NOT NULL, deskripsi TEXT NOT NULL DEFAULT '', level TEXT NOT NULL DEFAULT 'Dasar', harga INTEGER NOT NULL DEFAULT 0, urutan INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')));
CREATE TABLE IF NOT EXISTS enrollments (id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE, start_date TEXT NOT NULL, end_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','EXPIRED')), created_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')), UNIQUE (user_id, class_id));
CREATE TABLE IF NOT EXISTS lessons (id SERIAL PRIMARY KEY, class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE, judul TEXT NOT NULL, ringkasan TEXT NOT NULL DEFAULT '', konten_teks TEXT NOT NULL DEFAULT '', video_url TEXT, pdf_url TEXT, urutan INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')));
CREATE TABLE IF NOT EXISTS assessments (id SERIAL PRIMARY KEY, lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE, tipe TEXT NOT NULL CHECK (tipe IN ('theory','practice')), judul TEXT NOT NULL, instruksi TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')));
CREATE TABLE IF NOT EXISTS questions (id SERIAL PRIMARY KEY, assessment_id INTEGER NOT NULL REFERENCES assessments(id) ON DELETE CASCADE, tipe TEXT NOT NULL CHECK (tipe IN ('mc','essay')), pertanyaan TEXT NOT NULL, opsi TEXT, jawaban_benar INTEGER, poin INTEGER NOT NULL DEFAULT 10, urutan INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS submissions (id SERIAL PRIMARY KEY, assessment_id INTEGER NOT NULL REFERENCES assessments(id) ON DELETE CASCADE, lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, tipe TEXT NOT NULL CHECK (tipe IN ('theory','practice')), jawaban TEXT, file_url TEXT, video_url TEXT, nilai_otomatis REAL, nilai_manual REAL, nilai REAL, catatan_guru TEXT, status TEXT NOT NULL DEFAULT 'menunggu' CHECK (status IN ('menunggu','dinilai')), submitted_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')), graded_at TEXT, graded_by INTEGER REFERENCES users(id), UNIQUE (assessment_id, user_id));
CREATE TABLE IF NOT EXISTS comments (id SERIAL PRIMARY KEY, lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, parent_id INTEGER REFERENCES comments(id) ON DELETE CASCADE, isi TEXT NOT NULL, gambar_url TEXT, created_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')));
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, csrf TEXT NOT NULL, device TEXT NOT NULL DEFAULT '', user_agent TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')), last_seen TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')), expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS products (id SERIAL PRIMARY KEY, slug TEXT NOT NULL UNIQUE, nama TEXT NOT NULL, deskripsi TEXT NOT NULL DEFAULT '', harga INTEGER NOT NULL DEFAULT 0, stok INTEGER NOT NULL DEFAULT 0, kategori TEXT NOT NULL DEFAULT 'Lainnya', foto_url TEXT, video_url TEXT, is_featured INTEGER NOT NULL DEFAULT 0, is_recommended INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1, urutan INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')));
CREATE TABLE IF NOT EXISTS product_variants (id SERIAL PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE, nama TEXT NOT NULL, harga INTEGER NOT NULL DEFAULT 0, stok INTEGER NOT NULL DEFAULT 0, urutan INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS product_media (id SERIAL PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE, url TEXT NOT NULL, tipe TEXT NOT NULL DEFAULT 'image' CHECK (tipe IN ('image','video')), urutan INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS orders (id SERIAL PRIMARY KEY, kode TEXT NOT NULL UNIQUE, customer_id INTEGER, nama TEXT NOT NULL, whatsapp TEXT NOT NULL, email TEXT NOT NULL DEFAULT '', alamat TEXT NOT NULL DEFAULT '', catatan TEXT NOT NULL DEFAULT '', metode TEXT NOT NULL DEFAULT 'kirim' CHECK (metode IN ('kirim','ambil')), subtotal INTEGER NOT NULL DEFAULT 0, ongkir INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0, discount INTEGER NOT NULL DEFAULT 0, coupon_code TEXT, status TEXT NOT NULL DEFAULT 'menunggu_ongkir', tipe TEXT NOT NULL DEFAULT 'produk', class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL, student_id INTEGER REFERENCES users(id) ON DELETE SET NULL, credential_username TEXT, credential_password TEXT, bukti_url TEXT, admin_note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')), updated_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')));
CREATE TABLE IF NOT EXISTS coupons (id SERIAL PRIMARY KEY, kode TEXT NOT NULL UNIQUE, tipe TEXT NOT NULL CHECK (tipe IN ('percent','fixed')), nilai INTEGER NOT NULL DEFAULT 0, min_order INTEGER NOT NULL DEFAULT 0, max_uses INTEGER NOT NULL DEFAULT 0, used_count INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1, starts_at TEXT, ends_at TEXT, created_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')));
CREATE TABLE IF NOT EXISTS order_items (id SERIAL PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, product_id INTEGER REFERENCES products(id) ON DELETE SET NULL, variant_id INTEGER REFERENCES product_variants(id) ON DELETE SET NULL, nama_produk TEXT NOT NULL, nama_varian TEXT, harga INTEGER NOT NULL DEFAULT 0, jumlah INTEGER NOT NULL DEFAULT 1, subtotal INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS customers (id SERIAL PRIMARY KEY, username TEXT NOT NULL, password_hash TEXT NOT NULL, full_name TEXT NOT NULL, whatsapp TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')));
CREATE UNIQUE INDEX IF NOT EXISTS customers_username_lower_idx ON customers (LOWER(username));
CREATE TABLE IF NOT EXISTS product_reviews (id SERIAL PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE, customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE, order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL, rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5), komentar TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')), UNIQUE (product_id, customer_id));
CREATE TABLE IF NOT EXISTS customer_addresses (id SERIAL PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE, label TEXT NOT NULL DEFAULT '', nama TEXT NOT NULL, whatsapp TEXT NOT NULL DEFAULT '', alamat TEXT NOT NULL, is_default INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')));
CREATE TABLE IF NOT EXISTS notifications (id SERIAL PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE, order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL, title TEXT NOT NULL, message TEXT NOT NULL DEFAULT '', is_read INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')));
CREATE TABLE IF NOT EXISTS customer_sessions (id TEXT PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE, user_agent TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')), last_seen TEXT NOT NULL DEFAULT (to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')), expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS shop_cart_items (id BIGSERIAL PRIMARY KEY, token TEXT NOT NULL, product_id INTEGER NOT NULL, variant_id INTEGER, jumlah INTEGER NOT NULL DEFAULT 1 CHECK (jumlah BETWEEN 1 AND 10), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS shop_cart_items_unique_idx ON shop_cart_items (token, product_id, COALESCE(variant_id, 0));
CREATE INDEX IF NOT EXISTS shop_cart_items_token_idx ON shop_cart_items (token);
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
CREATE INDEX IF NOT EXISTS idx_customer_sessions ON customer_sessions(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id, created_at);
ALTER TABLE classes ADD COLUMN IF NOT EXISTS harga INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS tipe TEXT NOT NULL DEFAULT 'produk';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS student_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS credential_username TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS credential_password TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS coupon_code TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS whatsapp TEXT NOT NULL DEFAULT '';
`;


async function initSchema() {
  const statements = SCHEMA.split(';').map((s) => s.trim()).filter(Boolean);
  for (const stmt of statements) {
    await query(stmt);
  }
}

function ts(daysAgo = 0) {
  const d = new Date(Date.now() - daysAgo * 86400000);
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

async function seed() {
  const today = todayWIB();
  const hash = hashPassword;
  await transaction(async (run) => {
    await run('INSERT INTO users (username, password_hash, role, full_name) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', ['admin', hash('admin123'), 'admin', 'Ustadz Ahmad Fauzi']);
    await run('INSERT INTO users (username, password_hash, role, full_name) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', ['salma', hash('salma123'), 'student', 'Salma Nur Aisyah']);
    await run('INSERT INTO users (username, password_hash, role, full_name) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', ['adiba', hash('adiba123'), 'student', 'Adiba Rahma']);
    await run('INSERT INTO users (username, password_hash, role, full_name) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', ['rayhan', hash('rayhan123'), 'student', 'Rayhan Hakim']);
    await run('INSERT INTO users (username, password_hash, role, full_name) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', ['nadia', hash('nadia123'), 'student', 'Nadia Putri']);
    const naskhiId = (await run('INSERT INTO classes (nama_kelas, deskripsi, level, harga, urutan) VALUES (?, ?, ?, ?, ?)', ['Naskhi Pemula', 'Fondasi menulis khat Naskhi.', 'Dasar', 450000, 1])).lastInsertRowid;
    const tsulutsId = (await run('INSERT INTO classes (nama_kelas, deskripsi, level, harga, urutan) VALUES (?, ?, ?, ?, ?)', ['Tsuluts Klasik', 'Kelas lanjutan Tsuluts.', 'Lanjutan', 650000, 2])).lastInsertRowid;
    const lukisId = (await run('INSERT INTO classes (nama_kelas, deskripsi, level, harga, urutan) VALUES (?, ?, ?, ?, ?)', ['Lukis Kaligrafi', 'Kelas seni lukis kaligrafi.', 'Khusus', 750000, 3])).lastInsertRowid;
    const salma = (await run('SELECT id FROM users WHERE username = ?', ['salma'])).rows[0];
    const adiba = (await run('SELECT id FROM users WHERE username = ?', ['adiba'])).rows[0];
    const rayhan = (await run('SELECT id FROM users WHERE username = ?', ['rayhan'])).rows[0];
    const nadia = (await run('SELECT id FROM users WHERE username = ?', ['nadia'])).rows[0];
    await run('INSERT INTO enrollments (user_id, class_id, start_date, end_date, status) VALUES (?, ?, ?, ?, ?)', [salma.id, naskhiId, addDays(today, -30), addDays(today, 30), 'ACTIVE']);
    await run('INSERT INTO enrollments (user_id, class_id, start_date, end_date, status) VALUES (?, ?, ?, ?, ?)', [adiba.id, naskhiId, addDays(today, -57), addDays(today, 3), 'ACTIVE']);
    await run('INSERT INTO enrollments (user_id, class_id, start_date, end_date, status) VALUES (?, ?, ?, ?, ?)', [rayhan.id, tsulutsId, addDays(today, -55), addDays(today, 5), 'ACTIVE']);
    await run('INSERT INTO enrollments (user_id, class_id, start_date, end_date, status) VALUES (?, ?, ?, ?, ?)', [nadia.id, lukisId, addDays(today, -63), addDays(today, -3), 'EXPIRED']);
  });
}

async function seedShop() {
  const photo = '/static/img/atelier.jpg';
  const settingRows = [
    ['hero_eyebrow', 'Kelas privat · seni & khat'],
    ['hero_title', 'Belajar khat dengan bimbingan, lalu miliki alat dan karyanya.'],
    ['hero_text', 'Qalam Studio membuka ruang belajar kaligrafi Arab.'],
    ['about_title', 'Satu ruang untuk belajar dan berkarya'],
    ['about_text', 'Setiap siswa mendapat kelas privat.'],
    ['quote', 'Kaligrafi adalah geometri yang lahir dari jiwa.'],
    ['quote_ref', '— Qalam Studio'],
    ['wa', '6281234567890'],
    ['email', 'halo@qalamstudio.id'],
    ['address', 'Jl. Kaliurang KM 5, Sleman, Yogyakarta'],
    ['instagram', '@qalamstudio'],
    ['bank_name', 'Bank Syariah Indonesia'],
    ['bank_account', '7123456789'],
    ['bank_holder', 'Qalam Studio'],
    ['pay_note', 'Transfer sesuai total pesanan, lalu unggah foto bukti transfer.'],
    ['shipping_note', 'Ongkos kirim dihitung oleh pengajar setelah pesanan masuk.'],
  ];
  const products = [
    { slug: 'qalam-handam-3mm', nama: 'Qalam Handam 3 mm', deskripsi: 'Qalam potong tangan.', harga: 85000, stok: 12, kategori: 'Alat tulis', featured: 1, urutan: 1 },
    { slug: 'tinta-kaligrafi-hitam-50ml', nama: 'Tinta Kaligrafi Hitam 50 ml', deskripsi: 'Tinta hitam pekat.', harga: 65000, stok: 20, kategori: 'Alat tulis', featured: 0, urutan: 2 },
    { slug: 'kertas-latihan-a4-50-lembar', nama: 'Kertas Latihan A4 (50 lembar)', deskripsi: 'Kertas halus 100 gsm.', harga: 45000, stok: 30, kategori: 'Kertas', featured: 0, urutan: 3 },
    { slug: 'set-pemula-khat-naskhi', nama: 'Set Pemula Khat Naskhi', deskripsi: 'Paket lengkap.', harga: 185000, stok: 8, kategori: 'Paket', featured: 1, urutan: 4 },
  ];
  await transaction(async (run) => {
    for (const [key, value] of settingRows) await run('INSERT INTO site_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING', [key, value]);
    for (const item of products) {
      const r = await run('INSERT INTO products (slug, nama, deskripsi, harga, stok, kategori, foto_url, is_featured, is_active, urutan) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT (slug) DO NOTHING', [item.slug, item.nama, item.deskripsi, item.harga, item.stok, item.kategori, photo, item.featured, item.urutan]);
      const id = r.lastInsertRowid;
      if (id) {
        await run('INSERT INTO product_media (product_id, url, tipe, urutan) VALUES (?, ?, ?, ?)', [id, photo, 'image', 0]);
        if (item.slug === 'set-pemula-khat-naskhi') {
          await run('INSERT INTO product_variants (product_id, nama, harga, stok, urutan) VALUES (?, ?, ?, ?, ?)', [id, 'Qalam 3 mm', 185000, 5, 1]);
          await run('INSERT INTO product_variants (product_id, nama, harga, stok, urutan) VALUES (?, ?, ?, ?, ?)', [id, 'Qalam 5 mm', 195000, 3, 2]);
        }
      }
    }
  });
}

async function seedCustomer() {
  const row = await one('SELECT id FROM customers WHERE username = ?', ['pembeli']);
  if (row) return;
  await run('INSERT INTO customers (username, password_hash, full_name, whatsapp, address) VALUES (?, ?, ?, ?, ?)', ['pembeli', hashPassword('pembeli123'), 'Rina Pembeli', '081234567890', 'Jl. Melati No. 12, Sleman, Yogyakarta 55281']);
}

async function runExpiry() {
  const res = await run("UPDATE enrollments SET status = 'EXPIRED' WHERE status = 'ACTIVE' AND end_date < ?", [todayWIB()]);
  return Number(res.rowCount);
}

async function initDb() {
  await initSchema();
  await runExpiry();
  const usersCount = await one('SELECT COUNT(*) AS c FROM users');
  if (Number(usersCount.c) === 0) await seed();
  const settingsCount = await one('SELECT COUNT(*) AS c FROM site_settings');
  if (Number(settingsCount.c) === 0) await seedShop();
  const customersCount = await one('SELECT COUNT(*) AS c FROM customers');
  if (Number(customersCount.c) === 0) await seedCustomer();
  // Isi harga demo hanya bila belum ada satu pun kelas yang punya harga.
  const pricedCount = await one('SELECT COUNT(*) AS c FROM classes WHERE harga > 0');
  if (Number(pricedCount.c) === 0) {
    await run(`
      UPDATE classes SET harga = CASE nama_kelas
        WHEN 'Naskhi Pemula' THEN 450000
        WHEN 'Tsuluts Klasik' THEN 650000
        WHEN 'Lukis Kaligrafi' THEN 750000
        ELSE harga END
      WHERE harga = 0
    `);
  }
}

module.exports = { query, one, all, run, transaction, initDb, initSchema, runExpiry, UPLOAD_DIR, DEMO_VIDEO, ts };
