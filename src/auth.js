const crypto = require('node:crypto');
const { one, all, run } = require('./db');
const { randomToken, hashToken, deviceLabel } = require('./helpers');
const { verifyPassword } = require('./password');

const SESSION_DAYS = Number(process.env.SESSION_DAYS || 7);
const MAX_DEVICES = Number(process.env.MAX_DEVICES || 2);

function sqlNow() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

async function cleanupSessions() {
  await run('DELETE FROM sessions WHERE expires_at < ?', [sqlNow()]);
}

async function activeSessionCount(userId) {
  const row = await one('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ? AND expires_at >= ?', [userId, sqlNow()]);
  return Number(row.c);
}

async function createSession(userId, userAgent = '') {
  await cleanupSessions();
  const token = randomToken(32);
  const id = hashToken(token);
  const csrf = randomToken(24);
  const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  await run('INSERT INTO sessions (id, user_id, csrf, device, user_agent, expires_at) VALUES (?, ?, ?, ?, ?, ?)', [id, userId, csrf, deviceLabel(userAgent), String(userAgent || '').slice(0, 300), expires]);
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

async function loadUser(req, res, next) {
  req.user = null;
  req.session = null;
  const token = parseCookies(req.headers.cookie || '').sid;
  if (token) {
    const row = await one(`
      SELECT s.id AS sid, s.csrf, s.expires_at, u.id, u.username, u.role, u.full_name, u.must_change_password
      FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ?
    `, [hashToken(token)]);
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
        await run("UPDATE sessions SET last_seen = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') WHERE id = ? AND last_seen < to_char(NOW() AT TIME ZONE 'UTC' - INTERVAL '5 minutes', 'YYYY-MM-DD HH24:MI:SS')", [row.sid]);
      } else {
        await run('DELETE FROM sessions WHERE id = ?', [row.sid]);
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

async function loginUser(userId, req, res) {
  await cleanupSessions();
  if (await activeSessionCount(userId) >= MAX_DEVICES) {
    return { error: `Akun ini sudah aktif di ${MAX_DEVICES} perangkat. Keluar dari perangkat lain atau minta pengajar mengakhiri sesi lama.` };
  }
  const session = await createSession(userId, req.get('user-agent') || '');
  setSessionCookie(res, session.token);
  return { ok: true };
}

async function verifyLogin(username, password) {
  const row = await one('SELECT * FROM users WHERE username = ?', [String(username || '').trim()]);
  if (!row) return null;
  if (!verifyPassword(password, row.password_hash)) return null;
  return row;
}

async function ownSessions(userId) {
  return all('SELECT id, device, created_at, last_seen, expires_at FROM sessions WHERE user_id = ? AND expires_at >= ? ORDER BY last_seen DESC', [userId, sqlNow()]);
}

async function revokeOtherSessions(userId, currentSid) {
  const r = await run('DELETE FROM sessions WHERE user_id = ? AND id != ?', [userId, currentSid || '']);
  return Number(r.rowCount);
}

async function revokeAllSessions(userId) {
  const r = await run('DELETE FROM sessions WHERE user_id = ?', [userId]);
  return Number(r.rowCount);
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
