const crypto = require('node:crypto');
const { db } = require('./db');

const CART_COOKIE = 'shop_cart';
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

function settings() {
  const out = {};
  for (const row of db.prepare('SELECT key, value FROM site_settings').all()) out[row.key] = row.value;
  return out;
}

function setting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM site_settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function saveSettings(values) {
  const stmt = db.prepare(`
    INSERT INTO site_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  for (const [key, value] of Object.entries(values)) stmt.run(key, String(value == null ? '' : value));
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

function parseCart(raw) {
  let list;
  try {
    list = JSON.parse(raw || '[]');
  } catch {
    return [];
  }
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

function cartFrom(req) {
  return parseCart(parseCookies(req.headers.cookie || '')[CART_COOKIE]);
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

function setCart(res, items) {
  res.cookie(CART_COOKIE, JSON.stringify(items.slice(0, MAX_ITEMS)), cookieOptions());
}

function cartDetails(items) {
  const rows = [];
  let subtotal = 0;
  let count = 0;
  for (const item of items) {
    const product = db.prepare('SELECT * FROM products WHERE id = ? AND is_active = 1').get(item.p);
    if (!product) continue;
    let variant = null;
    if (item.v) {
      variant = db.prepare('SELECT * FROM product_variants WHERE id = ? AND product_id = ?').get(item.v, product.id);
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

function uniqueOrderCode() {
  for (let i = 0; i < 8; i += 1) {
    const kode = orderCode();
    if (!db.prepare('SELECT id FROM orders WHERE kode = ?').get(kode)) return kode;
  }
  return `QL-${Date.now().toString(36).toUpperCase()}`;
}

function orderByCode(kode) {
  return db.prepare('SELECT * FROM orders WHERE kode = ?').get(String(kode || '').toUpperCase());
}

function orderItems(orderId) {
  return db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(orderId);
}

function productWithStock(product) {
  if (!product) return null;
  const variants = db.prepare('SELECT * FROM product_variants WHERE product_id = ? ORDER BY urutan, id').all(product.id);
  const stok = variants.length
    ? variants.reduce((sum, v) => sum + Number(v.stok), 0)
    : Number(product.stok);
  return { ...product, variants, stok_total: stok };
}

function productPhotos(productId) {
  const media = db.prepare('SELECT * FROM product_media WHERE product_id = ? ORDER BY urutan, id').all(productId);
  return media;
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

function uniqueSlug(text, ignoreId = 0) {
  const base = slugify(text);
  let slug = base;
  let n = 2;
  while (db.prepare('SELECT id FROM products WHERE slug = ? AND id != ?').get(slug, ignoreId)) {
    slug = `${base}-${n}`;
    n += 1;
  }
  return slug;
}

function countOrdersByStatus() {
  const rows = db.prepare('SELECT status, COUNT(*) AS c FROM orders GROUP BY status').all();
  const out = {};
  for (const row of rows) out[row.status] = Number(row.c);
  return out;
}

module.exports = {
  CART_COOKIE,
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
  parseCart,
  cartFrom,
  setCart,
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
