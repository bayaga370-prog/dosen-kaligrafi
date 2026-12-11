const path = require('node:path');
const express = require('express');
const { one, all, run } = require('../db');
const { UPLOAD_DIR } = require('../db');
const { accessFor } = require('../queries');
const { parseCookies } = require('../shop');

const router = express.Router();

// File unggahan tidak disajikan sebagai folder statis. Setiap permintaan
// diperiksa terhadap materi, komentar, karya, produk, atau pesanan yang memakainya.
router.get('/media/:name', async (req, res, next) => {
  const name = req.params.name;
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) {
    return res.status(404).end();
  }
  const url = '/media/' + name;
  const user = req.user;
  const loggedIn = Boolean(user && req.session);

  // Foto dan video produk boleh dilihat semua pengunjung toko.
  const pm1 = await one('SELECT 1 AS ok FROM products WHERE foto_url = ? OR video_url = ? LIMIT 1', [url, url]);
  const pm2 = await one('SELECT 1 AS ok FROM product_media WHERE url = ? LIMIT 1', [url]);
  const isProductMedia = Boolean(pm1 || pm2);
  if (isProductMedia) return sendFile(res, name);

  if (!loggedIn) return res.status(404).end();

  let allowed = false;

  const lesson = await one('SELECT class_id FROM lessons WHERE video_url = ? OR pdf_url = ?', [url, url]);
  if (lesson) {
    allowed = user.role === 'admin' || (await accessFor(user, lesson.class_id)).allowed;
  }

  if (!allowed) {
    const comment = await one(`
      SELECT l.class_id FROM comments c JOIN lessons l ON l.id = c.lesson_id
      WHERE c.gambar_url = ?
    `, [url]);
    if (comment) allowed = user.role === 'admin' || (await accessFor(user, comment.class_id)).allowed;
  }

  if (!allowed) {
    const owners = await all('SELECT user_id FROM submissions WHERE file_url = ? OR video_url = ?', [url, url]);
    if (owners.length) {
      allowed = user.role === 'admin' || owners.some((row) => row.user_id === user.id);
    }
  }

  if (!allowed) {
    const order = await one('SELECT id FROM orders WHERE bukti_url = ?', [url]);
    if (order) allowed = user.role === 'admin';
  }

  if (!allowed) {
    return res.status(403).render('message', {
      title: 'Akses ditolak',
      heading: 'Berkas tidak dapat dibuka',
      body: 'Berkas ini milik kelas lain, atau masa akses Anda sudah berakhir.',
      actionHref: user.role === 'admin' ? '/admin' : '/dashboard',
      actionLabel: 'Kembali',
    });
  }

  return sendFile(res, name);
});

function sendFile(res, name) {
  res.sendFile(path.join(UPLOAD_DIR, name), {
    headers: {
      'Cache-Control': 'private, max-age=600',
      'X-Content-Type-Options': 'nosniff',
    },
  }, (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
}

// Dipakai halaman pesanan: bukti transfer hanya untuk admin dan pemilik pesanan.
router.get('/pesanan/:kode/bukti', async (req, res, next) => {
  const order = await one('SELECT * FROM orders WHERE kode = ?', [String(req.params.kode || '').toUpperCase()]);
  if (!order || !order.bukti_url) return res.status(404).end();
  const token = parseCookies(req.headers.cookie || '').shop_order;
  const owns = token === order.kode || (req.user && req.user.role === 'admin');
  if (!owns) return res.status(403).end();
  res.sendFile(path.join(UPLOAD_DIR, path.basename(order.bukti_url)), {
    headers: { 'Cache-Control': 'private, max-age=600', 'X-Content-Type-Options': 'nosniff' },
  }, (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
});

module.exports = router;
