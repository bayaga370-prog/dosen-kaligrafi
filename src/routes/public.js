const express = require('express');
const { db } = require('../db');
const shop = require('../shop');
const { proofUpload, mediaUrl, removeFiles } = require('../uploads');
const { randomToken } = require('../helpers');

const router = express.Router();

router.use((req, res, next) => {
  let token = shop.parseCookies(req.headers.cookie || '')[shop.TOKEN_COOKIE];
  if (!token || !/^[A-Za-z0-9_-]{16,}$/.test(token)) {
    token = randomToken(18);
    res.cookie(shop.TOKEN_COOKIE, token, shop.cookieOptions());
  }
  res.locals.shopToken = token;
  const items = shop.cartFrom(req);
  res.locals.cartCount = items.reduce((sum, item) => sum + item.q, 0);
  next();
});

function checkToken(req, res, next) {
  const token = shop.parseCookies(req.headers.cookie || '')[shop.TOKEN_COOKIE];
  if (!token || req.body._t !== token) {
    const leftovers = req.files || (req.file ? [req.file] : []);
    if (leftovers.length) removeFiles(leftovers);
    return res.status(403).render('shop/message', {
      title: 'Formulir kedaluwarsa',
      heading: 'Formulir tidak dapat diproses',
      body: 'Muat ulang halaman lalu kirim ulang data Anda.',
      actionHref: req.get('referer') || '/toko',
      actionLabel: 'Kembali',
    });
  }
  next();
}

function backTo(req) {
  const value = String(req.body.back || '');
  return value.startsWith('/') && !value.startsWith('//') ? value : '/toko';
}

function notFound(res) {
  return res.status(404).render('shop/message', {
    title: 'Tidak ditemukan',
    heading: 'Halaman tidak ditemukan',
    body: 'Alamat ini tidak tersedia. Periksa tautan atau kembali ke toko.',
    actionHref: '/toko',
    actionLabel: 'Buka toko',
  });
}

