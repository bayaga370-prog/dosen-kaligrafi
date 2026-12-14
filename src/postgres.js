// Modul khusus server: satu Pool bersama untuk seluruh proses.
const { Pool } = require('pg');

function getPool() {
  if (globalThis.__qalamPgPool) return globalThis.__qalamPgPool;

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL belum diatur. Isi variabel ini di berkas .env.');
  }

  const isLocal = /(^|@)(localhost|127\.0\.0\.1)(:|\/|$)/.test(connectionString);
  const pool = new Pool({
    connectionString,
    max: 10,
    ssl: isLocal ? false : { rejectUnauthorized: false },
  });
  pool.on('error', (err) => {
    console.error('Koneksi Postgres bermasalah:', err.message);
  });
  globalThis.__qalamPgPool = pool;
  return pool;
}

function convertPlaceholders(text) {
  let i = 0;
  return String(text).replace(/\?/g, () => '$' + (++i));
}

function ensureReturning(text) {
  const t = String(text).trim();
  if (/^INSERT\b/i.test(t) && !/\bRETURNING\b/i.test(t) && !/site_settings/i.test(t)) {
    return t.replace(/;?\s*$/, '') + ' RETURNING id';
  }
  return text;
}

async function query(text, params) {
  const sql = ensureReturning(convertPlaceholders(text));
  return getPool().query(sql, params || []);
}

async function one(text, params) {
  const res = await query(text, params);
  return res.rows[0];
}

async function all(text, params) {
  const res = await query(text, params);
  return res.rows;
}

async function run(text, params) {
  const res = await query(text, params);
  return { rows: res.rows, rowCount: res.rowCount, lastInsertRowid: res.rows[0] ? res.rows[0].id : undefined };
}

async function transaction(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const exec = async (text, params) => {
      const sql = ensureReturning(convertPlaceholders(text));
      const res = await client.query(sql, params || []);
      return { rows: res.rows, rowCount: res.rowCount, lastInsertRowid: res.rows[0] ? res.rows[0].id : undefined };
    };
    const result = await fn(exec);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { getPool, query, one, all, run, transaction, convertPlaceholders };
