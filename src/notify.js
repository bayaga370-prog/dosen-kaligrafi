const { run } = require('./db');

async function notify(customerId, orderId, title, message) {
  if (!customerId) return;
  try {
    await run(
      'INSERT INTO notifications (customer_id, order_id, title, message) VALUES (?, ?, ?, ?)',
      [customerId, orderId || null, String(title).slice(0, 120), String(message).slice(0, 500)]
    );
  } catch (err) {
    console.error('Notifikasi gagal:', err.message);
  }
}

module.exports = { notify };
