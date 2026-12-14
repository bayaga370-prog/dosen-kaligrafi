const express = require('express');
const { one, all, run } = require('../db');
const q = require('../queries');
const { requireAdmin, csrfProtect, revokeAllSessions } = require('../auth');
const { todayWIB, addDays, enrollmentState, randomPassword, fmtDate } = require('../helpers');
const { hashPassword } = require('../password');
const { lessonUpload, mediaUrl, removeFiles } = require('../uploads');

const router = express.Router();
router.use(requireAdmin);

function notFound(res) {
  return res.status(404).render('message', {
    title: 'Tidak ditemukan',
    heading: 'Data tidak ditemukan',
    body: 'Data yang Anda cari sudah tidak tersedia.',
    actionHref: '/admin',
    actionLabel: 'Kembali ke ringkasan',
  });
}

async function studentsPageData() {
  const students = await all(`
    SELECT id, username, full_name, created_at, must_change_password
    FROM users WHERE role = 'student' ORDER BY LOWER(full_name)
  `);
  const enrollments = await all(`
    SELECT e.*, c.nama_kelas, c.level FROM enrollments e JOIN classes c ON c.id = e.class_id
    ORDER BY c.urutan, c.id
  `);
  const sessionCounts = await all(`
    SELECT user_id, COUNT(*) AS c FROM sessions
    WHERE expires_at >= to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') GROUP BY user_id
  `);
  students.forEach((student) => {
    student.enrollments = enrollments
      .filter((enr) => enr.user_id === student.id)
      .map((enr) => ({ ...enr, state: enrollmentState(enr) }));
    student.sessionCount = Number((sessionCounts.find((row) => row.user_id === student.id) || {}).c || 0);
  });
  return {
    students,
    classes: await all('SELECT * FROM classes ORDER BY urutan, id'),
  };
}

router.get('/', async (req, res) => {
  const today = todayWIB();
  const stats = {
    students: Number((await one("SELECT COUNT(*) AS c FROM users WHERE role = 'student'")).c),
    active: Number((await one('SELECT COUNT(*) AS c FROM enrollments WHERE end_date >= ?', [today])).c),
    expiring: Number((await one('SELECT COUNT(*) AS c FROM enrollments WHERE end_date >= ? AND end_date <= ?', [today, addDays(today, 7)])).c),
    classes: Number((await one('SELECT COUNT(*) AS c FROM classes')).c),
    lessons: Number((await one('SELECT COUNT(*) AS c FROM lessons')).c),
  };
  const pending = await q.pendingForAdmin();
  const recentStudents = await all(`
    SELECT u.full_name, u.username, e.end_date, e.status, c.nama_kelas, c.id AS class_id
    FROM users u
    LEFT JOIN enrollments e ON e.user_id = u.id
    LEFT JOIN classes c ON c.id = e.class_id
    WHERE u.role = 'student'
    ORDER BY u.created_at DESC, u.id DESC LIMIT 5
  `);
  const expiring = await all(`
    SELECT u.full_name, u.username, e.end_date, c.nama_kelas, c.id AS class_id
    FROM enrollments e JOIN users u ON u.id = e.user_id JOIN classes c ON c.id = e.class_id
    WHERE e.end_date >= ? AND e.end_date <= ?
    ORDER BY e.end_date ASC
  `, [today, addDays(today, 7)]);
  res.render('admin/dashboard', {
    title: 'Ringkasan pengajar',
    active: 'admin-home',
    stats,
    pending,
    recentStudents,
    expiring,
  });
});

router.get('/siswa', async (req, res) => {
  res.render('admin/students', {
    title: 'Siswa',
    active: 'admin-students',
    ...(await studentsPageData()),
    errors: [],
    form: {},
  });
});

