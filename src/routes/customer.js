const express = require('express');
const { one, all, run } = require('../db');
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
    // Lencana keranjang tidak boleh mematikan halaman akun pembeli.
    console.error('Keranjang tidak dapat dihitung:', err.message);
    res.locals.cartCount = 0;
  }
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

async function customerOrders(customerId, status = '') {
  const params = [customerId];
  let sql = 'SELECT * FROM orders WHERE customer_id = ?';
  if (shop.STATUS[status]) {
    sql += ' AND status = ?';
    params.push(status);
  }
  sql += ' ORDER BY created_at DESC, id DESC';
  return all(sql, params);
}

async function recommended(limit = 8) {
  const picked = await all('SELECT * FROM products WHERE is_active = 1 AND is_recommended = 1 ORDER BY urutan, id LIMIT ?', [limit]);
  if (picked.length) {
    const out = [];
    for (const item of picked) out.push(await shop.productWithStock(item));
    return out;
  }
  const rows = await all('SELECT * FROM products WHERE is_active = 1 ORDER BY is_featured DESC, urutan, id LIMIT ?', [limit]);
  const out = [];
  for (const item of rows) out.push(await shop.productWithStock(item));
  return out;
}

router.get('/masuk', async (req, res) => {
  if (req.customer) return res.redirect('/saya');
  res.render('customer/login', {
    title: 'Masuk akun pembeli',
    error: null,
    username: '',
    next: typeof req.query.next === 'string' ? req.query.next : '',
  });
});

router.post('/masuk', async (req, res) => {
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

  const customer = await verifyCustomerLogin(username, password);
  if (!customer) {
    recordFailure(key);
    return fail(401, 'Username atau password tidak sesuai.');
  }

  clearAttempts(key);
  await loginCustomer(customer.id, req.get('user-agent') || '', res);
  res.redirect(next);
});

router.get('/daftar', async (req, res) => {
  if (req.customer) return res.redirect('/saya');
  res.render('customer/register', {
    title: 'Daftar akun pembeli',
    error: null,
    form: {},
  });
});

router.post('/daftar', checkToken, async (req, res, next) => {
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
  const existingCust = await one('SELECT id FROM customers WHERE username = ?', [username]);
  if (existingCust) errors.push('Username sudah dipakai. Pilih username lain.');

  if (errors.length) {
    return res.status(400).render('customer/register', {
      title: 'Daftar akun pembeli',
      error: errors[0],
      form: { username, full_name: fullName, whatsapp, address },
    });
  }

  const result = await run(`
    INSERT INTO customers (username, password_hash, full_name, whatsapp, address)
    VALUES (?, ?, ?, ?, ?)
  `, [username, hashPassword(password), fullName, whatsapp, address]);
  await loginCustomer(Number(result.lastInsertRowid), req.get('user-agent') || '', res);
  res.redirect('/saya?ok=' + encodeURIComponent('Akun dibuat. Selamat berbelanja.'));
});

router.post('/keluar', checkToken, async (req, res) => {
  logoutCustomer(req, res);
  res.redirect('/?ok=' + encodeURIComponent('Anda sudah keluar dari akun pembeli.'));
});

router.get('/saya', requireCustomer, async (req, res, next) => {
  const orders = await customerOrders(req.customer.id);
  const active = orders.filter((order) => shop.ACTIVE.includes(order.status));
  let cart;
  try {
    cart = await shop.cartDetails(await shop.cartItems(res.locals.shopToken));
  } catch (err) {
    return next(err);
  }
  res.render('customer/dashboard', {
    title: 'Dashboard pembeli',
    orders,
    active,
    history: orders.filter((order) => !shop.ACTIVE.includes(order.status)).slice(0, 5),
    cart,
    recommended: await recommended(),
  });
});

router.get('/saya/pesanan', requireCustomer, async (req, res, next) => {
  const status = shop.STATUS[req.query.status] ? req.query.status : '';
  const orders = await customerOrders(req.customer.id, status);
  const countRows = await all('SELECT status, COUNT(*) AS c FROM orders WHERE customer_id = ? GROUP BY status', [req.customer.id]);
  const counts = countRows.reduce((out, row) => ({ ...out, [row.status]: Number(row.c) }), {});
  res.render('customer/orders', {
    title: 'Riwayat pesanan',
    orders,
    status,
    counts,
  });
});

router.get('/saya/akun', requireCustomer, async (req, res) => {
  res.render('customer/account', {
    title: 'Akun pembeli',
    error: typeof req.query.err === 'string' ? req.query.err : null,
  });
});

router.post('/saya/profil', checkToken, requireCustomer, async (req, res, next) => {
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

  await run('UPDATE customers SET full_name = ?, whatsapp = ?, address = ? WHERE id = ?', [fullName, whatsapp, address, req.customer.id]);
  res.redirect('/saya/akun?ok=' + encodeURIComponent('Profil dan alamat disimpan.'));
});

router.post('/saya/password', checkToken, requireCustomer, async (req, res, next) => {
  const oldPassword = String(req.body.old_password || '');
  const newPassword = String(req.body.new_password || '');
  const confirm = String(req.body.confirm_password || '');
  const row = await one('SELECT * FROM customers WHERE id = ?', [req.customer.id]);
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

  await run('UPDATE customers SET password_hash = ? WHERE id = ?', [hashPassword(newPassword), req.customer.id]);
  revokeOtherCustomerSessions(req.customer.id, req.customerSessionId);
  res.redirect('/saya/akun?ok=' + encodeURIComponent('Password diperbarui.'));
});

module.exports = router;
