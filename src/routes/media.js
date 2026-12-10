const path = require('node:path');
const express = require('express');
const { db, UPLOAD_DIR } = require('../db');
const { accessFor } = require('../queries');
const { parseCookies } = require('../shop');

const router = express.Router();

// File unggahan tidak disajikan sebagai folder statis. Setiap permintaan
// diperiksa terhadap materi, komentar, karya, produk, atau pesanan yang memakainya.
router.get('/media/:name', (req, res) => {
  const name = req.params.name;
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) {
    return res.status(404).end();
  }
  const url = '/media/' + name;
  const user = req.user;
  const loggedIn = Boolean(user && req.session);

  // Foto dan video produk boleh dilihat semua pengunjung toko.
  const isProductMedia = Boolean(
    db.prepare('SELECT 1 AS ok FROM products WHERE foto_url = ? OR video_url = ? LIMIT 1').get(url, url)
    || db.prepare('SELECT 1 AS ok FROM product_media WHERE url = ? LIMIT 1').get(url),
  );
  if (isProductMedia) return sendFile(res, name);

  if (!loggedIn) return res.status(404).end();

  let allowed = false;

  const lesson = db
    .prepare('SELECT class_id FROM lessons WHERE video_url = ? OR pdf_url = ?')
    .get(url, url);
  if (lesson) {
    allowed = user.role === 'admin' || accessFor(user, lesson.class_id).allowed;
  }

  if (!allowed) {
    const comment = db.prepare(`
      SELECT l.class_id FROM comments c JOIN lessons l ON l.id = c.lesson_id
      WHERE c.gambar_url = ?
    `).get(url);
    if (comment) allowed = user.role === 'admin' || accessFor(user, comment.class_id).allowed;
  }

  if (!allowed) {
    const owners = db
      .prepare('SELECT user_id FROM submissions WHERE file_url = ? OR video_url = ?')
      .all(url, url);
    if (owners.length) {
      allowed = user.role === 'admin' || owners.some((row) => row.user_id === user.id);
    }
  }

  if (!allowed) {
    const order = db.prepare('SELECT id FROM orders WHERE bukti_url = ?').get(url);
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
router.get('/pesanan/:kode/bukti', (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE kode = ?').get(String(req.params.kode || '').toUpperCase());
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
