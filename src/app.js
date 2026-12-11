const path = require('node:path');
const express = require('express');
const multer = require('multer');
const { loadUser } = require('./auth');
const { loadCustomer } = require('./customer');
const { icon } = require('./icons');
const helpers = require('./helpers');
const authRoutes = require('./routes/auth');
const studentRoutes = require('./routes/student');
const adminRoutes = require('./routes/admin');
const shopAdminRoutes = require('./routes/shop-admin');
const publicRoutes = require('./routes/public');
const customerRoutes = require('./routes/customer');
const mediaRoutes = require('./routes/media');
const shop = require('./shop');

const app = express();
const ROOT = path.join(__dirname, '..');

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(ROOT, 'views'));

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

app.use('/static', express.static(path.join(ROOT, 'public'), { etag: true }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use((req, res, next) => { Promise.resolve(loadUser(req, res, next)).catch(next); });
app.use((req, res, next) => { Promise.resolve(loadCustomer(req, res, next)).catch(next); });

app.use((req, res, next) => {
  res.locals.icon = icon;
  res.locals.fmtDate = helpers.fmtDate;
  res.locals.fmtDateTime = helpers.fmtDateTime;
  res.locals.fmtDay = helpers.fmtDay;
  res.locals.initials = helpers.initials;
  res.locals.truncate = helpers.truncate;
  res.locals.paragraphs = helpers.paragraphs;
  res.locals.mediaUrl = helpers.mediaUrl;
  res.locals.rupiah = shop.rupiah;
  res.locals.shopStatus = shop.statusInfo;
  res.locals.today = helpers.todayWIB();
  res.locals.currentPath = req.path;
  res.locals.flash = {
    ok: typeof req.query.ok === 'string' ? req.query.ok : '',
    err: typeof req.query.err === 'string' ? req.query.err : '',
  };
  res.locals.title = '';
  res.locals.active = '';
  res.locals.showDemo = process.env.HIDE_DEMO !== '1';
  next();
});

app.use('/', publicRoutes);
app.use('/', authRoutes);
app.use('/', customerRoutes);
// Media dipasang sebelum route siswa: foto produk terbuka untuk pengunjung,
// dan bukti transfer dibuka memakai kode pesanan, bukan sesi login.
app.use('/', mediaRoutes);
app.use('/', studentRoutes);
app.use('/admin', adminRoutes);
app.use('/toko-admin', shopAdminRoutes);

app.use((req, res) => {
  res.status(404).render('message', {
    title: 'Tidak ditemukan',
    heading: 'Halaman tidak ditemukan',
    body: 'Alamat yang Anda buka tidak tersedia. Periksa kembali tautannya.',
    actionHref: req.user ? (req.user.role === 'admin' ? '/admin' : '/dashboard') : '/',
    actionLabel: req.user ? 'Kembali ke halaman utama' : 'Masuk',
  });
});

app.use((err, req, res, _next) => {
  console.error(err);
  if (err instanceof multer.MulterError) {
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? 'Ukuran berkas terlalu besar. Foto maksimal 15 MB, video maksimal 200 MB.'
      : 'Unggahan ditolak. Periksa jumlah dan ukuran berkas.';
    return res.status(400).render('message', {
      title: 'Unggahan gagal',
      heading: 'Berkas tidak dapat diunggah',
      body: message,
      actionHref: req.get('referer') || '/dashboard',
      actionLabel: 'Kembali',
    });
  }
  if (err && err.message === 'Tipe file tidak didukung.') {
    return res.status(400).render('message', {
      title: 'Format tidak didukung',
      heading: 'Format berkas tidak didukung',
      body: 'Gunakan JPG, PNG, atau WEBP untuk foto; MP4, WEBM, atau MOV untuk video; dan PDF untuk modul bacaan.',
      actionHref: req.get('referer') || '/dashboard',
      actionLabel: 'Kembali',
    });
  }
  res.status(500).render('message', {
    title: 'Kesalahan server',
    heading: 'Terjadi kesalahan',
    body: 'Permintaan Anda belum dapat diproses. Coba lagi beberapa saat lagi.',
    actionHref: req.get('referer') || '/',
    actionLabel: 'Kembali',
  });
});

module.exports = app;
