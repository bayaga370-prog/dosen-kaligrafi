const express = require('express');
const { db } = require('../db');
const shop = require('../shop');
const { requireAdmin, csrfProtect } = require('../auth');
const { productUpload, mediaUrl, removeFiles } = require('../uploads');

const router = express.Router();
router.use(requireAdmin);

function notFound(res) {
  return res.status(404).render('message', {
    title: 'Tidak ditemukan',
    heading: 'Data tidak ditemukan',
    body: 'Data yang Anda cari sudah tidak tersedia.',
    actionHref: '/toko-admin',
    actionLabel: 'Kembali ke panel toko',
  });
}

function money(value) {
  const n = Math.round(Number(value) || 0);
  return Math.max(0, Math.min(500000000, n));
}

function productsWithStock() {
  return db.prepare('SELECT * FROM products ORDER BY urutan, id').all().map((product) => shop.productWithStock(product));
}

function redirectProduct(res, id, message) {
  return res.redirect(`/toko-admin/produk/${id}?ok=` + encodeURIComponent(message));
}

router.get('/', (req, res) => {
  const counts = shop.countOrdersByStatus();
  const revenue = Number(db.prepare(`
    SELECT COALESCE(SUM(total), 0) AS s FROM orders WHERE status IN ('diproses','dikirim','selesai')
  `).get().s);
  const waiting = (counts.menunggu_ongkir || 0) + (counts.menunggu_verifikasi || 0);
  const products = productsWithStock();
  const lowStock = products.filter((item) => item.is_active && item.stok_total <= 5).slice(0, 6);
  const recent = db.prepare('SELECT * FROM orders ORDER BY created_at DESC, id DESC LIMIT 6').all();
  res.render('toko-admin/dashboard', {
    title: 'Panel toko',
    active: 'shop-home',
    counts,
    revenue,
    waiting,
    products: products.length,
    activeProducts: products.filter((item) => item.is_active).length,
    lowStock,
    recent,
  });
});

router.get('/produk', (req, res) => {
  res.render('toko-admin/products', {
    title: 'Produk',
    active: 'shop-products',
    products: productsWithStock(),
    error: typeof req.query.err === 'string' ? req.query.err : null,
  });
});