router.post('/siswa', csrfProtect, async (req, res) => {
  const fullName = String(req.body.full_name || '').trim().slice(0, 80);
  const username = String(req.body.username || '').trim().toLowerCase();
  const passwordInput = String(req.body.password || '');
  const classId = Number(req.body.class_id);
  const duration = Number(req.body.duration || 60);
  const cls = await q.getClass(classId);
  const errors = [];

  if (fullName.length < 2) errors.push('Nama lengkap wajib diisi.');
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) errors.push('Username 3–30 karakter: huruf kecil, angka, titik, garis bawah, atau strip.');
  if (passwordInput && passwordInput.length < 8) errors.push('Password minimal 8 karakter.');
  if (!cls) errors.push('Pilih kelas untuk siswa.');
  if (!Number.isInteger(duration) || duration < 1 || duration > 365) errors.push('Durasi 1–365 hari.');
  if (await one('SELECT id FROM users WHERE username = ?', [username])) errors.push('Username sudah dipakai.');

  if (errors.length) {
    return res.status(400).render('admin/students', {
      title: 'Siswa',
      active: 'admin-students',
      ...(await studentsPageData()),
      errors,
      form: { full_name: fullName, username, duration },
    });
  }

  const password = passwordInput || randomPassword(8);
  const start = todayWIB();
  const end = addDays(start, duration);
  const studentId = Number(await run(`
    INSERT INTO users (username, password_hash, role, full_name, must_change_password)
    VALUES (?, ?, 'student', ?, 1)
  `, [username, hashPassword(password), fullName]).lastInsertRowid);
  await run(`
    INSERT INTO enrollments (user_id, class_id, start_date, end_date, status)
    VALUES (?, ?, ?, ?, 'ACTIVE')
  `, [studentId, cls.id, start, end]);

  res.render('admin/credentials', {
    title: 'Akun dibuat',
    active: 'admin-students',
    kind: 'created',
    student: { full_name: fullName, username },
    password,
    className: cls.nama_kelas,
    endDate: end,
  });
});

router.post('/siswa/:id/enroll', csrfProtect, async (req, res) => {
  const student = await one("SELECT * FROM users WHERE id = ? AND role = 'student'", [req.params.id]);
  const cls = await q.getClass(req.body.class_id);
  const duration = Number(req.body.duration || 60);
  if (!student || !cls) return notFound(res);
  if (!Number.isInteger(duration) || duration < 1 || duration > 365) {
    return res.redirect('/admin/siswa?err=' + encodeURIComponent('Durasi 1–365 hari.'));
  }
  const existing = await one('SELECT id FROM enrollments WHERE user_id = ? AND class_id = ?', [student.id, cls.id]);
  if (existing) {
    return res.redirect('/admin/siswa?err=' + encodeURIComponent(`${student.full_name} sudah terdaftar di ${cls.nama_kelas}. Gunakan Perpanjang bila perlu.`));
  }
  const start = todayWIB();
  const end = addDays(start, duration);
  await run(`INSERT INTO enrollments (user_id, class_id, start_date, end_date, status) VALUES (?, ?, ?, ?, 'ACTIVE')`, [student.id, cls.id, start, end]);
  res.redirect('/admin/siswa?ok=' + encodeURIComponent(`${student.full_name} masuk ke ${cls.nama_kelas} sampai ${fmtDate(end)}.`));
});

router.post('/enrollment/:id/extend', csrfProtect, async (req, res) => {
  const enrollment = await one(`
    SELECT e.*, u.full_name, c.nama_kelas FROM enrollments e
    JOIN users u ON u.id = e.user_id JOIN classes c ON c.id = e.class_id
    WHERE e.id = ?
  `, [req.params.id]);
  if (!enrollment) return notFound(res);
  const days = Number(req.body.days || 30);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    return res.redirect('/admin/siswa?err=' + encodeURIComponent('Perpanjangan 1–365 hari.'));
  }
  const today = todayWIB();
  const base = enrollment.end_date >= today ? enrollment.end_date : today;
  const end = addDays(base, days);
  await run("UPDATE enrollments SET end_date = ?, status = 'ACTIVE' WHERE id = ?", [end, enrollment.id]);
  res.redirect('/admin/siswa?ok=' + encodeURIComponent(`Akses ${enrollment.full_name} di ${enrollment.nama_kelas} diperpanjang sampai ${fmtDate(end)}.`));
});

