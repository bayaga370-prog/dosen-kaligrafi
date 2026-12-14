// Membuat atau menautkan akun siswa saat pembayaran kelas diverifikasi.
const { hashPassword } = require('./password');
const { todayWIB, addDays, randomPassword } = require('./helpers');

const ENROLL_DAYS = Number(process.env.CLASS_DAYS || 60);

function baseUsername(fullName) {
  const base = String(fullName || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return base.length >= 3 ? base : `siswa-${base || 'kelas'}`;
}

async function uniqueUsername(exec, base) {
  let name = base;
  let n = 1;
  while ((await exec('SELECT id FROM users WHERE username = ?', [name])).rows.length) {
    n += 1;
    name = base.slice(0, 26) + '-' + n;
  }
  return name;
}

// exec adalah fungsi transaksi: exec(sql, params) => { rows, lastInsertRowid }.
async function enrollStudentForOrder(exec, order, classId) {
  const fullName = String(order.nama || '').trim().slice(0, 80);

  // Tautkan ke akun siswa yang sudah ada dengan nama lengkap sama.
  let user = (await exec(
    "SELECT id, username FROM users WHERE role = 'student' AND LOWER(full_name) = LOWER(?) ORDER BY id LIMIT 1",
    [fullName]
  )).rows[0];

  let username;
  let password = null;
  let created = false;

  if (user) {
    username = user.username;
  } else {
    username = await uniqueUsername(exec, baseUsername(fullName));
    password = randomPassword(8);
    const inserted = await exec(
      "INSERT INTO users (username, password_hash, role, full_name, must_change_password) VALUES (?, ?, 'student', ?, 1)",
      [username, hashPassword(password), fullName]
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
    password,
    order.id,
  ]);

  return { userId: user.id, username, password, created, endDate };
}

module.exports = { enrollStudentForOrder, baseUsername };
