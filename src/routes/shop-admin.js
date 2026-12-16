const express = require('express');
const { one, all, run, transaction } = require('../db');
const shop = require('../shop');
const { requireAdmin, csrfProtect } = require('../auth');
const { productUpload, mediaUrl, removeFiles } = require('../uploads');
const { enrollStudentForOrder } = require('../class-enroll');
const { fmtDate } = require('../helpers');
const { decrypt } = require('../secure');
const { notify } = require('../notify');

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

async function productsWithStock() {
  const rows = await all('SELECT * FROM products ORDER BY urutan, id');
  const out = [];
  for (const product of rows) out.push(await shop.productWithStock(product));
  return out;
}

function redirectProduct(res, id, message) {
  return res.redirect(`/toko-admin/produk/${id}?ok=` + encodeURIComponent(message));
}

router.get('/', async (req, res) => {
  const counts = await shop.countOrdersByStatus();
  const revRow = await one(`
    SELECT COALESCE(SUM(total), 0) AS s FROM orders WHERE status IN ('diproses','dikirim','selesai')
  `);
  const revenue = Number(revRow.s);
  const waiting = (counts.menunggu_ongkir || 0) + (counts.menunggu_verifikasi || 0);
  const products = await productsWithStock();
  const lowStock = products.filter((item) => item.is_active && item.stok_total <= 5).slice(0, 6);
  const recent = await all('SELECT * FROM orders ORDER BY created_at DESC, id DESC LIMIT 6');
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

router.get('/produk', async (req, res) => {
  res.render('toko-admin/products', {
    title: 'Produk',
    active: 'shop-products',
    products: await productsWithStock(),
    error: typeof req.query.err === 'string' ? req.query.err : null,
  });
});

router.post('/produk', productUpload.fields([
  { name: 'foto', maxCount: 1 },
  { name: 'video', maxCount: 1 },
]), csrfProtect, async (req, res) => {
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

  const slug = await shop.uniqueSlug(nama);
  const urutan = Number((await one('SELECT COALESCE(MAX(urutan), 0) + 1 AS n FROM products')).n);
  const result = await run(`
    INSERT INTO products (slug, nama, deskripsi, harga, stok, kategori, foto_url, video_url, is_featured, is_recommended, is_active, urutan)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [slug, nama, deskripsi, harga, stok, kategori,
    fotoFile ? mediaUrl(fotoFile) : null,
    videoFile ? mediaUrl(videoFile) : null,
    featured, req.body.is_recommended ? 1 : 0, active, urutan,]);
  redirectProduct(res, Number(result.lastInsertRowid), 'Produk dibuat. Tambahkan foto dan varian bila perlu.');
});

router.get('/produk/:id', async (req, res) => {
  const product = await one('SELECT * FROM products WHERE id = ?', [req.params.id]);
  if (!product) return notFound(res);
  res.render('toko-admin/product', {
    title: product.nama,
    active: 'shop-products',
    product: await shop.productWithStock(product),
    media: await shop.productPhotos(product.id),
    categories: (await all('SELECT DISTINCT kategori FROM products ORDER BY kategori')).map((row) => row.kategori),
  });
});

router.post('/produk/:id', productUpload.fields([
  { name: 'foto', maxCount: 1 },
  { name: 'video', maxCount: 1 },
]), csrfProtect, async (req, res) => {
  const product = await one('SELECT * FROM products WHERE id = ?', [req.params.id]);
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

  await run(`
    UPDATE products SET nama = ?, deskripsi = ?, harga = ?, stok = ?, kategori = ?,
      foto_url = ?, video_url = ?, is_featured = ?, is_recommended = ?, is_active = ?, slug = ?
    WHERE id = ?
  `, [nama,
    String(req.body.deskripsi || '').trim().slice(0, 5000),
    harga,
    stok,
    String(req.body.kategori || 'Lainnya').trim().slice(0, 40) || 'Lainnya',
    fotoFile ? mediaUrl(fotoFile) : product.foto_url,
    videoFile ? mediaUrl(videoFile) : (req.body.hapus_video ? null : product.video_url),
    req.body.is_featured ? 1 : 0,
    req.body.is_recommended ? 1 : 0,
    req.body.is_active ? 1 : 0,
    await shop.uniqueSlug(nama, product.id),
    product.id,]);
  redirectProduct(res, product.id, 'Produk disimpan.');
});

router.post('/produk/:id/hapus', csrfProtect, async (req, res) => {
  const product = await one('SELECT * FROM products WHERE id = ?', [req.params.id]);
  if (!product) return notFound(res);
  await run('DELETE FROM products WHERE id = ?', [product.id]);
  res.redirect('/toko-admin/produk?ok=' + encodeURIComponent('Produk dihapus.'));
});

router.post('/produk/:id/varian', csrfProtect, async (req, res) => {
  const product = await one('SELECT * FROM products WHERE id = ?', [req.params.id]);
  if (!product) return notFound(res);
  const nama = String(req.body.nama || '').trim().slice(0, 60);
  if (nama.length < 1) {
    return res.redirect(`/toko-admin/produk/${product.id}?err=` + encodeURIComponent('Nama varian wajib diisi.'));
  }
  const urutan = Number((await one('SELECT COALESCE(MAX(urutan), 0) + 1 AS n FROM product_variants WHERE product_id = ?', [product.id])).n);
  await run('INSERT INTO product_variants (product_id, nama, harga, stok, urutan) VALUES (?, ?, ?, ?, ?)', [product.id,
      nama,
      money(req.body.harga || product.harga),
      Math.max(0, Math.min(100000, Math.floor(Number(req.body.stok) || 0))),
      urutan,]);
  redirectProduct(res, product.id, 'Varian ditambahkan.');
});

router.post('/variant/:id/hapus', csrfProtect, async (req, res) => {
  const variant = await one('SELECT * FROM product_variants WHERE id = ?', [req.params.id]);
  if (!variant) return notFound(res);
  await run('DELETE FROM product_variants WHERE id = ?', [variant.id]);
  redirectProduct(res, variant.product_id, 'Varian dihapus.');
});

router.post('/produk/:id/media', productUpload.array('media', 4), csrfProtect, async (req, res) => {
  const product = await one('SELECT * FROM products WHERE id = ?', [req.params.id]);
  const files = req.files || [];
  if (!product) {
    removeFiles(files);
    return notFound(res);
  }
  if (!files.length) {
    return res.redirect(`/toko-admin/produk/${product.id}?err=` + encodeURIComponent('Pilih foto atau video lebih dahulu.'));
  }
  const urutan = Number((await one('SELECT COALESCE(MAX(urutan), 0) + 1 AS n FROM product_media WHERE product_id = ?', [product.id])).n);
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    const tipe = file.mimetype.startsWith('video/') ? 'video' : 'image';
    await run('INSERT INTO product_media (product_id, url, tipe, urutan) VALUES (?, ?, ?, ?)', [product.id, mediaUrl(file), tipe, urutan + index]);
    if (tipe === 'image' && !product.foto_url) {
      await run('UPDATE products SET foto_url = ? WHERE id = ?', [mediaUrl(file), product.id]);
    }
  }
  redirectProduct(res, product.id, `${files.length} media ditambahkan.`);
});

router.post('/media/:id/hapus', csrfProtect, async (req, res) => {
  const media = await one('SELECT * FROM product_media WHERE id = ?', [req.params.id]);
  if (!media) return notFound(res);
  await run('DELETE FROM product_media WHERE id = ?', [media.id]);
  redirectProduct(res, media.product_id, 'Media dihapus.');
});

async function saveMediaOrder(list) {
  for (let i = 0; i < list.length; i += 1) {
    await run('UPDATE product_media SET urutan = ? WHERE id = ?', [i, list[i].id]);
  }
}

router.post('/media/:id/naik', csrfProtect, async (req, res) => {
  const media = await one('SELECT * FROM product_media WHERE id = ?', [req.params.id]);
  if (!media) return notFound(res);
  const list = await all('SELECT * FROM product_media WHERE product_id = ? ORDER BY urutan, id', [media.product_id]);
  const index = list.findIndex((item) => item.id === media.id);
  if (index > 0) {
    [list[index - 1], list[index]] = [list[index], list[index - 1]];
    saveMediaOrder(list);
  }
  redirectProduct(res, media.product_id, 'Urutan foto disimpan.');
});

router.post('/media/:id/turun', csrfProtect, async (req, res) => {
  const media = await one('SELECT * FROM product_media WHERE id = ?', [req.params.id]);
  if (!media) return notFound(res);
  const list = await all('SELECT * FROM product_media WHERE product_id = ? ORDER BY urutan, id', [media.product_id]);
  const index = list.findIndex((item) => item.id === media.id);
  if (index >= 0 && index < list.length - 1) {
    [list[index], list[index + 1]] = [list[index + 1], list[index]];
    saveMediaOrder(list);
  }
  redirectProduct(res, media.product_id, 'Urutan foto disimpan.');
});

router.post('/media/:id/utama', csrfProtect, async (req, res) => {
  const media = await one('SELECT * FROM product_media WHERE id = ?', [req.params.id]);
  if (!media) return notFound(res);
  const product = await one('SELECT * FROM products WHERE id = ?', [media.product_id]);
  if (!product) return notFound(res);
  const list = await all('SELECT * FROM product_media WHERE product_id = ? ORDER BY urutan, id', [product.id]);
  const ordered = [media, ...list.filter((item) => item.id !== media.id)];
  saveMediaOrder(ordered);
  if (media.tipe === 'image') {
    await run('UPDATE products SET foto_url = ? WHERE id = ?', [media.url, product.id]);
  }
  redirectProduct(res, product.id, 'Foto utama diperbarui.');
});

router.get('/pesanan', async (req, res) => {
  const status = shop.STATUS[req.query.status] ? req.query.status : '';
  const cari = String(req.query.q || '').trim();
  const params = [];
  let sql = 'SELECT * FROM orders WHERE 1 = 1';
  if (status) {
    sql += ' AND status = ?';
    params.push(status);
  }
  if (cari) {
    sql += ' AND (kode ILIKE ? OR nama ILIKE ? OR whatsapp ILIKE ?)';
    params.push(`%${cari}%`, `%${cari}%`, `%${cari}%`);
  }
  sql += ' ORDER BY CASE status WHEN \'menunggu_verifikasi\' THEN 0 WHEN \'menunggu_ongkir\' THEN 1 WHEN \'menunggu_bayar\' THEN 2 ELSE 3 END, created_at DESC, id DESC';
  const orders = await all(sql, params);
  res.render('toko-admin/orders', {
    title: 'Pesanan',
    active: 'shop-orders',
    orders,
    counts: await shop.countOrdersByStatus(),
    status,
    cari,
  });
});

router.get('/pesanan/:id', async (req, res) => {
  const order = await one('SELECT * FROM orders WHERE id = ?', [req.params.id]);
  if (!order) return notFound(res);
  const classInfo = order.class_id ? await one('SELECT * FROM classes WHERE id = ?', [order.class_id]) : null;
  const studentEnrollment = order.student_id && order.class_id
    ? await one('SELECT * FROM enrollments WHERE user_id = ? AND class_id = ?', [order.student_id, order.class_id])
    : null;
  res.render('toko-admin/order', {
    title: 'Pesanan ' + order.kode,
    active: 'shop-orders',
    order,
    classInfo,
    studentEnrollment,
    credentialPassword: decrypt(order.credential_password),
    baseUrl: req.protocol + '://' + req.get('host'),
    items: await all('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', [order.id]),
    error: typeof req.query.err === 'string' ? req.query.err : null,
  });
});

router.post('/pesanan/:id/ongkir', csrfProtect, async (req, res) => {
  const order = await one('SELECT * FROM orders WHERE id = ?', [req.params.id]);
  if (!order) return notFound(res);
  const ongkir = money(req.body.ongkir);
  if (ongkir > 1000000) {
    return res.redirect(`/toko-admin/pesanan/${order.id}?err=` + encodeURIComponent('Ongkir terlalu besar.'));
  }
  const discount = Number(order.discount || 0);
  const total = Number(order.subtotal) - discount + ongkir;
  const status = order.status === 'menunggu_ongkir' ? 'menunggu_bayar' : order.status;
  await run("UPDATE orders SET ongkir = ?, total = ?, status = ?, updated_at = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') WHERE id = ?", [ongkir, total, status, order.id]);
  res.redirect(`/toko-admin/pesanan/${order.id}?ok=` + encodeURIComponent('Ongkir disimpan. Pembeli dapat membayar.'));
});

router.post('/pesanan/:id/catatan', csrfProtect, async (req, res) => {
  const order = await one('SELECT * FROM orders WHERE id = ?', [req.params.id]);
  if (!order) return notFound(res);
  await run("UPDATE orders SET admin_note = ?, updated_at = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') WHERE id = ?", [String(req.body.admin_note || '').trim().slice(0, 1000), order.id]);
  res.redirect(`/toko-admin/pesanan/${order.id}?ok=` + encodeURIComponent('Catatan disimpan.'));
});

router.post('/pesanan/:id/status', csrfProtect, async (req, res) => {
  const order = await one('SELECT * FROM orders WHERE id = ?', [req.params.id]);
  if (!order) return notFound(res);
  const action = String(req.body.action || '');
  const fail = (message) => res.redirect(`/toko-admin/pesanan/${order.id}?err=` + encodeURIComponent(message));

  if (action === 'verifikasi') {
    if (order.status !== 'menunggu_verifikasi') return fail('Status pesanan bukan menunggu verifikasi.');
    if (order.tipe === 'kelas' && !order.class_id) return fail('Data kelas pada pesanan ini tidak ditemukan.');
    const items = await all('SELECT * FROM order_items WHERE order_id = ?', [order.id]);
    for (const item of items) {
      const stok = item.variant_id
        ? await one('SELECT stok FROM product_variants WHERE id = ?', [item.variant_id])
        : await one('SELECT stok FROM products WHERE id = ?', [item.product_id]);
      if (!stok || Number(stok.stok) < Number(item.jumlah)) {
        return fail(`Stok ${item.nama_produk} tidak cukup untuk pesanan ini.`);
      }
    }
    let account = null;
    await transaction(async (exec) => {
      for (const item of items) {
        if (item.variant_id) {
          await exec('UPDATE product_variants SET stok = GREATEST(0, stok - ?) WHERE id = ?', [item.jumlah, item.variant_id]);
        } else if (item.product_id) {
          await exec('UPDATE products SET stok = GREATEST(0, stok - ?) WHERE id = ?', [item.jumlah, item.product_id]);
        }
      }
      if (order.tipe === 'kelas' && !order.student_id) {
        account = await enrollStudentForOrder(exec, order, order.class_id);
      }
      await exec("UPDATE orders SET status = 'diproses', updated_at = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') WHERE id = ?", [order.id]);
    });
    await notify(order.customer_id, order.id, 'Pembayaran diverifikasi', `Pesanan ${order.kode} sedang diproses.`);
    const done = account
      ? `Pembayaran diverifikasi. Akun siswa ${account.username} ${account.created ? 'dibuat' : 'ditautkan'}, akses sampai ${fmtDate(account.endDate)}.`
      : 'Pembayaran diverifikasi. Pesanan diproses.';
    return res.redirect(`/toko-admin/pesanan/${order.id}?ok=` + encodeURIComponent(done));
  }

  if (action === 'kirim') {
    if (order.status !== 'diproses') return fail('Pesanan belum berstatus diproses.');
    await run("UPDATE orders SET status = 'dikirim', updated_at = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') WHERE id = ?", [order.id]);
    await notify(order.customer_id, order.id, 'Pesanan dikirim', `Pesanan ${order.kode} sedang dikirim.`);
    return res.redirect(`/toko-admin/pesanan/${order.id}?ok=` + encodeURIComponent('Pesanan ditandai dikirim.'));
  }

  if (action === 'selesai') {
    if (order.status !== 'dikirim') return fail('Pesanan belum berstatus dikirim.');
    await run("UPDATE orders SET status = 'selesai', updated_at = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') WHERE id = ?", [order.id]);
    await notify(order.customer_id, order.id, 'Pesanan selesai', `Pesanan ${order.kode} telah selesai. Terima kasih.`);
    return res.redirect(`/toko-admin/pesanan/${order.id}?ok=` + encodeURIComponent('Pesanan selesai.'));
  }

  if (action === 'batal') {
    if (!['menunggu_ongkir', 'menunggu_bayar', 'menunggu_verifikasi'].includes(order.status)) {
      return fail('Pesanan ini tidak dapat dibatalkan.');
    }
    await run("UPDATE orders SET status = 'batal', updated_at = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') WHERE id = ?", [order.id]);
    return res.redirect(`/toko-admin/pesanan/${order.id}?ok=` + encodeURIComponent('Pesanan dibatalkan.'));
  }

  return fail('Aksi tidak dikenal.');
});

router.get('/pengaturan', async (req, res) => {
  res.render('toko-admin/settings', {
    title: 'Pengaturan toko',
    active: 'shop-settings',
    settings: await shop.settings(),
  });
});

router.post('/pengaturan', csrfProtect, async (req, res) => {
  const keys = [
    'bank_name', 'bank_account', 'bank_holder', 'pay_note', 'shipping_note',
  ];
  const values = {};
  for (const key of keys) values[key] = String(req.body[key] || '').trim().slice(0, 600);
  await shop.saveSettings(values);
  res.redirect('/toko-admin/pengaturan?ok=' + encodeURIComponent('Pengaturan toko disimpan.'));
});

router.get('/tampilan', async (req, res) => {
  res.render('toko-admin/appearance', {
    title: 'Halaman depan',
    active: 'shop-appearance',
    settings: await shop.settings(),
    products: await (async () => { const rows = await all('SELECT * FROM products WHERE is_active = 1 ORDER BY urutan, id'); const out=[]; for(const item of rows) out.push(await shop.productWithStock(item)); return out; })(),
  });
});

router.post('/tampilan', csrfProtect, async (req, res) => {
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
  await shop.saveSettings(values);
  res.redirect('/toko-admin/tampilan?ok=' + encodeURIComponent('Teks halaman depan disimpan.'));
});

router.get('/kupon', async (req, res) => {
  const coupons = await all('SELECT * FROM coupons ORDER BY created_at DESC, id DESC');
  res.render('toko-admin/coupons', {
    title: 'Kupon',
    active: 'shop-coupons',
    coupons,
    error: typeof req.query.err === 'string' ? req.query.err : null,
  });
});

router.post('/kupon', csrfProtect, async (req, res) => {
  const kode = String(req.body.kode || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 30);
  const tipe = req.body.tipe === 'fixed' ? 'fixed' : 'percent';
  const nilai = Math.max(0, Math.min(1000000, Math.floor(Number(req.body.nilai) || 0)));
  const minOrder = Math.max(0, Math.min(100000000, Math.floor(Number(req.body.min_order) || 0)));
  const maxUses = Math.max(0, Math.min(1000000, Math.floor(Number(req.body.max_uses) || 0)));
  const startsAt = String(req.body.starts_at || '').trim().slice(0, 19) || null;
  const endsAt = String(req.body.ends_at || '').trim().slice(0, 19) || null;
  if (kode.length < 3 || nilai <= 0) {
    return res.redirect('/toko-admin/kupon?err=' + encodeURIComponent('Kode minimal 3 karakter dan nilai lebih dari 0.'));
  }
  try {
    await run('INSERT INTO coupons (kode, tipe, nilai, min_order, max_uses, starts_at, ends_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [kode, tipe, nilai, minOrder, maxUses, startsAt, endsAt]);
  } catch (err) {
    return res.redirect('/toko-admin/kupon?err=' + encodeURIComponent('Kode kupon sudah dipakai.'));
  }
  res.redirect('/toko-admin/kupon?ok=' + encodeURIComponent('Kupon dibuat.'));
});

router.post('/kupon/:id/nonaktif', csrfProtect, async (req, res) => {
  await run('UPDATE coupons SET is_active = 0 WHERE id = ?', [req.params.id]);
  res.redirect('/toko-admin/kupon?ok=' + encodeURIComponent('Kupon dinonaktifkan.'));
});

router.get('/pesanan.csv', async (req, res) => {
  const orders = await all('SELECT * FROM orders ORDER BY created_at DESC, id DESC');
  const rows = ['kode,nama,whatsapp,status,tipe,total,diskon,kupon,created_at'];
  for (const order of orders) {
    rows.push([
      order.kode,
      '"' + String(order.nama || '').replace(/"/g, '""') + '"',
      order.whatsapp,
      order.status,
      order.tipe,
      order.total,
      order.discount || 0,
      order.coupon_code || '',
      order.created_at,
    ].join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="pesanan-qalam.csv"');
  res.send('\uFEFF' + rows.join('\n'));
});

router.post('/tampilan/gambar', productUpload.fields([
  { name: 'hero_image', maxCount: 1 },
  { name: 'banner_image', maxCount: 1 },
]), csrfProtect, async (req, res) => {
  const values = {};
  const heroFile = req.files && req.files.hero_image && req.files.hero_image[0];
  const bannerFile = req.files && req.files.banner_image && req.files.banner_image[0];
  if (heroFile) values.hero_image = mediaUrl(heroFile);
  if (bannerFile) values.banner_image = mediaUrl(bannerFile);
  if (Object.keys(values).length) await shop.saveSettings(values);
  res.redirect('/toko-admin/tampilan?ok=' + encodeURIComponent('Gambar beranda disimpan.'));
});

module.exports = router;