router.post('/siswa/:id/password', csrfProtect, async (req, res) => {
  const student = await one("SELECT * FROM users WHERE id = ? AND role = 'student'", [req.params.id]);
  if (!student) return notFound(res);
  const input = String(req.body.password || '');
  if (input && input.length < 8) {
    return res.redirect('/admin/siswa?err=' + encodeURIComponent('Password minimal 8 karakter.'));
  }
  const password = input || randomPassword(8);
  await run('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?', [hashPassword(password), student.id]);
  await revokeAllSessions(student.id);
  res.render('admin/credentials', {
    title: 'Password diatur ulang',
    active: 'admin-students',
    kind: 'reset',
    student,
    password,
    className: null,
    endDate: null,
  });
});

router.post('/siswa/:id/sesi', csrfProtect, async (req, res) => {
  const student = await one("SELECT * FROM users WHERE id = ? AND role = 'student'", [req.params.id]);
  if (!student) return notFound(res);
  const count = await revokeAllSessions(student.id);
  res.redirect('/admin/siswa?ok=' + encodeURIComponent(`${count} sesi ${student.full_name} dikeluarkan.`));
});

router.get('/kelas', async (req, res) => {
  const classes = await all(`
    SELECT c.*,
      (SELECT COUNT(*) FROM lessons l WHERE l.class_id = c.id) AS lesson_count,
      (SELECT COUNT(*) FROM enrollments e WHERE e.class_id = c.id) AS student_count
    FROM classes c ORDER BY c.urutan, c.id
  `);
  res.render('admin/classes', {
    title: 'Kelas & materi',
    active: 'admin-classes',
    classes,
    errors: [],
    form: {},
  });
});

function parsePrice(value) {
  return Math.max(0, Math.min(500000000, Math.round(Number(value) || 0)));
}

router.post('/kelas', csrfProtect, async (req, res) => {
  const nama = String(req.body.nama_kelas || '').trim().slice(0, 80);
  const deskripsi = String(req.body.deskripsi || '').trim().slice(0, 500);
  const level = String(req.body.level || 'Dasar').trim().slice(0, 30);
  const harga = parsePrice(req.body.harga);
  if (nama.length < 3) {
    const classes = await all(`
      SELECT c.*, (SELECT COUNT(*) FROM lessons l WHERE l.class_id = c.id) AS lesson_count,
        (SELECT COUNT(*) FROM enrollments e WHERE e.class_id = c.id) AS student_count
      FROM classes c ORDER BY c.urutan, c.id
    `);
    return res.status(400).render('admin/classes', {
      title: 'Kelas & materi', active: 'admin-classes', classes,
      errors: ['Nama kelas minimal 3 karakter.'],
      form: { nama_kelas: nama, deskripsi, level, harga },
    });
  }
  const urutan = Number((await one('SELECT COALESCE(MAX(urutan), 0) + 1 AS n FROM classes')).n);
  const result = await run('INSERT INTO classes (nama_kelas, deskripsi, level, harga, urutan) VALUES (?, ?, ?, ?, ?)', [nama, deskripsi, level, harga, urutan]);
  res.redirect('/admin/kelas/' + Number(result.lastInsertRowid) + '?ok=' + encodeURIComponent('Kelas dibuat.'));
});

