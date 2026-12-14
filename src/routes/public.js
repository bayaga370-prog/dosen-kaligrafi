const express = require('express');
const { one, all, run, transaction } = require('../db');
const shop = require('../shop');
const { proofUpload, mediaUrl, removeFiles } = require('../uploads');
const { randomToken } = require('../helpers');

const router = express.Router();

router.use(async (req, res, next) => {
  let token = shop.parseCookies(req.headers.cookie || '')[shop.TOKEN_COOKIE];
  if (!token || !/^[A-Za-z0-9_-]{16,}$/.test(token)) {
    token = randomToken(18);
    res.cookie(shop.TOKEN_COOKIE, token, shop.cookieOptions());
  }
  res.locals.shopToken = token;
  try {
    res.locals.cartCount = await shop.cartCount(token);
  } catch (err) {
    // Lencana keranjang tidak boleh mematikan seluruh halaman publik.
    console.error('Keranjang tidak dapat dihitung:', err.message);
    res.locals.cartCount = 0;
  }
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

router.get('/', async (req, res, next) => {
  const settings = await shop.settings();
  const featuredRows = await all(`SELECT * FROM products WHERE is_active = 1 ORDER BY is_featured DESC, urutan ASC, id ASC LIMIT 3`);
  const featured = [];
  for (const product of featuredRows) featured.push(await shop.productWithStock(product));
  const classes = await all('SELECT * FROM classes ORDER BY urutan, id');
  const students = await one("SELECT COUNT(*) AS c FROM users WHERE role = 'student'");
  const lessons = await one('SELECT COUNT(*) AS c FROM lessons');
  const products = await one('SELECT COUNT(*) AS c FROM products WHERE is_active = 1');
  const stats = {
    classes: classes.length,
    students: Number(students.c),
    lessons: Number(lessons.c),
    products: Number(products.c),
  };
  res.render('landing', {
    title: '',
    settings,
    featured,
    classes,
    stats,
  });
});

router.get('/toko', async (req, res, next) => {
  const kategori = String(req.query.kategori || '').trim();
  const cari = String(req.query.q || '').trim();
  const params = [];
  let sql = 'SELECT * FROM products WHERE is_active = 1';
  if (kategori) {
    sql += ' AND kategori = ?';
    params.push(kategori);
  }
  if (cari) {
    sql += ' AND (nama ILIKE ? OR deskripsi ILIKE ?)';
    params.push(`%${cari}%`, `%${cari}%`);
  }
  sql += ' ORDER BY urutan ASC, id ASC';
  const productRows = await all(sql, params);
  const products = [];
  for (const product of productRows) products.push(await shop.productWithStock(product));
  const kategoriRows = await all('SELECT DISTINCT kategori FROM products WHERE is_active = 1 ORDER BY kategori');
  const kategoriList = kategoriRows.map((row) => row.kategori);
  const classes = await all('SELECT * FROM classes ORDER BY urutan, id');
  res.render('shop/catalog', {
    title: 'Toko',
    products,
    classes,
    kategoriList,
    kategori,
    cari,
  });
});

router.get('/toko/kelas/:id/beli', async (req, res) => {
  const cls = await one('SELECT * FROM classes WHERE id = ?', [req.params.id]);
  if (!cls) return notFound(res);
  const settings = await shop.settings();
  res.render('shop/class-checkout', {
    title: 'Checkout kelas ' + cls.nama_kelas,
    classInfo: cls,
    settings,
    error: typeof req.query.err === 'string' ? req.query.err : null,
    form: req.customer
      ? { nama: req.customer.full_name, whatsapp: req.customer.whatsapp, email: '' }
      : {},
  });
});

router.post('/toko/kelas/:id/beli', checkToken, async (req, res, next) => {
  const cls = await one('SELECT * FROM classes WHERE id = ?', [req.params.id]);
  if (!cls) return notFound(res);
  const settings = await shop.settings();
  const nama = String(req.body.nama || '').trim().slice(0, 80);
  const whatsapp = String(req.body.whatsapp || '').trim().slice(0, 20);
  const email = String(req.body.email || '').trim().slice(0, 120);
  const catatan = String(req.body.catatan || '').trim().slice(0, 500);
  const errors = [];

  if (nama.length < 2) errors.push('Nama lengkap wajib diisi.');
  if (whatsapp.replace(/\D/g, '').length < 8) errors.push('Nomor WhatsApp minimal 8 angka.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('Alamat email tidak valid.');
  if (Number(cls.harga) <= 0) errors.push('Harga kelas belum diatur. Hubungi pengajar.');

  if (errors.length) {
    return res.status(400).render('shop/class-checkout', {
      title: 'Checkout kelas ' + cls.nama_kelas,
      classInfo: cls,
      settings,
      error: errors[0],
      form: { nama, whatsapp, email, catatan },
    });
  }

  const kode = await shop.uniqueOrderCode();
  await transaction(async (exec) => {
    await exec(`
      INSERT INTO orders (kode, customer_id, nama, whatsapp, email, alamat, catatan, metode, subtotal, ongkir, total, status, tipe, class_id)
      VALUES (?, ?, ?, ?, ?, '', ?, 'ambil', ?, 0, ?, 'menunggu_bayar', 'kelas', ?)
    `, [kode, req.customer ? req.customer.id : null, nama, whatsapp, email, catatan, Number(cls.harga), Number(cls.harga), cls.id]);
  });

  res.cookie('shop_order', kode, shop.cookieOptions());
  res.redirect(`/pesanan/${kode}?wa=1&ok=` + encodeURIComponent('Pesanan kelas dibuat. Kirim konfirmasi lewat WhatsApp.'));
});

router.get('/toko/:slug', async (req, res, next) => {
  const row = await one('SELECT * FROM products WHERE slug = ? AND is_active = 1', [req.params.slug]);
  if (!row) return notFound(res);
  const product = await shop.productWithStock(row);
  const media = await shop.productPhotos(product.id);
  const relatedRows = await all('SELECT * FROM products WHERE is_active = 1 AND id != ? AND kategori = ? ORDER BY urutan, id LIMIT 3', [product.id, product.kategori]);
  const related = [];
  for (const item of relatedRows) related.push(await shop.productWithStock(item));
  res.render('shop/product', {
    title: product.nama,
    product,
    media,
    related,
  });
});

router.post('/keranjang/tambah', checkToken, async (req, res, next) => {
  const token = res.locals.shopToken;
  const productId = Number(req.body.product_id);
  const variantId = req.body.variant_id ? Number(req.body.variant_id) : null;
  const jumlah = Math.max(1, Math.min(shop.MAX_QTY, Number(req.body.jumlah) || 1));
  const back = backTo(req);

  const product = await one('SELECT * FROM products WHERE id = ? AND is_active = 1', [productId]);
  if (!product) return res.redirect(back + '?err=' + encodeURIComponent('Produk tidak tersedia.'));

  const variants = await all('SELECT * FROM product_variants WHERE product_id = ? ORDER BY urutan, id', [product.id]);
  if (variants.length && !variants.some((v) => v.id === variantId)) {
    return res.redirect(back + '?err=' + encodeURIComponent('Pilih varian produk lebih dahulu.') + '#beli');
  }

  try {
    const items = await shop.cartItems(token);
    const found = items.find((item) => item.p === product.id && item.v === variantId);
    if (found) found.q = Math.min(shop.MAX_QTY, found.q + jumlah);
    else items.push({ p: product.id, v: variantId, q: jumlah });

    await shop.saveCart(token, items);
  } catch (err) {
    return next(err);
  }
  res.redirect('/keranjang?ok=' + encodeURIComponent('Produk masuk keranjang.'));
});

router.post('/keranjang/ubah', checkToken, async (req, res, next) => {
  const token = res.locals.shopToken;
  const index = Number(req.body.index);
  const jumlah = Number(req.body.jumlah);
  try {
    const items = await shop.cartItems(token);
    if (Number.isInteger(index) && items[index]) {
      if (jumlah <= 0) items.splice(index, 1);
      else items[index].q = Math.min(shop.MAX_QTY, jumlah);
    }
    await shop.saveCart(token, items);
  } catch (err) {
    return next(err);
  }
  res.redirect('/keranjang');
});

router.post('/keranjang/hapus', checkToken, async (req, res, next) => {
  const token = res.locals.shopToken;
  const index = Number(req.body.index);
  try {
    const items = await shop.cartItems(token);
    if (Number.isInteger(index) && items[index]) items.splice(index, 1);
    await shop.saveCart(token, items);
  } catch (err) {
    return next(err);
  }
  res.redirect('/keranjang?ok=' + encodeURIComponent('Produk dihapus dari keranjang.'));
});

router.get('/keranjang', async (req, res, next) => {
  try {
    const cart = await shop.cartDetails(await shop.cartItems(res.locals.shopToken));
    res.render('shop/cart', {
      title: 'Keranjang',
      cart,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/checkout', async (req, res, next) => {
  let cart;
  try {
    cart = await shop.cartDetails(await shop.cartItems(res.locals.shopToken));
  } catch (err) {
    return next(err);
  }
  if (!cart.rows.length) {
    return res.redirect('/keranjang?err=' + encodeURIComponent('Keranjang masih kosong.'));
  }
  res.render('shop/checkout', {
    title: 'Checkout',
    cart,
    settings: await shop.settings(),
    error: typeof req.query.err === 'string' ? req.query.err : null,
    form: req.customer
      ? { nama: req.customer.full_name, whatsapp: req.customer.whatsapp, alamat: req.customer.address }
      : {},
  });
});

router.post('/checkout', checkToken, async (req, res, next) => {
  const token = res.locals.shopToken;
  let cart;
  try {
    cart = await shop.cartDetails(await shop.cartItems(token));
  } catch (err) {
    return next(err);
  }
  const settings = await shop.settings();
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

  const kode = await shop.uniqueOrderCode();
  await transaction(async (exec) => {
    const result = await exec(`
      INSERT INTO orders (kode, customer_id, nama, whatsapp, email, alamat, catatan, metode, subtotal, ongkir, total, status, tipe)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'menunggu_ongkir', 'produk')
    `, [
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
    ]);
    const orderId = Number(result.lastInsertRowid);
    for (const row of cart.rows) {
      await exec(`
        INSERT INTO order_items (order_id, product_id, variant_id, nama_produk, nama_varian, harga, jumlah, subtotal)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `, [orderId, row.product.id, row.variant ? row.variant.id : null, row.product.nama, row.variant ? row.variant.nama : null, row.harga, row.jumlah, row.subtotal]);
    }
  });

  await shop.saveCart(token, []).catch((err) => {
    console.error('Keranjang tidak dapat dikosongkan:', err.message);
  });
  res.cookie('shop_order', kode, shop.cookieOptions());
  res.redirect(`/pesanan/${kode}?ok=` + encodeURIComponent('Pesanan dibuat. Pengajar akan menghitung ongkir.'));
});

router.get('/pesanan/:kode', async (req, res, next) => {
  const kode = String(req.params.kode || '').toUpperCase();
  const order = await shop.orderByCode(kode);
  if (!order) return notFound(res);
  res.cookie('shop_order', order.kode, shop.cookieOptions());
  res.render('shop/order', {
    title: 'Pesanan ' + order.kode,
    order,
    items: await shop.orderItems(order.id),
    settings: await shop.settings(),
    autoWa: order.tipe === 'kelas' && req.query.wa === '1',
    error: typeof req.query.err === 'string' ? req.query.err : null,
  });
});

router.post('/pesanan/:kode/bukti', proofUpload.single('bukti'), checkToken, async (req, res, next) => {
  const order = await shop.orderByCode(req.params.kode);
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
  await run(`
    UPDATE orders SET bukti_url = ?, status = 'menunggu_verifikasi', updated_at = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') WHERE id = ?
  `, [mediaUrl(req.file), order.id]);
  res.redirect(`/pesanan/${order.kode}?ok=` + encodeURIComponent('Bukti transfer terkirim. Pengajar akan memeriksa.'));
});

router.post('/pesanan/:kode/batal', checkToken, async (req, res, next) => {
  const order = await shop.orderByCode(req.params.kode);
  if (!order) return notFound(res);
  if (!['menunggu_ongkir', 'menunggu_bayar'].includes(order.status)) {
    return res.redirect(`/pesanan/${order.kode}?err=` + encodeURIComponent('Pesanan ini tidak dapat dibatalkan lagi.'));
  }
  await run("UPDATE orders SET status = 'batal', updated_at = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') WHERE id = ?", [order.id]);
  res.redirect(`/pesanan/${order.kode}?ok=` + encodeURIComponent('Pesanan dibatalkan.'));
});

router.get('/lacak', async (req, res) => {
  res.render('shop/track', {
    title: 'Lacak pesanan',
    error: typeof req.query.err === 'string' ? req.query.err : null,
    kode: typeof req.query.kode === 'string' ? req.query.kode : '',
  });
});

router.post('/lacak', checkToken, async (req, res) => {
  const kode = String(req.body.kode || '').trim().toUpperCase();
  const whatsapp = String(req.body.whatsapp || '').replace(/\D/g, '');
  const order = await shop.orderByCode(kode);
  if (!order || whatsapp.length < 6 || String(order.whatsapp).replace(/\D/g, '').slice(-8) !== whatsapp.slice(-8)) {
    return res.redirect('/lacak?err=' + encodeURIComponent('Kode pesanan atau nomor WhatsApp tidak cocok.') + '&kode=' + encodeURIComponent(kode));
  }
  res.redirect('/pesanan/' + order.kode);
});

module.exports = router;
