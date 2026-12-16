const express = require('express');
const { one, all, run, transaction } = require('../db');
const shop = require('../shop');
const { decrypt } = require('../secure');
const { invoicePdf } = require('../pdf');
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
  const minHarga = Math.max(0, Math.floor(Number(req.query.min) || 0));
  const maxHarga = Math.max(0, Math.floor(Number(req.query.max) || 0));
  const recommendedOnly = req.query.recommended === '1';
  const sort = String(req.query.sort || 'urutan').trim();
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
  if (minHarga > 0) {
    sql += ' AND harga >= ?';
    params.push(minHarga);
  }
  if (maxHarga > 0) {
    sql += ' AND harga <= ?';
    params.push(maxHarga);
  }
  if (recommendedOnly) {
    sql += ' AND is_recommended = 1';
  }
  if (sort === 'harga_asc') sql += ' ORDER BY harga ASC, id ASC';
  else if (sort === 'harga_desc') sql += ' ORDER BY harga DESC, id ASC';
  else if (sort === 'nama') sql += ' ORDER BY nama ASC, id ASC';
  else sql += ' ORDER BY is_featured DESC, urutan ASC, id ASC';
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
    minHarga,
    maxHarga,
    recommendedOnly,
    sort,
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
  const reviews = await all('SELECT r.*, c.full_name FROM product_reviews r JOIN customers c ON c.id = r.customer_id WHERE r.product_id = ? ORDER BY r.created_at DESC LIMIT 20', [product.id]);
  const ratingRow = await one('SELECT COALESCE(AVG(rating),0) AS avg, COUNT(*) AS c FROM product_reviews WHERE product_id = ?', [product.id]);
  const canReview = req.customer ? await one(`SELECT o.id FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.customer_id = ? AND o.status = 'selesai' AND oi.product_id = ? LIMIT 1`, [req.customer.id, product.id]) : null;
  const hasReview = req.customer ? await one('SELECT id FROM product_reviews WHERE product_id = ? AND customer_id = ?', [product.id, req.customer.id]) : null;
  res.render('shop/product', {
    title: product.nama,
    product,
    media,
    related,
    reviews,
    ratingAvg: Number(ratingRow.avg || 0),
    ratingCount: Number(ratingRow.c || 0),
    canReview: !!canReview && !hasReview,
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
  const addresses = req.customer ? await all('SELECT * FROM customer_addresses WHERE customer_id = ? ORDER BY is_default DESC, id DESC', [req.customer.id]) : [];
  res.render('shop/checkout', {
    title: 'Checkout',
    cart,
    settings: await shop.settings(),
    addresses,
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
  let nama = String(req.body.nama || '').trim().slice(0, 80);
  let whatsapp = String(req.body.whatsapp || '').trim().slice(0, 20);
  const email = String(req.body.email || '').trim().slice(0, 120);
  const metode = req.body.metode === 'ambil' ? 'ambil' : 'kirim';
  let alamat = String(req.body.alamat || '').trim().slice(0, 300);
  const catatan = String(req.body.catatan || '').trim().slice(0, 500);
  const couponCode = String(req.body.coupon_code || '').trim().toUpperCase();
  const addressId = Number(req.body.address_id || 0);
  if (req.customer && addressId) {
    const saved = await one('SELECT * FROM customer_addresses WHERE id = ? AND customer_id = ?', [addressId, req.customer.id]);
    if (saved) {
      if (!nama) nama = saved.nama;
      alamat = saved.alamat;
      if (!whatsapp) whatsapp = saved.whatsapp;
    }
  }
  const errors = [];

  if (nama.length < 2) errors.push('Nama penerima wajib diisi.');
  if (whatsapp.replace(/\D/g, '').length < 8) errors.push('Nomor WhatsApp minimal 8 angka.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('Alamat email tidak valid.');
  if (metode === 'kirim' && alamat.length < 10) errors.push('Alamat pengiriman minimal 10 karakter.');
  if (!cart.rows.length) errors.push('Keranjang kosong. Pilih produk lebih dahulu.');

  let discount = 0;
  let appliedCoupon = null;
  if (couponCode && !errors.length) {
    const coupon = await one('SELECT * FROM coupons WHERE kode = ?', [couponCode]);
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    if (!coupon || !coupon.is_active) errors.push('Kupon tidak valid atau nonaktif.');
    else if (coupon.starts_at && coupon.starts_at > now) errors.push('Kupon belum berlaku.');
    else if (coupon.ends_at && coupon.ends_at < now) errors.push('Kupon sudah kadaluarsa.');
    else if (coupon.min_order && cart.subtotal < coupon.min_order) errors.push('Minimal belanja untuk kupon ini belum terpenuhi.');
    else if (coupon.max_uses && coupon.used_count >= coupon.max_uses) errors.push('Kupon sudah mencapai batas pemakaian.');
    else {
      discount = coupon.tipe === 'percent'
        ? Math.floor(cart.subtotal * coupon.nilai / 100)
        : Math.min(coupon.nilai, cart.subtotal);
      appliedCoupon = coupon.kode;
    }
  }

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
      INSERT INTO orders (kode, customer_id, nama, whatsapp, email, alamat, catatan, metode, subtotal, ongkir, total, discount, coupon_code, status, tipe)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'menunggu_ongkir', 'produk')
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
      cart.subtotal - discount,
      discount,
      appliedCoupon,
    ]);
    const orderId = Number(result.lastInsertRowid);
    for (const row of cart.rows) {
      await exec(`
        INSERT INTO order_items (order_id, product_id, variant_id, nama_produk, nama_varian, harga, jumlah, subtotal)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `, [orderId, row.product.id, row.variant ? row.variant.id : null, row.product.nama, row.variant ? row.variant.nama : null, row.harga, row.jumlah, row.subtotal]);
    }
    if (appliedCoupon) {
      await exec('UPDATE coupons SET used_count = used_count + 1 WHERE kode = ?', [appliedCoupon]);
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
    credentialPassword: decrypt(order.credential_password),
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

router.post('/toko/:slug/ulasan', checkToken, async (req, res, next) => {
  if (!req.customer) return res.redirect('/masuk?next=' + encodeURIComponent(req.originalUrl));
  const row = await one('SELECT * FROM products WHERE slug = ? AND is_active = 1', [req.params.slug]);
  if (!row) return notFound(res);
  const rating = Math.max(1, Math.min(5, Number(req.body.rating) || 0));
  const komentar = String(req.body.komentar || '').trim().slice(0, 1000);
  const purchase = await one(`SELECT o.id FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.customer_id = ? AND o.status = 'selesai' AND oi.product_id = ? LIMIT 1`, [req.customer.id, row.id]);
  if (!purchase) {
    return res.redirect(`/toko/${row.slug}?err=` + encodeURIComponent('Ulasan hanya dapat diberikan setelah pesanan selesai.'));
  }
  await run(`INSERT INTO product_reviews (product_id, customer_id, order_id, rating, komentar)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (product_id, customer_id) DO UPDATE SET rating = EXCLUDED.rating, komentar = EXCLUDED.komentar, created_at = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')`, [row.id, req.customer.id, purchase.id, rating, komentar]);
  res.redirect(`/toko/${row.slug}?ok=` + encodeURIComponent('Ulasan disimpan.'));
});

router.get('/pesanan/:kode/invoice.pdf', async (req, res, next) => {
  const order = await shop.orderByCode(String(req.params.kode || '').toUpperCase());
  if (!order) return notFound(res);
  const items = await shop.orderItems(order.id);
  const settings = await shop.settings();
  const buf = invoicePdf(order, items, settings);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="invoice-' + order.kode + '.pdf"');
  res.send(buf);
});

module.exports = router;