router.get('/kelas/:id', async (req, res) => {
  const cls = await q.getClass(req.params.id);
  if (!cls) return notFound(res);
  const lessons = await all(`
    SELECT l.*,
      (SELECT COUNT(*) FROM assessments a WHERE a.lesson_id = l.id) AS assessment_count,
      (SELECT COUNT(*) FROM comments c WHERE c.lesson_id = l.id) AS comment_count
    FROM lessons l WHERE l.class_id = ? ORDER BY l.urutan, l.id
  `, [cls.id]);
  const students = (await all(`
    SELECT u.id, u.full_name, u.username, e.id AS enrollment_id, e.start_date, e.end_date, e.status
    FROM enrollments e JOIN users u ON u.id = e.user_id
    WHERE e.class_id = ? ORDER BY LOWER(u.full_name)
  `, [cls.id])).map((s) => ({ ...s, state: enrollmentState(s) }));
  res.render('admin/class-edit', {
    title: cls.nama_kelas,
    active: 'admin-classes',
    classInfo: cls,
    lessons,
    students,
    errors: [],
    form: {},
  });
});

router.post('/kelas/:id', csrfProtect, async (req, res) => {
  const cls = await q.getClass(req.params.id);
  if (!cls) return notFound(res);
  const nama = String(req.body.nama_kelas || '').trim().slice(0, 80);
  const deskripsi = String(req.body.deskripsi || '').trim().slice(0, 500);
  const level = String(req.body.level || 'Dasar').trim().slice(0, 30);
  const harga = parsePrice(req.body.harga);
  if (nama.length < 3) {
    return res.redirect(`/admin/kelas/${cls.id}?err=` + encodeURIComponent('Nama kelas minimal 3 karakter.'));
  }
  await run('UPDATE classes SET nama_kelas = ?, deskripsi = ?, level = ?, harga = ? WHERE id = ?', [nama, deskripsi, level, harga, cls.id]);
  res.redirect(`/admin/kelas/${cls.id}?ok=` + encodeURIComponent('Info kelas disimpan.'));
});

router.post('/kelas/:id/materi', lessonUpload.fields([
  { name: 'video_file', maxCount: 1 },
  { name: 'pdf_file', maxCount: 1 },
]), csrfProtect, async (req, res) => {
  const cls = await q.getClass(req.params.id);
  if (!cls) {
    removeFiles(req.files || {});
    return notFound(res);
  }
  const judul = String(req.body.judul || '').trim().slice(0, 120);
  const ringkasan = String(req.body.ringkasan || '').trim().slice(0, 300);
  const konten = String(req.body.konten_teks || '').trim().slice(0, 20000);
  if (judul.length < 3) {
    removeFiles(req.files || {});
    return res.redirect(`/admin/kelas/${cls.id}?err=` + encodeURIComponent('Judul materi minimal 3 karakter.'));
  }
  const videoFile = req.files && req.files.video_file && req.files.video_file[0];
  const pdfFile = req.files && req.files.pdf_file && req.files.pdf_file[0];
  const videoInput = String(req.body.video_url || '').trim();
  const video = videoFile ? mediaUrl(videoFile) : (/^https?:\/\/\S+$/i.test(videoInput) ? videoInput : null);
  const pdf = pdfFile ? mediaUrl(pdfFile) : null;
  const urutan = Number((await one('SELECT COALESCE(MAX(urutan), 0) + 1 AS n FROM lessons WHERE class_id = ?', [cls.id])).n);
  const result = await run(`
    INSERT INTO lessons (class_id, judul, ringkasan, konten_teks, video_url, pdf_url, urutan)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `, [cls.id, judul, ringkasan, konten, video, pdf, urutan]);
  res.redirect('/admin/materi/' + Number(result.lastInsertRowid) + '?ok=' + encodeURIComponent('Materi dibuat.'));
});

