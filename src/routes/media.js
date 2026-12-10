const path = require('node:path');
const express = require('express');
const { db, UPLOAD_DIR } = require('../db');
const { requireAuth } = require('../auth');
const { accessFor } = require('../queries');

const router = express.Router();

// File unggahan tidak disajikan sebagai folder statis. Setiap permintaan
// diperiksa terhadap materi, komentar, atau karya yang memakainya.
router.get('/media/:name', requireAuth, (req, res) => {
  const name = req.params.name;
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) {
    return res.status(404).end();
  }
  const url = '/media/' + name;
  const user = req.user;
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
    return res.status(403).render('message', {
      title: 'Akses ditolak',
      heading: 'Berkas tidak dapat dibuka',
      body: 'Berkas ini milik kelas lain, atau masa akses Anda sudah berakhir.',
      actionHref: '/dashboard',
      actionLabel: 'Kembali ke dashboard',
    });
  }

  res.sendFile(path.join(UPLOAD_DIR, name), {
    headers: {
      'Cache-Control': 'private, max-age=600',
      'X-Content-Type-Options': 'nosniff',
    },
  }, (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
});

module.exports = router;
