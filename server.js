const app = require('./src/app');
const { scheduleExpiry } = require('./src/cron');

const PORT = Number(process.env.PORT || 3000);

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Qalam LMS berjalan di http://localhost:${PORT}`);
  scheduleExpiry();
});