router.get('/materi/:id', async (req, res) => {
  const lesson = await q.getLesson(req.params.id);
  if (!lesson) return notFound(res);
  const assessments = await all(`
    SELECT a.*,
      (SELECT COUNT(*) FROM questions q WHERE q.assessment_id = a.id) AS question_count,
      (SELECT COUNT(*) FROM submissions s WHERE s.assessment_id = a.id) AS submission_count,
      (SELECT COUNT(*) FROM submissions s WHERE s.assessment_id = a.id AND s.status = 'menunggu') AS pending_count
    FROM assessments a WHERE a.lesson_id = ? ORDER BY a.id
  `, [lesson.id]);
  for (const item of assessments) {
    item.questions = await q.questionsFor(item.id);
  }
  res.render('admin/lesson-edit', {
    title: 'Kelola: ' + lesson.judul,
    active: 'admin-classes',
    lesson,
    assessments,
    comments: await q.commentsFor(lesson.id),
  });
});

router.post('/materi/:id', lessonUpload.fields([
  { name: 'video_file', maxCount: 1 },
  { name: 'pdf_file', maxCount: 1 },
]), csrfProtect, async (req, res) => {
  const lesson = await q.getLesson(req.params.id);
  if (!lesson) {
    removeFiles(req.files || {});
    return notFound(res);
  }
  const judul = String(req.body.judul || '').trim().slice(0, 120);
  if (judul.length < 3) {
    removeFiles(req.files || {});
    return res.redirect(`/admin/materi/${lesson.id}?err=` + encodeURIComponent('Judul materi minimal 3 karakter.'));
  }
  const ringkasan = String(req.body.ringkasan || '').trim().slice(0, 300);
  const konten = String(req.body.konten_teks || '').trim().slice(0, 20000);
  const videoFile = req.files && req.files.video_file && req.files.video_file[0];
  const pdfFile = req.files && req.files.pdf_file && req.files.pdf_file[0];
  const videoInput = String(req.body.video_url || '').trim();
  const video = videoFile ? mediaUrl(videoFile) : (/^https?:\/\/\S+$/i.test(videoInput) ? videoInput : null);
  const pdf = pdfFile ? mediaUrl(pdfFile) : lesson.pdf_url;
  await run(`
    UPDATE lessons SET judul = ?, ringkasan = ?, konten_teks = ?, video_url = ?, pdf_url = ? WHERE id = ?
  `, [judul, ringkasan, konten, video, pdf, lesson.id]);
  res.redirect(`/admin/materi/${lesson.id}?ok=` + encodeURIComponent('Materi disimpan.'));
});

router.post('/materi/:id/hapus', csrfProtect, async (req, res) => {
  const lesson = await q.getLesson(req.params.id);
  if (!lesson) return notFound(res);
  const classId = lesson.class_id;
  await run('DELETE FROM lessons WHERE id = ?', [lesson.id]);
  res.redirect(`/admin/kelas/${classId}?ok=` + encodeURIComponent('Materi dihapus.'));
});

router.post('/materi/:id/penilaian', csrfProtect, async (req, res) => {
  const lesson = await q.getLesson(req.params.id);
  if (!lesson) return notFound(res);
  const tipe = req.body.tipe === 'practice' ? 'practice' : 'theory';
  const judul = String(req.body.judul || '').trim().slice(0, 120);
  const instruksi = String(req.body.instruksi || '').trim().slice(0, 4000);
  if (judul.length < 3) {
    return res.redirect(`/admin/materi/${lesson.id}?err=` + encodeURIComponent('Judul ujian minimal 3 karakter.'));
  }
  await run('INSERT INTO assessments (lesson_id, tipe, judul, instruksi) VALUES (?, ?, ?, ?)', [lesson.id, tipe, judul, instruksi]);
  res.redirect(`/admin/materi/${lesson.id}?ok=` + encodeURIComponent('Ujian dibuat. Tambahkan soal untuk ujian teori.'));
});

