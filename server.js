try {
  process.loadEnvFile();
} catch {
  // Tanpa berkas .env, konfigurasi dibaca dari variabel lingkungan proses.
}

const app = require('./src/app');
const { scheduleExpiry } = require('./src/cron');
const { initDb } = require('./src/db');

const PORT = Number(process.env.PORT || 3000);

(async () => {
  try {
    await initDb();
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`Qalam LMS berjalan di http://localhost:${PORT}`);
      scheduleExpiry();
    });
  } catch (err) {
    console.error('Gagal inisialisasi database:', err);
    process.exit(1);
  }
})();
