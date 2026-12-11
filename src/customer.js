const { one, all, run } = require('./db');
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

async function cleanupSessions() {
  await run('DELETE FROM customer_sessions WHERE expires_at < ?', [sqlNow()]);
}

async function loadCustomer(req, res, next) {
  req.customer = null;
  const token = parseCookies(req.headers.cookie || '')[COOKIE];
  if (token) {
    const row = await one(`
      SELECT s.id AS sid, s.expires_at, c.id, c.username, c.full_name, c.whatsapp, c.address
      FROM customer_sessions s JOIN customers c ON c.id = s.customer_id
      WHERE s.id = ?
    `, [hashToken(token)]);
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
        await run("UPDATE customer_sessions SET last_seen = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') WHERE id = ? AND last_seen < to_char(NOW() AT TIME ZONE 'UTC' - INTERVAL '5 minutes', 'YYYY-MM-DD HH24:MI:SS')", [row.sid]);
      } else {
        await run('DELETE FROM customer_sessions WHERE id = ?', [row.sid]);
      }
    }
  }
  res.locals.customer = req.customer;
  next();
}

async function loginCustomer(customerId, ua, res) {
  await cleanupSessions();
  const token = randomToken(32);
  const expires = new Date(Date.now() + DAYS * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  await run('INSERT INTO customer_sessions (id, customer_id, user_agent, expires_at) VALUES (?, ?, ?, ?)', [hashToken(token), customerId, String(ua || '').slice(0, 300), expires]);
  res.cookie(COOKIE, token, cookieOptions());
}

async function logoutCustomer(req, res) {
  if (req.customerSessionId) {
    await run('DELETE FROM customer_sessions WHERE id = ?', [req.customerSessionId]);
  }
  res.clearCookie(COOKIE, { path: '/' });
}

function requireCustomer(req, res, next) {
  if (!req.customer) {
    return res.redirect('/masuk?next=' + encodeURIComponent(req.originalUrl));
  }
  next();
}

async function verifyCustomerLogin(username, password) {
  const row = await one('SELECT * FROM customers WHERE username = ?', [String(username || '').trim()]);
  if (!row) return null;
  if (!verifyPassword(password, row.password_hash)) return null;
  return row;
}

async function revokeOtherCustomerSessions(customerId, currentId) {
  const r = await run('DELETE FROM customer_sessions WHERE customer_id = ? AND id != ?', [customerId, currentId || '']);
  return Number(r.rowCount);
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
