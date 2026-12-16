const { hashPassword } = require('./password');
const { todayWIB, addDays, randomPassword } = require('./helpers');
const { encrypt } = require('./secure');
const { one } = require('./db');

const ENROLL_DAYS = Number(process.env.CLASS_DAYS || 60);

function normalizeWa(value) {
  return String(value || '').replace(/\D/g, '').replace(/^0/, '62');
}

function baseUsername(customer, order) {
  if (customer && customer.username) {
    return String(customer.username).toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 24) || 'siswa';
  }
  const digits = normalizeWa(order.whatsapp);
  if (digits.length >= 6) return 's' + digits.slice(-8);
  return 'siswa';
}

async function uniqueUsername(exec, base) {
  let name = base;
  let n = 1;
  while ((await exec('SELECT id FROM users WHERE username = ?', [name])).rows.length) {
    n += 1;
    name = base.slice(0, 24) + '-' + n;
  }
  return name;
}

async function enrollStudentForOrder(exec, order, classId) {
  const customer = order.customer_id ? await one('SELECT * FROM customers WHERE id = ?', [order.customer_id]) : null;
  const fullName = String((customer && customer.full_name) || order.nama || '').trim().slice(0, 80) || 'Siswa';
  const whatsapp = normalizeWa((customer && customer.whatsapp) || order.whatsapp);

  // Tautkan lewat WhatsApp (atau akun pembeli), bukan nama lengkap.
  let user = null;
  if (whatsapp) {
    user = (await exec('SELECT id, username FROM users WHERE role = \'student\' AND whatsapp = ? ORDER BY id LIMIT 1', [whatsapp])).rows[0];
  }

  let username;
  let password = null;
  let created = false;

  if (user) {
    username = user.username;
  } else {
    username = await uniqueUsername(exec, baseUsername(customer, order));
    password = randomPassword(8);
    const inserted = await exec(
      "INSERT INTO users (username, password_hash, role, full_name, whatsapp, must_change_password) VALUES (?, ?, 'student', ?, ?, 1)",
      [username, hashPassword(password), fullName, whatsapp]
    );
    user = { id: Number(inserted.lastInsertRowid), username };
    created = true;
  }

  const today = todayWIB();
  const existing = (await exec('SELECT * FROM enrollments WHERE user_id = ? AND class_id = ?', [user.id, classId])).rows[0];
  let endDate;

  if (existing) {
    const base = existing.end_date >= today ? existing.end_date : today;
    endDate = addDays(base, ENROLL_DAYS);
    await exec("UPDATE enrollments SET end_date = ?, status = 'ACTIVE' WHERE id = ?", [endDate, existing.id]);
  } else {
    endDate = addDays(today, ENROLL_DAYS);
    await exec(
      "INSERT INTO enrollments (user_id, class_id, start_date, end_date, status) VALUES (?, ?, ?, ?, 'ACTIVE')",
      [user.id, classId, today, endDate]
    );
  }

  await exec('UPDATE orders SET student_id = ?, credential_username = ?, credential_password = ? WHERE id = ?', [
    user.id,
    username,
    encrypt(password),
    order.id,
  ]);

  return { userId: user.id, username, password, created, endDate };
}

module.exports = { enrollStudentForOrder, baseUsername, normalizeWa };
