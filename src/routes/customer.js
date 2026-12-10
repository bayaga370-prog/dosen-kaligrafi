const express = require('express');
const { db } = require('../db');
const shop = require('../shop');
const {
  loginCustomer,
  logoutCustomer,
  requireCustomer,
  verifyCustomerLogin,
  revokeOtherCustomerSessions,
} = require('../customer');
const { hashPassword, verifyPassword } = require('../password');
const { randomToken } = require('../helpers');
const { attemptKey, tooManyAttempts, recordFailure, clearAttempts } = require('../auth');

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
    return res.status(403).render('shop/message', {
      title: 'Formulir kedaluwarsa',
      heading: 'Formulir tidak dapat diproses',
      body: 'Muat ulang halaman lalu kirim ulang data Anda.',
      actionHref: req.get('referer') || '/saya',
      actionLabel: 'Kembali',
    });
  }
  next();
}

function safeNext(value, fallback = '/saya') {
  return typeof value === 'string' && /^\/(?!\/)/.test(value) ? value : fallback;
}

function customerOrders(customerId, status = '') {
  const params = [customerId];
  let sql = 'SELECT * FROM orders WHERE customer_id = ?';
  if (shop.STATUS[status]) {
    sql += ' AND status = ?';
    params.push(status);
  }
  sql += ' ORDER BY created_at DESC, id DESC';
  return db.prepare(sql).all(...params);
}

function recommended(limit = 8) {
  const picked = db.prepare(`
    SELECT * FROM products WHERE is_active = 1 AND is_recommended = 1
    ORDER BY urutan, id LIMIT ?
  `).all(limit);
  if (picked.length) return picked.map((item) => shop.productWithStock(item));
  return db.prepare(`
    SELECT * FROM products WHERE is_active = 1 ORDER BY is_featured DESC, urutan, id LIMIT ?
  `).all(limit).map((item) => shop.productWithStock(item));
}

router.get('/masuk', (req, res) => {
  if (req.customer) return res.redirect('/saya');
  res.render('customer/login', {
    title: 'Masuk akun pembeli',
    error: null,
    username: '',
    next: typeof req.query.next === 'string' ? req.query.next : '',
  });
});

router.post('/masuk', (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const next = safeNext(req.body.next);
  const key = 'cust:' + attemptKey(req);

  const fail = (status, error) => res.status(status).render('customer/login', {
    title: 'Masuk akun pembeli',
    error,
    username,
    next,
  });

  if (tooManyAttempts(key)) return fail(429, 'Terlalu banyak percobaan. Tunggu 10 menit, lalu coba lagi.');
  if (!username || !password) return fail(400, 'Username dan password wajib diisi.');

  const customer = verifyCustomerLogin(username, password);
  if (!customer) {
    recordFailure(key);
    return fail(401, 'Username atau password tidak sesuai.');
  }

  clearAttempts(key);
  loginCustomer(customer.id, req.get('user-agent') || '', res);
  res.redirect(next);
});

router.get('/daftar', (req, res) => {
  if (req.customer) return res.redirect('/saya');
  res.render('customer/register', {
    title: 'Daftar akun pembeli',
    error: null,
    form: {},
  });
});

router.post('/daftar', checkToken, (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const confirm = String(req.body.confirm_password || '');
  const fullName = String(req.body.full_name || '').trim().slice(0, 80);
  const whatsapp = String(req.body.whatsapp || '').trim().slice(0, 20);
  const address = String(req.body.address || '').trim().slice(0, 300);
  const errors = [];

  if (!/^[a-z0-9_.-]{3,30}$/.test(username)) errors.push('Username 3–30 karakter: huruf, angka, titik, garis bawah, atau tanda hubung.');
  if (password.length < 8) errors.push('Password minimal 8 karakter.');
  if (password !== confirm) errors.push('Konfirmasi password tidak sama.');
  if (fullName.length < 2) errors.push('Nama lengkap wajib diisi.');
  if (whatsapp.replace(/\D/g, '').length < 8) errors.push('Nomor WhatsApp minimal 8 angka.');
  if (address.length < 10) errors.push('Alamat minimal 10 karakter.');
  if (db.prepare('SELECT id FROM customers WHERE username = ?').get(username)) errors.push('Username sudah dipakai. Pilih username lain.');

  if (errors.length) {
    return res.status(400).render('customer/register', {
      title: 'Daftar akun pembeli',
      error: errors[0],
      form: { username, full_name: fullName, whatsapp, address },
    });
  }

  const result = db.prepare(`
    INSERT INTO customers (username, password_hash, full_name, whatsapp, address)
    VALUES (?, ?, ?, ?, ?)
  `).run(username, hashPassword(password), fullName, whatsapp, address);
  loginCustomer(Number(result.lastInsertRowid), req.get('user-agent') || '', res);
  res.redirect('/saya?ok=' + encodeURIComponent('Akun dibuat. Selamat berbelanja.'));
});

