const crypto = require('node:crypto');
const { db } = require('./db');
const { randomToken, hashToken, deviceLabel } = require('./helpers');
const { verifyPassword } = require('./password');

const SESSION_DAYS = Number(process.env.SESSION_DAYS || 7);
const MAX_DEVICES = Number(process.env.MAX_DEVICES || 2);

function sqlNow() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

function cleanupSessions() {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(sqlNow());
}

function activeSessionCount(userId) {
  const row = db
    .prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ? AND expires_at >= ?')
    .get(userId, sqlNow());
  return Number(row.c);
}

function createSession(userId, userAgent = '') {
  cleanupSessions();
  const token = randomToken(32);
  const id = hashToken(token);
  const csrf = randomToken(24);
  const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  db.prepare(
    'INSERT INTO sessions (id, user_id, csrf, device, user_agent, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, userId, csrf, deviceLabel(userAgent), userAgent.slice(0, 300), expires);
  return { token, csrf };
}

function setSessionCookie(res, token) {
  res.cookie('sid', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.COOKIE_SECURE === '1',
    maxAge: SESSION_DAYS * 86400000,
    path: '/',
  });
}

function clearSessionCookie(res) {
  res.clearCookie('sid', { path: '/' });
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      out[key] = part.slice(eq + 1).trim();
    }
  }
  return out;
}

function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  } catch {
    return false;
  }
}

function loadUser(req, res, next) {
  req.user = null;
  req.session = null;
  const token = parseCookies(req.headers.cookie || '').sid;
  if (token) {
    const row = db.prepare(`
      SELECT s.id AS sid, s.csrf, s.expires_at, u.id, u.username, u.role, u.full_name, u.must_change_password
      FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ?
    `).get(hashToken(token));
    if (row) {
      if (row.expires_at >= sqlNow()) {
        req.user = {
          id: row.id,
          username: row.username,
          role: row.role,
          full_name: row.full_name,
          must_change_password: row.must_change_password,
        };
        req.session = { id: row.sid, csrf: row.csrf };
        db.prepare("UPDATE sessions SET last_seen = datetime('now') WHERE id = ? AND last_seen < datetime('now','-5 minutes')").run(row.sid);
      } else {
        db.prepare('DELETE FROM sessions WHERE id = ?').run(row.sid);
      }
    }
  }
  res.locals.user = req.user;
  res.locals.csrf = req.session ? req.session.csrf : '';
  res.locals.isAdmin = req.user ? req.user.role === 'admin' : false;
  res.locals.maxDevices = MAX_DEVICES;
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) {
    return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  }
  if (req.user.role !== 'admin') {
    return res.status(403).render('message', {
      title: 'Akses ditolak',
      heading: 'Halaman ini khusus pengajar',
      body: 'Akun Anda tidak memiliki izin untuk membuka panel pengajar.',
      actionHref: '/dashboard',
      actionLabel: 'Kembali ke dashboard',
    });
  }
  next();
}

function csrfProtect(req, res, next) {
  const token = (req.body && req.body._csrf) || req.get('x-csrf');
  if (!req.session || !sameToken(token, req.session.csrf)) {
    return res.status(403).render('message', {
      title: 'Formulir kedaluwarsa',
      heading: 'Formulir tidak dapat diproses',
      body: 'Sesi formulir sudah tidak valid. Muat ulang halaman lalu kirim ulang data Anda.',
      actionHref: req.get('referer') || '/',
      actionLabel: 'Kembali',
    });
  }
  next();
}

// Pembatas percobaan login sederhana (8 gagal per 10 menit per IP + username).
const attempts = new Map();
const WINDOW = 10 * 60 * 1000;

function attemptKey(req) {
  return `${req.ip || 'ip'}:${String((req.body && req.body.username) || '').trim().toLowerCase()}`;
}

function tooManyAttempts(key) {
  const rec = attempts.get(key);
  if (!rec) return false;
  if (rec.reset < Date.now()) {
    attempts.delete(key);
    return false;
  }
  return rec.count >= 8;
}

function recordFailure(key) {
  if (attempts.size > 500) {
    for (const [k, v] of attempts) if (v.reset < Date.now()) attempts.delete(k);
  }
  const rec = attempts.get(key);
  if (rec && rec.reset > Date.now()) rec.count += 1;
  else attempts.set(key, { count: 1, reset: Date.now() + WINDOW });
}

function clearAttempts(key) {
  attempts.delete(key);
}

function loginUser(userId, req, res) {
  cleanupSessions();
  if (activeSessionCount(userId) >= MAX_DEVICES) {
    return { error: `Akun ini sudah aktif di ${MAX_DEVICES} perangkat. Keluar dari perangkat lain atau minta pengajar mengakhiri sesi lama.` };
  }
  const session = createSession(userId, req.get('user-agent') || '');
  setSessionCookie(res, session.token);
  return { ok: true };
}

function verifyLogin(username, password) {
  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').trim());
  if (!row) return null;
  if (!verifyPassword(password, row.password_hash)) return null;
  return row;
}

function ownSessions(userId) {
  return db.prepare(`
    SELECT id, device, created_at, last_seen, expires_at FROM sessions
    WHERE user_id = ? AND expires_at >= ? ORDER BY last_seen DESC
  `).all(userId, sqlNow());
}

function revokeOtherSessions(userId, currentSid) {
  const r = db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(userId, currentSid || '');
  return Number(r.changes);
}

function revokeAllSessions(userId) {
  const r = db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  return Number(r.changes);
}

module.exports = {
  SESSION_DAYS,
  MAX_DEVICES,
  loadUser,
  requireAuth,
  requireAdmin,
  csrfProtect,
  loginUser,
  verifyLogin,
  attemptKey,
  tooManyAttempts,
  recordFailure,
  clearAttempts,
  clearSessionCookie,
  hashToken,
  ownSessions,
  revokeOtherSessions,
  revokeAllSessions,
  activeSessionCount,
};
