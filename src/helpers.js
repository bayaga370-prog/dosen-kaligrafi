const crypto = require('node:crypto');

// Waktu Indonesia Barat = UTC+7, tanpa DST.
const WIB_OFFSET = 7 * 60 * 60 * 1000;

function wibNow() {
  return new Date(Date.now() + WIB_OFFSET);
}

function todayWIB() {
  return wibNow().toISOString().slice(0, 10);
}

function addDays(isoDate, days) {
  const d = new Date(isoDate + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + Number(days));
  return d.toISOString().slice(0, 10);
}

function diffDays(fromIso, toIso) {
  const a = Date.parse(fromIso + 'T00:00:00Z');
  const b = Date.parse(toIso + 'T00:00:00Z');
  return Math.round((b - a) / 86400000);
}

function enrollmentState(enr, today = todayWIB()) {
  if (!enr) return { active: false, status: 'NONE', daysLeft: 0, expiringSoon: false };
  const daysLeft = diffDays(today, enr.end_date);
  const active = daysLeft >= 0;
  return {
    active,
    status: active ? 'ACTIVE' : 'EXPIRED',
    daysLeft,
    expiringSoon: active && daysLeft <= 7,
  };
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(String(iso).slice(0, 10) + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(d);
}

function fmtDateTime(value) {
  if (!value) return '—';
  // SQLite datetime('now') menyimpan UTC tanpa zona.
  const iso = /Z$|[+-]\d\d:\d\d$/.test(value) ? value : value.replace(' ', 'T') + 'Z';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Jakarta',
  }).format(d) + ' WIB';
}

function fmtDay(value) {
  const iso = /Z$|[+-]\d\d:\d\d$/.test(value || '') ? value : String(value || '').replace(' ', 'T') + 'Z';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Jakarta' }).format(d);
}

function initials(name = '') {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0])
    .join('')
    .toUpperCase() || '?';
}

function randomPassword(len = 8) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < len; i += 1) out += alphabet[crypto.randomInt(alphabet.length)];
  return out;
}

function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function deviceLabel(ua = '') {
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /OPR\//.test(ua) ? 'Opera'
      : /Firefox\//.test(ua) ? 'Firefox'
        : /Chrome\//.test(ua) ? 'Chrome'
          : /Safari\//.test(ua) ? 'Safari' : 'Browser lain';
  const os = /iPhone/.test(ua) ? 'iPhone'
    : /iPad/.test(ua) ? 'iPad'
      : /Android/.test(ua) ? 'Android'
        : /Windows/.test(ua) ? 'Windows'
          : /Mac OS X/.test(ua) ? 'macOS'
            : /Linux/.test(ua) ? 'Linux' : 'Perangkat lain';
  return `${browser} · ${os}`;
}

function titleCase(value = '') {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function mediaUrl(value) {
  if (!value) return '';
  if (/^https?:\/\//i.test(value) || value.startsWith('/')) return value;
  return '/media/' + encodeURIComponent(value);
}

// Potong teks tanpa memotong kata.
function truncate(text = '', max = 160) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd() + '…';
}

function paragraphs(text = '') {
  return String(text)
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

module.exports = {
  WIB_OFFSET,
  wibNow,
  todayWIB,
  addDays,
  diffDays,
  enrollmentState,
  fmtDate,
  fmtDateTime,
  fmtDay,
  initials,
  randomPassword,
  randomToken,
  hashToken,
  deviceLabel,
  titleCase,
  mediaUrl,
  truncate,
  paragraphs,
};