router.get('/', (req, res) => {
  const settings = shop.settings();
  const featured = db.prepare(`
    SELECT * FROM products WHERE is_active = 1
    ORDER BY is_featured DESC, urutan ASC, id ASC LIMIT 3
  `).all().map((product) => shop.productWithStock(product));
  const classes = db.prepare('SELECT * FROM classes ORDER BY urutan, id').all();
  const stats = {
    classes: classes.length,
    students: Number(db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'student'").get().c),
    lessons: Number(db.prepare('SELECT COUNT(*) AS c FROM lessons').get().c),
    products: Number(db.prepare('SELECT COUNT(*) AS c FROM products WHERE is_active = 1').get().c),
  };
  res.render('landing', {
    title: '',
    settings,
    featured,
    classes,
    stats,
  });
});

router.get('/toko', (req, res) => {
  const kategori = String(req.query.kategori || '').trim();
  const cari = String(req.query.q || '').trim();
  const params = [];
  let sql = 'SELECT * FROM products WHERE is_active = 1';
  if (kategori) {
    sql += ' AND kategori = ?';
    params.push(kategori);
  }
  if (cari) {
    sql += ' AND (nama LIKE ? OR deskripsi LIKE ?)';
    params.push(`%${cari}%`, `%${cari}%`);
  }
  sql += ' ORDER BY urutan ASC, id ASC';
  const products = db.prepare(sql).all(...params).map((product) => shop.productWithStock(product));
  const kategoriList = db.prepare('SELECT DISTINCT kategori FROM products WHERE is_active = 1 ORDER BY kategori').all().map((row) => row.kategori);
  res.render('shop/catalog', {
    title: 'Toko',
    products,
    kategoriList,
    kategori,
    cari,
  });
});

router.get('/toko/:slug', (req, res) => {
  const row = db.prepare('SELECT * FROM products WHERE slug = ? AND is_active = 1').get(req.params.slug);
  if (!row) return notFound(res);
  const product = shop.productWithStock(row);
  const media = shop.productPhotos(product.id);
  const related = db.prepare(`
    SELECT * FROM products WHERE is_active = 1 AND id != ? AND kategori = ?
    ORDER BY urutan, id LIMIT 3
  `).all(product.id, product.kategori).map((item) => shop.productWithStock(item));
  res.render('shop/product', {
    title: product.nama,
    product,
    media,
    related,
  });
});

router.post('/keranjang/tambah', checkToken, (req, res) => {
  const productId = Number(req.body.product_id);
  const variantId = req.body.variant_id ? Number(req.body.variant_id) : null;
  const jumlah = Math.max(1, Math.min(shop.MAX_QTY, Number(req.body.jumlah) || 1));
  const back = backTo(req);

  const product = db.prepare('SELECT * FROM products WHERE id = ? AND is_active = 1').get(productId);
  if (!product) return res.redirect(back + '?err=' + encodeURIComponent('Produk tidak tersedia.'));

  const variants = db.prepare('SELECT * FROM product_variants WHERE product_id = ? ORDER BY urutan, id').all(product.id);
  if (variants.length && !variants.some((v) => v.id === variantId)) {
    return res.redirect(back + '?err=' + encodeURIComponent('Pilih varian produk lebih dahulu.') + '#beli');
  }

  const items = shop.cartFrom(req);
  const found = items.find((item) => item.p === product.id && item.v === variantId);
  if (found) found.q = Math.min(shop.MAX_QTY, found.q + jumlah);
  else items.push({ p: product.id, v: variantId, q: jumlah });

  shop.setCart(res, items);
  res.redirect('/keranjang?ok=' + encodeURIComponent('Produk masuk keranjang.'));
});

router.post('/keranjang/ubah', checkToken, (req, res) => {
  const index = Number(req.body.index);
  const jumlah = Number(req.body.jumlah);
  const items = shop.cartFrom(req);
  if (Number.isInteger(index) && items[index]) {
    if (jumlah <= 0) items.splice(index, 1);
    else items[index].q = Math.min(shop.MAX_QTY, jumlah);
  }
  shop.setCart(res, items);
  res.redirect('/keranjang');
});

router.post('/keranjang/hapus', checkToken, (req, res) => {
  const index = Number(req.body.index);
  const items = shop.cartFrom(req);
  if (Number.isInteger(index) && items[index]) items.splice(index, 1);
  shop.setCart(res, items);
  res.redirect('/keranjang?ok=' + encodeURIComponent('Produk dihapus dari keranjang.'));
});

router.get('/keranjang', (req, res) => {
  const cart = shop.cartDetails(shop.cartFrom(req));
  res.render('shop/cart', {
    title: 'Keranjang',
    cart,
  });
});

router.get('/checkout', (req, res) => {
  const cart = shop.cartDetails(shop.cartFrom(req));
  if (!cart.rows.length) {
    return res.redirect('/keranjang?err=' + encodeURIComponent('Keranjang masih kosong.'));
  }
  res.render('shop/checkout', {
    title: 'Checkout',
    cart,
    settings: shop.settings(),
    error: typeof req.query.err === 'string' ? req.query.err : null,
    form: req.customer
      ? { nama: req.customer.full_name, whatsapp: req.customer.whatsapp, alamat: req.customer.address }
      : {},
  });
});

router.post('/checkout', checkToken, (req, res) => {
  const cart = shop.cartDetails(shop.cartFrom(req));
  const settings = shop.settings();
  const nama = String(req.body.nama || '').trim().slice(0, 80);
  const whatsapp = String(req.body.whatsapp || '').trim().slice(0, 20);
  const email = String(req.body.email || '').trim().slice(0, 120);
  const metode = req.body.metode === 'ambil' ? 'ambil' : 'kirim';
  const alamat = String(req.body.alamat || '').trim().slice(0, 300);
  const catatan = String(req.body.catatan || '').trim().slice(0, 500);
  const errors = [];

  if (nama.length < 2) errors.push('Nama penerima wajib diisi.');
  if (whatsapp.replace(/\D/g, '').length < 8) errors.push('Nomor WhatsApp minimal 8 angka.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('Alamat email tidak valid.');
  if (metode === 'kirim' && alamat.length < 10) errors.push('Alamat pengiriman minimal 10 karakter.');
  if (!cart.rows.length) errors.push('Keranjang kosong. Pilih produk lebih dahulu.');

  if (errors.length) {
    return res.status(400).render('shop/checkout', {
      title: 'Checkout',
      cart,
      settings,
      error: errors[0],
      form: { nama, whatsapp, email, metode, alamat, catatan },
    });
  }

  const kode = shop.uniqueOrderCode();
  db.exec('BEGIN');
  try {
    const result = db.prepare(`
      INSERT INTO orders (kode, customer_id, nama, whatsapp, email, alamat, catatan, metode, subtotal, ongkir, total, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'menunggu_ongkir')
    `).run(
      kode,
      req.customer ? req.customer.id : null,
      nama,
      whatsapp,
      email,
      metode === 'kirim' ? alamat : '',
      catatan,
      metode,
      cart.subtotal,
      cart.subtotal,
    );
    const orderId = Number(result.lastInsertRowid);
    const insItem = db.prepare(`
      INSERT INTO order_items (order_id, product_id, variant_id, nama_produk, nama_varian, harga, jumlah, subtotal)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of cart.rows) {
      insItem.run(orderId, row.product.id, row.variant ? row.variant.id : null, row.product.nama, row.variant ? row.variant.nama : null, row.harga, row.jumlah, row.subtotal);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  shop.setCart(res, []);
  res.cookie('shop_order', kode, shop.cookieOptions());
  res.redirect(`/pesanan/${kode}?ok=` + encodeURIComponent('Pesanan dibuat. Pengajar akan menghitung ongkir.'));
});

router.get('/pesanan/:kode', (req, res) => {
  const kode = String(req.params.kode || '').toUpperCase();
  const order = shop.orderByCode(kode);
  if (!order) return notFound(res);
  res.cookie('shop_order', order.kode, shop.cookieOptions());
  res.render('shop/order', {
    title: 'Pesanan ' + order.kode,
    order,
    items: shop.orderItems(order.id),
    settings: shop.settings(),
    error: typeof req.query.err === 'string' ? req.query.err : null,
  });
});

router.post('/pesanan/:kode/bukti', proofUpload.single('bukti'), checkToken, (req, res) => {
  const order = shop.orderByCode(req.params.kode);
  if (!order) {
    if (req.file) removeFiles(req.file);
    return notFound(res);
  }
  if (!req.file) {
    return res.redirect(`/pesanan/${order.kode}?err=` + encodeURIComponent('Pilih berkas bukti transfer.') + '#bayar');
  }
  if (order.status !== 'menunggu_bayar') {
    removeFiles(req.file);
    return res.redirect(`/pesanan/${order.kode}?err=` + encodeURIComponent('Bukti hanya dapat diunggah saat status menunggu pembayaran.') + '#bayar');
  }
  db.prepare(`
    UPDATE orders SET bukti_url = ?, status = 'menunggu_verifikasi', updated_at = datetime('now') WHERE id = ?
  `).run(mediaUrl(req.file), order.id);
  res.redirect(`/pesanan/${order.kode}?ok=` + encodeURIComponent('Bukti transfer terkirim. Pengajar akan memeriksa.'));
});

router.post('/pesanan/:kode/batal', checkToken, (req, res) => {
  const order = shop.orderByCode(req.params.kode);
  if (!order) return notFound(res);
  if (!['menunggu_ongkir', 'menunggu_bayar'].includes(order.status)) {
    return res.redirect(`/pesanan/${order.kode}?err=` + encodeURIComponent('Pesanan ini tidak dapat dibatalkan lagi.'));
  }
  db.prepare("UPDATE orders SET status = 'batal', updated_at = datetime('now') WHERE id = ?").run(order.id);
  res.redirect(`/pesanan/${order.kode}?ok=` + encodeURIComponent('Pesanan dibatalkan.'));
});

router.get('/lacak', (req, res) => {
  res.render('shop/track', {
    title: 'Lacak pesanan',
    error: typeof req.query.err === 'string' ? req.query.err : null,
    kode: typeof req.query.kode === 'string' ? req.query.kode : '',
  });
});

router.post('/lacak', checkToken, (req, res) => {
  const kode = String(req.body.kode || '').trim().toUpperCase();
  const whatsapp = String(req.body.whatsapp || '').replace(/\D/g, '');
  const order = shop.orderByCode(kode);
  if (!order || whatsapp.length < 6 || String(order.whatsapp).replace(/\D/g, '').slice(-8) !== whatsapp.slice(-8)) {
    return res.redirect('/lacak?err=' + encodeURIComponent('Kode pesanan atau nomor WhatsApp tidak cocok.') + '&kode=' + encodeURIComponent(kode));
  }
  res.redirect('/pesanan/' + order.kode);
});

module.exports = router;
