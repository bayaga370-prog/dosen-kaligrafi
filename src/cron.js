const { WIB_OFFSET } = require('./helpers');
const { runExpiry } = require('./db');

function msUntilNextWibMidnight() {
  const now = Date.now();
  const wib = new Date(now + WIB_OFFSET);
  const next = Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate() + 1) - WIB_OFFSET;
  return Math.max(1000, next - now);
}

// Pengecekan berjalan tiap 00:00 WIB. Status akses juga dihitung dari tanggal
// pada setiap permintaan, jadi tidak bergantung hanya pada cron ini.
async function scheduleExpiry() {
  await runExpiry();
  const delay = msUntilNextWibMidnight();
  const timer = setTimeout(async () => {
    const changed = await runExpiry();
    console.log(`[expiry] ${new Date().toISOString()} - ${changed} akses kedaluwarsa`);
    scheduleExpiry();
  }, delay);
  timer.unref();
  console.log(`[expiry] pengecekan berikutnya dalam ${Math.round(delay / 60000)} menit (00:00 WIB)`);
}

module.exports = { scheduleExpiry };
