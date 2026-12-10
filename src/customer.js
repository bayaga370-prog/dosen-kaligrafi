const { db } = require('./db');
const { randomToken, hashToken } = require('./helpers');
const { verifyPassword } = require('./password');

const COOKIE = 'cust_sid';
const DAYS = Number(process.env.CUSTOMER_SESSION_DAYS || 30);

function sqlNow() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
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

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.COOKIE_SECURE === '1',
    maxAge: DAYS * 86400000,
    path: '/',
  };
}

function cleanupSessions() {
  db.prepare('DELETE FROM customer_sessions WHERE expires_at < ?').run(sqlNow());
}

function loadCustomer(req, res, next) {
  req.customer = null;
  const token = parseCookies(req.headers.cookie || '')[COOKIE];
  if (token) {
    const row = db.prepare(`
      SELECT s.id AS sid, s.expires_at, c.id, c.username, c.full_name, c.whatsapp, c.address
      FROM customer_sessions s JOIN customers c ON c.id = s.customer_id
      WHERE s.id = ?
    `).get(hashToken(token));
    if (row) {
      if (row.expires_at >= sqlNow()) {
        req.customer = {
          id: row.id,
          username: row.username,
          full_name: row.full_name,
          whatsapp: row.whatsapp,
          address: row.address,
        };
        req.customerSessionId = row.sid;
        db.prepare("UPDATE customer_sessions SET last_seen = datetime('now') WHERE id = ? AND last_seen < datetime('now','-5 minutes')").run(row.sid);
      } else {
        db.prepare('DELETE FROM customer_sessions WHERE id = ?').run(row.sid);
      }
    }
  }
  res.locals.customer = req.customer;
  next();
}

function loginCustomer(customerId, ua, res) {
  cleanupSessions();
  const token = randomToken(32);
  const expires = new Date(Date.now() + DAYS * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  db.prepare('INSERT INTO customer_sessions (id, customer_id, user_agent, expires_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), customerId, String(ua || '').slice(0, 300), expires);
  res.cookie(COOKIE, token, cookieOptions());
}

function logoutCustomer(req, res) {
  if (req.customerSessionId) {
    db.prepare('DELETE FROM customer_sessions WHERE id = ?').run(req.customerSessionId);
  }
  res.clearCookie(COOKIE, { path: '/' });
}

function requireCustomer(req, res, next) {
  if (!req.customer) {
    return res.redirect('/masuk?next=' + encodeURIComponent(req.originalUrl));
  }
  next();
}

function verifyCustomerLogin(username, password) {
  const row = db.prepare('SELECT * FROM customers WHERE username = ?').get(String(username || '').trim());
  if (!row) return null;
  if (!verifyPassword(password, row.password_hash)) return null;
  return row;
}

function revokeOtherCustomerSessions(customerId, currentId) {
  const r = db.prepare('DELETE FROM customer_sessions WHERE customer_id = ? AND id != ?').run(customerId, currentId || '');
  return Number(r.changes);
}

module.exports = {
  COOKIE,
  loadCustomer,
  loginCustomer,
  logoutCustomer,
  requireCustomer,
  verifyCustomerLogin,
  revokeOtherCustomerSessions,
};