router.post('/penilaian/:id', csrfProtect, async (req, res) => {
  const assessment = await one('SELECT * FROM assessments WHERE id = ?', [req.params.id]);
  if (!assessment) return notFound(res);
  const judul = String(req.body.judul || '').trim().slice(0, 120);
  const instruksi = String(req.body.instruksi || '').trim().slice(0, 4000);
  if (judul.length < 3) {
    return res.redirect(`/admin/materi/${assessment.lesson_id}?err=` + encodeURIComponent('Judul ujian minimal 3 karakter.'));
  }
  await run('UPDATE assessments SET judul = ?, instruksi = ? WHERE id = ?', [judul, instruksi, assessment.id]);
  res.redirect(`/admin/materi/${assessment.lesson_id}?ok=` + encodeURIComponent('Ujian disimpan.'));
});

router.post('/penilaian/:id/hapus', csrfProtect, async (req, res) => {
  const assessment = await one('SELECT * FROM assessments WHERE id = ?', [req.params.id]);
  if (!assessment) return notFound(res);
  await run('DELETE FROM assessments WHERE id = ?', [assessment.id]);
  res.redirect(`/admin/materi/${assessment.lesson_id}?ok=` + encodeURIComponent('Ujian dihapus.'));
});

router.post('/penilaian/:id/soal', csrfProtect, async (req, res) => {
  const assessment = await one('SELECT * FROM assessments WHERE id = ?', [req.params.id]);
  if (!assessment) return notFound(res);
  const tipe = req.body.tipe === 'essay' ? 'essay' : 'mc';
  const pertanyaan = String(req.body.pertanyaan || '').trim().slice(0, 2000);
  const poin = Number(req.body.poin || 10);
  if (pertanyaan.length < 5 || !Number.isInteger(poin) || poin < 1 || poin > 100) {
    return res.redirect(`/admin/materi/${assessment.lesson_id}?err=` + encodeURIComponent('Soal minimal 5 karakter, poin 1–100.'));
  }

  let opsi = null;
  let jawaban = null;
  if (tipe === 'mc') {
    const options = [0, 1, 2, 3].map((i) => String(req.body[`opsi_${i}`] || '').trim());
    const correct = Number(req.body.jawaban_benar);
    if (!Number.isInteger(correct) || correct < 0 || correct > 3 || !options[correct]) {
      return res.redirect(`/admin/materi/${assessment.lesson_id}?err=` + encodeURIComponent('Tandai jawaban benar pada opsi yang sudah diisi.'));
    }
    const compact = options.filter(Boolean);
    if (compact.length < 2) {
      return res.redirect(`/admin/materi/${assessment.lesson_id}?err=` + encodeURIComponent('Pilihan ganda butuh minimal 2 opsi.'));
    }
    opsi = JSON.stringify(compact);
    jawaban = compact.indexOf(options[correct]);
  }

  const urutan = Number((await one('SELECT COUNT(*) AS c FROM questions WHERE assessment_id = ?', [assessment.id])).c) + 1;
  await run(`
    INSERT INTO questions (assessment_id, tipe, pertanyaan, opsi, jawaban_benar, poin, urutan)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `, [assessment.id, tipe, pertanyaan, opsi, jawaban, poin, urutan]);
  res.redirect(`/admin/materi/${assessment.lesson_id}?ok=` + encodeURIComponent('Soal ditambahkan.'));
});

router.post('/soal/:id/hapus', csrfProtect, async (req, res) => {
  const question = await one(`
    SELECT q.*, a.lesson_id FROM questions q JOIN assessments a ON a.id = q.assessment_id WHERE q.id = ?
  `, [req.params.id]);
  if (!question) return notFound(res);
  await run('DELETE FROM questions WHERE id = ?', [question.id]);
  res.redirect(`/admin/materi/${question.lesson_id}?ok=` + encodeURIComponent('Soal dihapus.'));
});