router.post('/produk', productUpload.fields([
  { name: 'foto', maxCount: 1 },
  { name: 'video', maxCount: 1 },
]), csrfProtect, (req, res) => {
  const nama = String(req.body.nama || '').trim().slice(0, 100);
  const deskripsi = String(req.body.deskripsi || '').trim().slice(0, 5000);
  const kategori = String(req.body.kategori || 'Lainnya').trim().slice(0, 40) || 'Lainnya';
  const harga = money(req.body.harga);
  const stok = Math.max(0, Math.min(100000, Math.floor(Number(req.body.stok) || 0)));
  const featured = req.body.is_featured ? 1 : 0;
  const active = req.body.is_active ? 1 : 0;
  const fotoFile = req.files && req.files.foto && req.files.foto[0];
  const videoFile = req.files && req.files.video && req.files.video[0];

  if (nama.length < 3) {
    removeFiles(req.files || {});
    return res.redirect('/toko-admin/produk?err=' + encodeURIComponent('Nama produk minimal 3 karakter.'));
  }

  const slug = shop.uniqueSlug(nama);
  const urutan = Number(db.prepare('SELECT COALESCE(MAX(urutan), 0) + 1 AS n FROM products').get().n);
  const result = db.prepare(`
    INSERT INTO products (slug, nama, deskripsi, harga, stok, kategori, foto_url, video_url, is_featured, is_recommended, is_active, urutan)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    slug, nama, deskripsi, harga, stok, kategori,
    fotoFile ? mediaUrl(fotoFile) : null,
    videoFile ? mediaUrl(videoFile) : null,
    featured, req.body.is_recommended ? 1 : 0, active, urutan,
  );
  redirectProduct(res, Number(result.lastInsertRowid), 'Produk dibuat. Tambahkan foto dan varian bila perlu.');
});

router.get('/produk/:id', (req, res) => {
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  if (!product) return notFound(res);
  res.render('toko-admin/product', {
    title: product.nama,
    active: 'shop-products',
    product: shop.productWithStock(product),
    media: shop.productPhotos(product.id),
    categories: db.prepare('SELECT DISTINCT kategori FROM products ORDER BY kategori').all().map((row) => row.kategori),
  });
});

router.post('/produk/:id', productUpload.fields([
  { name: 'foto', maxCount: 1 },
  { name: 'video', maxCount: 1 },
]), csrfProtect, (req, res) => {
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  if (!product) {
    removeFiles(req.files || {});
    return notFound(res);
  }
  const nama = String(req.body.nama || '').trim().slice(0, 100);
  if (nama.length < 3) {
    removeFiles(req.files || {});
    return res.redirect(`/toko-admin/produk/${product.id}?err=` + encodeURIComponent('Nama produk minimal 3 karakter.'));
  }
  const harga = money(req.body.harga);
  const stok = Math.max(0, Math.min(100000, Math.floor(Number(req.body.stok) || 0)));
  const fotoFile = req.files && req.files.foto && req.files.foto[0];
  const videoFile = req.files && req.files.video && req.files.video[0];

  db.prepare(`
    UPDATE products SET nama = ?, deskripsi = ?, harga = ?, stok = ?, kategori = ?,
      foto_url = ?, video_url = ?, is_featured = ?, is_recommended = ?, is_active = ?, slug = ?
    WHERE id = ?
  `).run(
    nama,
    String(req.body.deskripsi || '').trim().slice(0, 5000),
    harga,
    stok,
    String(req.body.kategori || 'Lainnya').trim().slice(0, 40) || 'Lainnya',
    fotoFile ? mediaUrl(fotoFile) : product.foto_url,
    videoFile ? mediaUrl(videoFile) : (req.body.hapus_video ? null : product.video_url),
    req.body.is_featured ? 1 : 0,
    req.body.is_recommended ? 1 : 0,
    req.body.is_active ? 1 : 0,
    shop.uniqueSlug(nama, product.id),
    product.id,
  );
  redirectProduct(res, product.id, 'Produk disimpan.');
});

router.post('/produk/:id/hapus', csrfProtect, (req, res) => {
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  if (!product) return notFound(res);
  db.prepare('DELETE FROM products WHERE id = ?').run(product.id);
  res.redirect('/toko-admin/produk?ok=' + encodeURIComponent('Produk dihapus.'));
});

router.post('/produk/:id/varian', csrfProtect, (req, res) => {
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  if (!product) return notFound(res);
  const nama = String(req.body.nama || '').trim().slice(0, 60);
  if (nama.length < 1) {
    return res.redirect(`/toko-admin/produk/${product.id}?err=` + encodeURIComponent('Nama varian wajib diisi.'));
  }
  const urutan = Number(db.prepare('SELECT COALESCE(MAX(urutan), 0) + 1 AS n FROM product_variants WHERE product_id = ?').get(product.id).n);
  db.prepare('INSERT INTO product_variants (product_id, nama, harga, stok, urutan) VALUES (?, ?, ?, ?, ?)')
    .run(
      product.id,
      nama,
      money(req.body.harga || product.harga),
      Math.max(0, Math.min(100000, Math.floor(Number(req.body.stok) || 0))),
      urutan,
    );
  redirectProduct(res, product.id, 'Varian ditambahkan.');
});

router.post('/variant/:id/hapus', csrfProtect, (req, res) => {
  const variant = db.prepare('SELECT * FROM product_variants WHERE id = ?').get(req.params.id);
  if (!variant) return notFound(res);
  db.prepare('DELETE FROM product_variants WHERE id = ?').run(variant.id);
  redirectProduct(res, variant.product_id, 'Varian dihapus.');
});

router.post('/produk/:id/media', productUpload.array('media', 4), csrfProtect, (req, res) => {
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  const files = req.files || [];
  if (!product) {
    removeFiles(files);
    return notFound(res);
  }
  if (!files.length) {
    return res.redirect(`/toko-admin/produk/${product.id}?err=` + encodeURIComponent('Pilih foto atau video lebih dahulu.'));
  }
  const urutan = Number(db.prepare('SELECT COALESCE(MAX(urutan), 0) + 1 AS n FROM product_media WHERE product_id = ?').get(product.id).n);
  files.forEach((file, index) => {
    const tipe = file.mimetype.startsWith('video/') ? 'video' : 'image';
    db.prepare('INSERT INTO product_media (product_id, url, tipe, urutan) VALUES (?, ?, ?, ?)')
      .run(product.id, mediaUrl(file), tipe, urutan + index);
    if (tipe === 'image' && !product.foto_url) {
      db.prepare('UPDATE products SET foto_url = ? WHERE id = ?').run(mediaUrl(file), product.id);
    }
  });
  redirectProduct(res, product.id, `${files.length} media ditambahkan.`);
});

router.post('/media/:id/hapus', csrfProtect, (req, res) => {
  const media = db.prepare('SELECT * FROM product_media WHERE id = ?').get(req.params.id);
  if (!media) return notFound(res);
  db.prepare('DELETE FROM product_media WHERE id = ?').run(media.id);
  redirectProduct(res, media.product_id, 'Media dihapus.');
});

function saveMediaOrder(list) {
  const stmt = db.prepare('UPDATE product_media SET urutan = ? WHERE id = ?');
  list.forEach((item, index) => stmt.run(index, item.id));
}

router.post('/media/:id/naik', csrfProtect, (req, res) => {
  const media = db.prepare('SELECT * FROM product_media WHERE id = ?').get(req.params.id);
  if (!media) return notFound(res);
  const list = db.prepare('SELECT * FROM product_media WHERE product_id = ? ORDER BY urutan, id').all(media.product_id);
  const index = list.findIndex((item) => item.id === media.id);
  if (index > 0) {
    [list[index - 1], list[index]] = [list[index], list[index - 1]];
    saveMediaOrder(list);
  }
  redirectProduct(res, media.product_id, 'Urutan foto disimpan.');
});

router.post('/media/:id/turun', csrfProtect, (req, res) => {
  const media = db.prepare('SELECT * FROM product_media WHERE id = ?').get(req.params.id);
  if (!media) return notFound(res);
  const list = db.prepare('SELECT * FROM product_media WHERE product_id = ? ORDER BY urutan, id').all(media.product_id);
  const index = list.findIndex((item) => item.id === media.id);
  if (index >= 0 && index < list.length - 1) {
    [list[index], list[index + 1]] = [list[index + 1], list[index]];
    saveMediaOrder(list);
  }
  redirectProduct(res, media.product_id, 'Urutan foto disimpan.');
});

router.post('/media/:id/utama', csrfProtect, (req, res) => {
  const media = db.prepare('SELECT * FROM product_media WHERE id = ?').get(req.params.id);
  if (!media) return notFound(res);
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(media.product_id);
  if (!product) return notFound(res);
  const list = db.prepare('SELECT * FROM product_media WHERE product_id = ? ORDER BY urutan, id').all(product.id);
  const ordered = [media, ...list.filter((item) => item.id !== media.id)];
  saveMediaOrder(ordered);
  if (media.tipe === 'image') {
    db.prepare('UPDATE products SET foto_url = ? WHERE id = ?').run(media.url, product.id);
  }
  redirectProduct(res, product.id, 'Foto utama diperbarui.');
});

router.get('/pesanan', (req, res) => {
  const status = shop.STATUS[req.query.status] ? req.query.status : '';
  const cari = String(req.query.q || '').trim();
  const params = [];
  let sql = 'SELECT * FROM orders WHERE 1 = 1';
  if (status) {
    sql += ' AND status = ?';
    params.push(status);
  }
  if (cari) {
    sql += ' AND (kode LIKE ? OR nama LIKE ? OR whatsapp LIKE ?)';
    params.push(`%${cari}%`, `%${cari}%`, `%${cari}%`);
  }
  sql += ' ORDER BY CASE status WHEN \'menunggu_verifikasi\' THEN 0 WHEN \'menunggu_ongkir\' THEN 1 WHEN \'menunggu_bayar\' THEN 2 ELSE 3 END, created_at DESC, id DESC';
  const orders = db.prepare(sql).all(...params);
  res.render('toko-admin/orders', {
    title: 'Pesanan',
    active: 'shop-orders',
    orders,
    counts: shop.countOrdersByStatus(),
    status,
    cari,
  });
});

router.get('/pesanan/:id', (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return notFound(res);
  res.render('toko-admin/order', {
    title: 'Pesanan ' + order.kode,
    active: 'shop-orders',
    order,
    items: db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(order.id),
    error: typeof req.query.err === 'string' ? req.query.err : null,
  });
});

router.post('/pesanan/:id/ongkir', csrfProtect, (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return notFound(res);
  const ongkir = money(req.body.ongkir);
  if (ongkir > 1000000) {
    return res.redirect(`/toko-admin/pesanan/${order.id}?err=` + encodeURIComponent('Ongkir terlalu besar.'));
  }
  const total = Number(order.subtotal) + ongkir;
  const status = order.status === 'menunggu_ongkir' ? 'menunggu_bayar' : order.status;
  db.prepare("UPDATE orders SET ongkir = ?, total = ?, status = ?, updated_at = datetime('now') WHERE id = ?")
    .run(ongkir, total, status, order.id);
  res.redirect(`/toko-admin/pesanan/${order.id}?ok=` + encodeURIComponent('Ongkir disimpan. Pembeli dapat membayar.'));
});

router.post('/pesanan/:id/catatan', csrfProtect, (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return notFound(res);
  db.prepare("UPDATE orders SET admin_note = ?, updated_at = datetime('now') WHERE id = ?")
    .run(String(req.body.admin_note || '').trim().slice(0, 1000), order.id);
  res.redirect(`/toko-admin/pesanan/${order.id}?ok=` + encodeURIComponent('Catatan disimpan.'));
});

router.post('/pesanan/:id/status', csrfProtect, (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return notFound(res);
  const action = String(req.body.action || '');
  const fail = (message) => res.redirect(`/toko-admin/pesanan/${order.id}?err=` + encodeURIComponent(message));

  if (action === 'verifikasi') {
    if (order.status !== 'menunggu_verifikasi') return fail('Status pesanan bukan menunggu verifikasi.');
    const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);
    for (const item of items) {
      const stok = item.variant_id
        ? db.prepare('SELECT stok FROM product_variants WHERE id = ?').get(item.variant_id)
        : db.prepare('SELECT stok FROM products WHERE id = ?').get(item.product_id);
      if (!stok || Number(stok.stok) < Number(item.jumlah)) {
        return fail(`Stok ${item.nama_produk} tidak cukup untuk pesanan ini.`);
      }
    }
    db.exec('BEGIN');
    try {
      for (const item of items) {
        if (item.variant_id) {
          db.prepare('UPDATE product_variants SET stok = MAX(0, stok - ?) WHERE id = ?').run(item.jumlah, item.variant_id);
        } else if (item.product_id) {
          db.prepare('UPDATE products SET stok = MAX(0, stok - ?) WHERE id = ?').run(item.jumlah, item.product_id);
        }
      }
      db.prepare("UPDATE orders SET status = 'diproses', updated_at = datetime('now') WHERE id = ?").run(order.id);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return res.redirect(`/toko-admin/pesanan/${order.id}?ok=` + encodeURIComponent('Pembayaran diverifikasi. Pesanan diproses.'));
  }

  if (action === 'kirim') {
    if (order.status !== 'diproses') return fail('Pesanan belum berstatus diproses.');
    db.prepare("UPDATE orders SET status = 'dikirim', updated_at = datetime('now') WHERE id = ?").run(order.id);
    return res.redirect(`/toko-admin/pesanan/${order.id}?ok=` + encodeURIComponent('Pesanan ditandai dikirim.'));
  }

  if (action === 'selesai') {
    if (order.status !== 'dikirim') return fail('Pesanan belum berstatus dikirim.');
    db.prepare("UPDATE orders SET status = 'selesai', updated_at = datetime('now') WHERE id = ?").run(order.id);
    return res.redirect(`/toko-admin/pesanan/${order.id}?ok=` + encodeURIComponent('Pesanan selesai.'));
  }

  if (action === 'batal') {
    if (!['menunggu_ongkir', 'menunggu_bayar', 'menunggu_verifikasi'].includes(order.status)) {
      return fail('Pesanan ini tidak dapat dibatalkan.');
    }
    db.prepare("UPDATE orders SET status = 'batal', updated_at = datetime('now') WHERE id = ?").run(order.id);
    return res.redirect(`/toko-admin/pesanan/${order.id}?ok=` + encodeURIComponent('Pesanan dibatalkan.'));
  }

  return fail('Aksi tidak dikenal.');
});

router.get('/pengaturan', (req, res) => {
  res.render('toko-admin/settings', {
    title: 'Pengaturan toko',
    active: 'shop-settings',
    settings: shop.settings(),
  });
});

router.post('/pengaturan', csrfProtect, (req, res) => {
  const keys = [
    'bank_name', 'bank_account', 'bank_holder', 'pay_note', 'shipping_note',
  ];
  const values = {};
  for (const key of keys) values[key] = String(req.body[key] || '').trim().slice(0, 600);
  shop.saveSettings(values);
  res.redirect('/toko-admin/pengaturan?ok=' + encodeURIComponent('Pengaturan toko disimpan.'));
});

router.get('/tampilan', (req, res) => {
  res.render('toko-admin/appearance', {
    title: 'Halaman depan',
    active: 'shop-appearance',
    settings: shop.settings(),
    products: db.prepare('SELECT * FROM products WHERE is_active = 1 ORDER BY urutan, id').all().map((item) => shop.productWithStock(item)),
  });
});

router.post('/tampilan', csrfProtect, (req, res) => {
  const fields = {
    hero_eyebrow: 80,
    hero_title: 160,
    hero_text: 1200,
    about_title: 160,
    about_text: 4000,
    quote: 300,
    quote_ref: 120,
    address: 200,
    email: 120,
    wa: 20,
    instagram: 60,
  };
  const minLength = { hero_eyebrow: 3, hero_title: 10, hero_text: 10, about_title: 3, about_text: 10, quote: 3 };
  const labels = {
    hero_eyebrow: 'Teks kecil di atas judul',
    hero_title: 'Judul utama',
    hero_text: 'Teks pembuka',
    about_title: 'Judul bagian tentang',
    about_text: 'Teks tentang sistem',
    quote: 'Kutipan',
  };
  const values = {};
  const errors = [];
  for (const [key, limit] of Object.entries(fields)) {
    values[key] = String(req.body[key] || '').trim().slice(0, limit);
    if (minLength[key] && values[key].length < minLength[key]) {
      errors.push(`${labels[key]} minimal ${minLength[key]} karakter.`);
    }
  }
  if (values.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) errors.push('Alamat email tidak valid.');

  if (errors.length) {
    return res.redirect('/toko-admin/tampilan?err=' + encodeURIComponent(errors[0]));
  }
  shop.saveSettings(values);
  res.redirect('/toko-admin/tampilan?ok=' + encodeURIComponent('Teks halaman depan disimpan.'));
});

module.exports = router;
