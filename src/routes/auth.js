const express = require('express');
const { run } = require('../db');
const {
  verifyLogin,
  loginUser,
  clearSessionCookie,
  csrfProtect,
  requireAuth,
  attemptKey,
  tooManyAttempts,
  recordFailure,
  clearAttempts,
  hashToken,
} = require('../auth');

const router = express.Router();

router.get('/login', (req, res) => {
  if (req.user) return res.redirect(req.user.role === 'admin' ? '/admin' : '/dashboard');
  res.render('login', {
    title: 'Masuk',
    error: null,
    username: '',
    next: typeof req.query.next === 'string' ? req.query.next : '',
  });
});

router.post('/login', async (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const next = typeof req.body.next === 'string' && /^\//.test(req.body.next) ? req.body.next : '';
  const key = attemptKey(req);

  const fail = (status, error) => res.status(status).render('login', {
    title: 'Masuk',
    error,
    username,
    next,
  });

  if (tooManyAttempts(key)) {
    return fail(429, 'Terlalu banyak percobaan. Tunggu 10 menit, lalu coba lagi.');
  }
  if (!username || !password) {
    return fail(400, 'Username dan password wajib diisi.');
  }

  const user = await verifyLogin(username, password);
  if (!user) {
    recordFailure(key);
    return fail(401, 'Username atau password tidak sesuai.');
  }

  const result = await loginUser(user.id, req, res);
  if (result.error) return fail(403, result.error);

  clearAttempts(key);
  res.redirect(next || (user.role === 'admin' ? '/admin' : '/dashboard'));
});

router.post('/logout', requireAuth, csrfProtect, async (req, res) => {
  await run('DELETE FROM sessions WHERE id = ?', [req.session.id]);
  clearSessionCookie(res);
  res.redirect('/login?ok=' + encodeURIComponent('Anda sudah keluar.'));
});

module.exports = router;