router.get('/koreksi', async (req, res) => {
  const status = ['menunggu', 'dinilai'].includes(req.query.status) ? req.query.status : '';
  const tipe = ['theory', 'practice'].includes(req.query.tipe) ? req.query.tipe : '';
  const conditions = [];
  const params = [];
  if (status) { conditions.push('s.status = ?'); params.push(status); }
  if (tipe) { conditions.push('s.tipe = ?'); params.push(tipe); }
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  const rows = await all(`
    SELECT s.*, a.judul AS assessment_judul, a.tipe AS assessment_tipe,
           l.judul AS lesson_judul, c.nama_kelas, u.full_name AS student_name
    FROM submissions s
    JOIN assessments a ON a.id = s.assessment_id
    JOIN lessons l ON l.id = s.lesson_id
    JOIN classes c ON c.id = l.class_id
    JOIN users u ON u.id = s.user_id
    ${where}
    ORDER BY CASE WHEN s.status = 'menunggu' THEN 0 ELSE 1 END, s.submitted_at ASC
  `, [...params]);
  const counts = await one(`
    SELECT SUM(CASE WHEN status = 'menunggu' THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN status = 'dinilai' THEN 1 ELSE 0 END) AS graded
    FROM submissions
  `);
  res.render('admin/submissions', {
    title: 'Koreksi tashih',
    active: 'admin-review',
    rows,
    status,
    tipe,
    pendingCount: Number(counts.pending || 0),
    gradedCount: Number(counts.graded || 0),
  });
});

router.get('/koreksi/:id', async (req, res) => {
  const submission = await q.submissionDetail(req.params.id);
  if (!submission) return notFound(res);
  const questions = submission.tipe === 'theory' ? await q.questionsFor(submission.assessment_id) : [];
  res.render('admin/review', {
    title: 'Tashih: ' + submission.student_name,
    active: 'admin-review',
    submission,
    questions,
    answers: await q.parseAnswers(submission),
  });
});

router.post('/koreksi/:id', csrfProtect, async (req, res) => {
  const submission = await q.submissionDetail(req.params.id);
  if (!submission) return notFound(res);
  const catatan = String(req.body.catatan_guru || '').trim().slice(0, 3000);

  if (submission.tipe === 'practice') {
    const nilai = Number(req.body.nilai);
    if (!Number.isFinite(nilai) || nilai < 0 || nilai > 100) {
      return res.redirect(`/admin/koreksi/${submission.id}?err=` + encodeURIComponent('Nilai harus 0–100.'));
    }
    await run(`
      UPDATE submissions SET nilai_manual = ?, nilai = ?, catatan_guru = ?, status = 'dinilai',
        graded_at = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'), graded_by = ? WHERE id = ?
    `, [nilai, nilai, catatan || null, req.user.id, submission.id]);
    return res.redirect(`/admin/koreksi/${submission.id}?ok=` + encodeURIComponent('Nilai praktik disimpan.'));
  }

  const questions = await q.questionsFor(submission.assessment_id);
  const answers = await q.parseAnswers(submission);
  let auto = 0;
  let manual = 0;
  let max = 0;

  for (const question of questions) {
    max += Number(question.poin);
    if (question.tipe === 'mc') {
      const picked = answers[question.id] && Number(answers[question.id].pilihan);
      if (Number.isInteger(picked) && picked === Number(question.jawaban_benar)) {
        auto += Number(question.poin);
      }
    } else {
      const raw = Number(req.body[`skor_${question.id}`]);
      const skor = Number.isFinite(raw) ? Math.max(0, Math.min(Number(question.poin), raw)) : 0;
      answers[question.id] = { ...(answers[question.id] || {}), skor };
      manual += skor;
    }
  }

  const nilai = max > 0 ? Math.round(((auto + manual) / max) * 100) : 0;
  await run(`
    UPDATE submissions SET jawaban = ?, nilai_otomatis = ?, nilai_manual = ?, nilai = ?, catatan_guru = ?,
      status = 'dinilai', graded_at = to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'), graded_by = ? WHERE id = ?
  `, [JSON.stringify(answers), auto, manual, nilai, catatan || null, req.user.id, submission.id]);
  res.redirect(`/admin/koreksi/${submission.id}?ok=` + encodeURIComponent('Nilai teori disimpan.'));
});

module.exports = router;
