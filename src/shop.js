const crypto = require('node:crypto');
const { one, all, run } = require('./db');
const { getPool } = require('./postgres');

const TOKEN_COOKIE = 'shop_token';
const MAX_ITEMS = 20;
const MAX_QTY = 10;

const STATUS = {
  menunggu_ongkir: { label: 'Menunggu ongkir', tone: 'gold', note: 'Pengajar menghitung biaya kirim. Total muncul setelah ongkir diisi.' },
  menunggu_bayar: { label: 'Menunggu pembayaran', tone: 'gold', note: 'Transfer sesuai total, lalu unggah foto bukti transfer.' },
  menunggu_verifikasi: { label: 'Menunggu verifikasi', tone: 'ink', note: 'Bukti transfer sedang diperiksa pengajar.' },
  diproses: { label: 'Diproses', tone: 'green', note: 'Pembayaran diterima. Pesanan sedang disiapkan.' },
  dikirim: { label: 'Dikirim', tone: 'green', note: 'Pesanan sudah dikirim.' },
  selesai: { label: 'Selesai', tone: 'green', note: 'Pesanan selesai.' },
  batal: { label: 'Dibatalkan', tone: 'red', note: 'Pesanan dibatalkan.' },
};

const PAYABLE = ['menunggu_ongkir', 'menunggu_bayar', 'menunggu_verifikasi'];
const ACTIVE = ['menunggu_ongkir', 'menunggu_bayar', 'menunggu_verifikasi', 'diproses', 'dikirim'];

function rupiah(value) {
  return 'Rp ' + Number(value || 0).toLocaleString('id-ID');
}

function statusInfo(status) {
  return STATUS[status] || { label: status || '—', tone: 'muted', note: '' };
}

async function settings() {
  const out = {};
  const rows = await all('SELECT key, value FROM site_settings');
  for (const row of rows) out[row.key] = row.value;
  return out;
}

async function setting(key, fallback = '') {
  const row = await one('SELECT value FROM site_settings WHERE key = ?', [key]);
  return row ? row.value : fallback;
}

async function saveSettings(values) {
  for (const [key, value] of Object.entries(values)) {
    await run(`INSERT INTO site_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [key, String(value == null ? '' : value)]);
  }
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

function normalizeItems(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && Number.isInteger(item.p) && Number.isInteger(item.q) && item.q > 0)
    .slice(0, MAX_ITEMS)
    .map((item) => ({
      p: item.p,
      v: Number.isInteger(item.v) ? item.v : null,
      q: Math.min(item.q, MAX_QTY),
    }));
}

async function cartItems(token) {
  const rows = await all('SELECT product_id, variant_id, jumlah FROM shop_cart_items WHERE token = ? ORDER BY id', [token]);
  return normalizeItems(rows.map((row) => ({
    p: Number(row.product_id),
    v: row.variant_id == null ? null : Number(row.variant_id),
    q: Number(row.jumlah),
  })));
}

async function cartCount(token) {
  const rows = await all('SELECT COALESCE(SUM(jumlah), 0) AS total FROM shop_cart_items WHERE token = ?', [token]);
  return Number(rows[0].total);
}

async function saveCart(token, items) {
  const list = normalizeItems(items);
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM shop_cart_items WHERE token = $1', [token]);
    for (const item of list) {
      await client.query('INSERT INTO shop_cart_items (token, product_id, variant_id, jumlah) VALUES ($1, $2, $3, $4)', [token, item.p, item.v, item.q]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.COOKIE_SECURE === '1',
    maxAge: 7 * 86400000,
    path: '/',
  };
}

async function cartDetails(items) {
  const rows = [];
  let subtotal = 0;
  let count = 0;
  for (const item of items) {
    const product = await one('SELECT * FROM products WHERE id = ? AND is_active = 1', [item.p]);
    if (!product) continue;
    let variant = null;
    if (item.v) {
      variant = await one('SELECT * FROM product_variants WHERE id = ? AND product_id = ?', [item.v, product.id]);
      if (!variant) continue;
    }
    const harga = Number(variant ? variant.harga : product.harga);
    const stok = Number(variant ? variant.stok : product.stok);
    const jumlah = Math.min(item.q, Math.max(0, stok));
    if (jumlah <= 0) continue;
    rows.push({
      product,
      variant,
      harga,
      stok,
      jumlah,
      subtotal: harga * jumlah,
      foto: product.foto_url || '/static/img/atelier.jpg',
    });
    subtotal += harga * jumlah;
    count += jumlah;
  }
  return { rows, subtotal, count };
}

function tokens() {
  return 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
}

function orderCode() {
  let out = '';
  for (let i = 0; i < 6; i += 1) out += tokens()[crypto.randomInt(tokens().length)];
  return `QL-${out.slice(0, 3)}${out.slice(3)}`;
}

async function uniqueOrderCode() {
  for (let i = 0; i < 8; i += 1) {
    const kode = orderCode();
    const row = await one('SELECT id FROM orders WHERE kode = ?', [kode]);
    if (!row) return kode;
  }
  return `QL-${Date.now().toString(36).toUpperCase()}`;
}

async function orderByCode(kode) {
  return one(`
    SELECT o.*, c.nama_kelas AS class_nama, c.level AS class_level, c.deskripsi AS class_deskripsi
    FROM orders o LEFT JOIN classes c ON c.id = o.class_id
    WHERE o.kode = ?
  `, [String(kode || '').toUpperCase()]);
}

async function orderItems(orderId) {
  return all('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', [orderId]);
}

async function productWithStock(product) {
  if (!product) return null;
  const variants = await all('SELECT * FROM product_variants WHERE product_id = ? ORDER BY urutan, id', [product.id]);
  const stok = variants.length
    ? variants.reduce((sum, v) => sum + Number(v.stok), 0)
    : Number(product.stok);
  return { ...product, variants, stok_total: stok };
}

async function productPhotos(productId) {
  return all('SELECT * FROM product_media WHERE product_id = ? ORDER BY urutan, id', [productId]);
}

function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60) || 'produk';
}

async function uniqueSlug(text, ignoreId = 0) {
  const base = slugify(text);
  let slug = base;
  let n = 2;
  while (await one('SELECT id FROM products WHERE slug = ? AND id != ?', [slug, ignoreId])) {
    slug = `${base}-${n}`;
    n += 1;
  }
  return slug;
}

async function countOrdersByStatus() {
  const rows = await all('SELECT status, COUNT(*) AS c FROM orders GROUP BY status');
  const out = {};
  for (const row of rows) out[row.status] = Number(row.c);
  return out;
}

module.exports = {
  TOKEN_COOKIE,
  MAX_ITEMS,
  MAX_QTY,
  STATUS,
  PAYABLE,
  ACTIVE,
  rupiah,
  statusInfo,
  settings,
  setting,
  saveSettings,
  parseCookies,
  cartItems,
  cartCount,
  saveCart,
  cartDetails,
  uniqueOrderCode,
  orderByCode,
  orderItems,
  productWithStock,
  productPhotos,
  slugify,
  uniqueSlug,
  countOrdersByStatus,
  cookieOptions,
};