router.post('/keluar', checkToken, (req, res) => {
  logoutCustomer(req, res);
  res.redirect('/?ok=' + encodeURIComponent('Anda sudah keluar dari akun pembeli.'));
});

router.get('/saya', requireCustomer, (req, res) => {
  const orders = customerOrders(req.customer.id);
  const active = orders.filter((order) => shop.ACTIVE.includes(order.status));
  const cart = shop.cartDetails(shop.cartFrom(req));
  res.render('customer/dashboard', {
    title: 'Dashboard pembeli',
    orders,
    active,
    history: orders.filter((order) => !shop.ACTIVE.includes(order.status)).slice(0, 5),
    cart,
    recommended: recommended(),
  });
});

router.get('/saya/pesanan', requireCustomer, (req, res) => {
  const status = shop.STATUS[req.query.status] ? req.query.status : '';
  res.render('customer/orders', {
    title: 'Riwayat pesanan',
    orders: customerOrders(req.customer.id, status),
    status,
    counts: db.prepare('SELECT status, COUNT(*) AS c FROM orders WHERE customer_id = ? GROUP BY status')
      .all(req.customer.id)
      .reduce((out, row) => ({ ...out, [row.status]: Number(row.c) }), {}),
  });
});

router.get('/saya/akun', requireCustomer, (req, res) => {
  res.render('customer/account', {
    title: 'Akun pembeli',
    error: typeof req.query.err === 'string' ? req.query.err : null,
  });
});

router.post('/saya/profil', checkToken, requireCustomer, (req, res) => {
  const fullName = String(req.body.full_name || '').trim().slice(0, 80);
  const whatsapp = String(req.body.whatsapp || '').trim().slice(0, 20);
  const address = String(req.body.address || '').trim().slice(0, 300);
  const errors = [];

  if (fullName.length < 2) errors.push('Nama lengkap minimal 2 karakter.');
  if (whatsapp && whatsapp.replace(/\D/g, '').length < 8) errors.push('Nomor WhatsApp minimal 8 angka.');
  if (address.length < 10) errors.push('Alamat minimal 10 karakter.');

  if (errors.length) {
    return res.status(400).render('customer/account', {
      title: 'Akun pembeli',
      error: errors[0],
    });
  }

  db.prepare('UPDATE customers SET full_name = ?, whatsapp = ?, address = ? WHERE id = ?')
    .run(fullName, whatsapp, address, req.customer.id);
  res.redirect('/saya/akun?ok=' + encodeURIComponent('Profil dan alamat disimpan.'));
});

router.post('/saya/password', checkToken, requireCustomer, (req, res) => {
  const oldPassword = String(req.body.old_password || '');
  const newPassword = String(req.body.new_password || '');
  const confirm = String(req.body.confirm_password || '');
  const row = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.customer.id);
  const errors = [];

  if (!verifyPassword(oldPassword, row.password_hash)) errors.push('Password saat ini tidak sesuai.');
  if (newPassword.length < 8) errors.push('Password baru minimal 8 karakter.');
  if (newPassword !== confirm) errors.push('Konfirmasi password tidak sama.');
  if (newPassword && newPassword === oldPassword) errors.push('Password baru harus berbeda dari password lama.');

  if (errors.length) {
    return res.status(400).render('customer/account', {
      title: 'Akun pembeli',
      error: errors[0],
    });
  }

  db.prepare('UPDATE customers SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), req.customer.id);
  revokeOtherCustomerSessions(req.customer.id, req.customerSessionId);
  res.redirect('/saya/akun?ok=' + encodeURIComponent('Password diperbarui.'));
});

module.exports = router;
