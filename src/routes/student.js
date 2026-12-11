const express = require('express');
const { one, all, run } = require('../db');
const q = require('../queries');
const { requireAuth, csrfProtect, ownSessions, revokeOtherSessions } = require('../auth');
const { enrollmentState } = require('../helpers');
const { verifyPassword, hashPassword } = require('../password');
const { imageUpload, practiceUpload, mediaUrl, removeFiles } = require('../uploads');

const router = express.Router();
router.use(requireAuth);

function notFound(res) {
  return res.status(404).render('message', {
    title: 'Tidak ditemukan',
    heading: 'Halaman tidak ditemukan',
    body: 'Materi atau halaman yang Anda cari tidak tersedia.',
    actionHref: '/dashboard',
    actionLabel: 'Kembali ke dashboard',
  });
}

async function blocked(req, res, access, classId) {
  if (access.reason === 'expired') {
    const cls = await q.getClass(classId);
    const enr = await q.enrollmentFor(req.user.id, classId);
    return res.status(403).render('expired', {
      title: 'Masa belajar berakhir',
      classInfo: cls,
      enrollment: enr,
      state: enrollmentState(enr),
    });
  }
  return res.status(403).render('message', {
    title: 'Akses ditolak',
    heading: 'Kelas ini bukan kelas Anda',
    body: 'Akun Anda tidak terdaftar di kelas ini. Hubungi pengajar jika Anda merasa ini keliru.',
    actionHref: '/dashboard',
    actionLabel: 'Kembali ke dashboard',
  });
}

async function assessmentContext(req) {
  const row = await one(`
    SELECT a.*, l.class_id, l.id AS lesson_id, l.judul AS lesson_judul
    FROM assessments a JOIN lessons l ON l.id = a.lesson_id
    WHERE a.id = ?
  `, [req.params.id]);
  if (!row) return null;
  return { assessment: row, access: await q.accessFor(req.user, row.class_id) };
}

router.get('/dashboard', async (req, res) => {
  if (req.user.role === 'admin') return res.redirect('/admin');
  const data = await q.dashboardData(req.user);
  res.render('dashboard', {
    title: 'Dashboard',
    active: 'home',
    ...data,
  });
});

router.get('/kelas/:id', async (req, res) => {
  const cls = await q.getClass(req.params.id);
  if (!cls) return notFound(res);
  if (req.user.role === 'admin') return res.redirect(`/admin/kelas/${cls.id}`);

  const access = await q.accessFor(req.user, cls.id);
  if (!access.allowed) return blocked(req, res, access, cls.id);

  const lessons = await q.classLessons(cls.id, req.user.id);
  const assessments = await q.classAssessments(cls.id, req.user.id);
  res.render('class', {
    title: cls.nama_kelas,
    active: 'classes',
    classInfo: cls,
    enrollment: access.enrollment,
    state: enrollmentState(access.enrollment),
    lessons,
    assessments,
    progress: await q.classProgress(req.user.id, cls.id),
  });
});

router.get('/materi/:id', async (req, res) => {
  const lesson = await q.getLesson(req.params.id);
  if (!lesson) return notFound(res);

  const access = await q.accessFor(req.user, lesson.class_id);
  if (!access.allowed) return blocked(req, res, access, lesson.class_id);

  const siblings = await all('SELECT id, judul, urutan FROM lessons WHERE class_id = ? ORDER BY urutan, id', [lesson.class_id]);
  const index = siblings.findIndex((s) => s.id === lesson.id);
  res.render('lesson', {
    title: lesson.judul,
    active: 'classes',
    lesson,
    assessments: await q.lessonAssessments(lesson.id, req.user.id),
    comments: await q.commentsFor(lesson.id),
    siblings,
    prev: index > 0 ? siblings[index - 1] : null,
    next: index >= 0 && index < siblings.length - 1 ? siblings[index + 1] : null,
    access,
    error: typeof req.query.err === 'string' ? req.query.err : null,
  });
});

router.post('/materi/:id/komentar', imageUpload.single('gambar'), csrfProtect, async (req, res) => {
  const lesson = await q.getLesson(req.params.id);
  if (!lesson) {
    if (req.file) removeFiles(req.file);
    return notFound(res);
  }
  const access = await q.accessFor(req.user, lesson.class_id);
  if (!access.allowed) {
    if (req.file) removeFiles(req.file);
    return blocked(req, res, access, lesson.class_id);
  }

  const isi = String(req.body.isi || '').trim();
  if (isi.length < 5 || isi.length > 2000) {
    if (req.file) removeFiles(req.file);
    return res.redirect(`/materi/${lesson.id}?err=` + encodeURIComponent('Tulis pertanyaan 5–2000 karakter.') + '#tanya');
  }

  let parentId = null;
  if (req.body.parent_id && req.user.role === 'admin') {
    const parent = await one('SELECT id FROM comments WHERE id = ? AND lesson_id = ?', [req.body.parent_id, lesson.id]);
    if (parent) parentId = parent.id;
  }

  await run('INSERT INTO comments (lesson_id, user_id, parent_id, isi, gambar_url) VALUES (?, ?, ?, ?, ?)', [
    lesson.id,
    req.user.id,
    parentId,
    isi,
    req.file ? mediaUrl(req.file) : null,
  ]);
  res.redirect(`/materi/${lesson.id}?ok=` + encodeURIComponent(parentId ? 'Balasan terkirim.' : 'Pertanyaan terkirim.') + '#tanya');
});

router.get('/ujian/:id', async (req, res) => {
  const ctx = await assessmentContext(req);
  if (!ctx) return notFound(res);
  const { assessment, access } = ctx;
  if (!access.allowed) return blocked(req, res, access, assessment.class_id);
  if (assessment.tipe !== 'theory') return res.redirect(`/praktik/${assessment.id}`);

  const existing = await one('SELECT id FROM submissions WHERE assessment_id = ? AND user_id = ?', [assessment.id, req.user.id]);
  if (existing) return res.redirect(`/hasil/${existing.id}`);

  res.render('theory', {
    title: assessment.judul,
    active: 'classes',
    assessment,
    lesson: { id: assessment.lesson_id, judul: assessment.lesson_judul, class_id: assessment.class_id },
    questions: await q.questionsFor(assessment.id),
    errors: [],
    form: {},
  });
});

router.post('/ujian/:id', csrfProtect, async (req, res) => {
  const ctx = await assessmentContext(req);
  if (!ctx) return notFound(res);
  const { assessment, access } = ctx;
  if (!access.allowed) return blocked(req, res, access, assessment.class_id);
  if (assessment.tipe !== 'theory') return res.redirect(`/praktik/${assessment.id}`);

  const existing = await one('SELECT id FROM submissions WHERE assessment_id = ? AND user_id = ?', [assessment.id, req.user.id]);
  if (existing) return res.redirect(`/hasil/${existing.id}`);

  const questions = await q.questionsFor(assessment.id);
  const errors = [];
  const form = {};
  const answers = {};
  let autoScore = 0;
  let hasEssay = false;

  if (!questions.length) {
    return res.status(400).render('message', {
      title: 'Ujian belum siap',
      heading: 'Ujian belum memiliki soal',
      body: 'Hubungi pengajar untuk melengkapi soal ujian ini.',
      actionHref: `/materi/${assessment.lesson_id}`,
      actionLabel: 'Kembali ke materi',
    });
  }

  for (const question of questions) {
    const raw = req.body[`q_${question.id}`];
    if (question.tipe === 'mc') {
      const options = JSON.parse(question.opsi || '[]');
      const idx = Number(raw);
      form[question.id] = raw;
      if (!Number.isInteger(idx) || idx < 0 || idx >= options.length) {
        errors.push(`Soal nomor ${question.urutan || question.id} belum dijawab.`);
      } else {
        answers[question.id] = { pilihan: idx };
        if (idx === question.jawaban_benar) autoScore += Number(question.poin);
      }
    } else {
      hasEssay = true;
      const text = String(raw || '').trim();
      form[question.id] = text;
      if (text.length < 10) {
        errors.push(`Jawaban essay soal nomor ${question.urutan || question.id} minimal 10 karakter.`);
      } else {
        answers[question.id] = { teks: text };
      }
    }
  }

  if (errors.length) {
    return res.status(400).render('theory', {
      title: assessment.judul,
      active: 'classes',
      assessment,
      lesson: { id: assessment.lesson_id, judul: assessment.lesson_judul, class_id: assessment.class_id },
      questions,
      errors,
      form,
    });
  }

  const maxScore = questions.reduce((sum, item) => sum + Number(item.poin), 0);
  const finalScore = hasEssay ? null : Math.max(0, Math.round((autoScore / maxScore) * 100));
  const result = await run(`
    INSERT INTO submissions (assessment_id, lesson_id, user_id, tipe, jawaban, nilai_otomatis, nilai, status, graded_at)
    VALUES (?, ?, ?, 'theory', ?, ?, ?, ?, ?)
  `, [
    assessment.id,
    assessment.lesson_id,
    req.user.id,
    JSON.stringify(answers),
    autoScore,
    finalScore,
    hasEssay ? 'menunggu' : 'dinilai',
    hasEssay ? null : new Date().toISOString().slice(0, 19).replace('T', ' '),
  ]);

  res.redirect(`/hasil/${Number(result.lastInsertRowid)}?ok=` + encodeURIComponent('Jawaban terkirim.'));
});

router.get('/praktik/:id', async (req, res) => {
  const ctx = await assessmentContext(req);
  if (!ctx) return notFound(res);
  const { assessment, access } = ctx;
  if (!access.allowed) return blocked(req, res, access, assessment.class_id);
  if (assessment.tipe !== 'practice') return res.redirect(`/ujian/${assessment.id}`);

  const existing = await one('SELECT id FROM submissions WHERE assessment_id = ? AND user_id = ?', [assessment.id, req.user.id]);
  if (existing) return res.redirect(`/hasil/${existing.id}`);

  res.render('practice', {
    title: assessment.judul,
    active: 'classes',
    assessment,
    lesson: { id: assessment.lesson_id, judul: assessment.lesson_judul, class_id: assessment.class_id },
    error: typeof req.query.err === 'string' ? req.query.err : null,
  });
});

router.post('/praktik/:id', practiceUpload.fields([
  { name: 'foto', maxCount: 1 },
  { name: 'video', maxCount: 1 },
]), csrfProtect, async (req, res) => {
  const ctx = await assessmentContext(req);
  if (!ctx) {
    removeFiles(req.files || {});
    return notFound(res);
  }
  const { assessment, access } = ctx;
  if (!access.allowed) {
    removeFiles(req.files || {});
    return blocked(req, res, access, assessment.class_id);
  }
  if (assessment.tipe !== 'practice') {
    removeFiles(req.files || {});
    return res.redirect(`/ujian/${assessment.id}`);
  }

  const existing = await one('SELECT id FROM submissions WHERE assessment_id = ? AND user_id = ?', [assessment.id, req.user.id]);
  if (existing) {
    removeFiles(req.files || {});
    return res.redirect(`/hasil/${existing.id}`);
  }

  const foto = req.files && req.files.foto && req.files.foto[0];
  const video = req.files && req.files.video && req.files.video[0];
  if (!foto || !video) {
    removeFiles(req.files || {});
    return res.redirect(`/praktik/${assessment.id}?err=` + encodeURIComponent('Foto karya dan video proses wajib diunggah.') + '#unggah');
  }
  if (!foto.mimetype.startsWith('image/') || foto.size > 15 * 1024 * 1024) {
    removeFiles(req.files || {});
    return res.redirect(`/praktik/${assessment.id}?err=` + encodeURIComponent('Foto harus JPG, PNG, atau WEBP dengan ukuran maksimal 15 MB.') + '#unggah');
  }
  if (!video.mimetype.startsWith('video/')) {
    removeFiles(req.files || {});
    return res.redirect(`/praktik/${assessment.id}?err=` + encodeURIComponent('Berkas video tidak valid. Gunakan MP4, WEBM, atau MOV.') + '#unggah');
  }

  const result = await run(`
    INSERT INTO submissions (assessment_id, lesson_id, user_id, tipe, file_url, video_url, status)
    VALUES (?, ?, ?, 'practice', ?, ?, 'menunggu')
  `, [assessment.id, assessment.lesson_id, req.user.id, mediaUrl(foto), mediaUrl(video)]);

  res.redirect(`/hasil/${Number(result.lastInsertRowid)}?ok=` + encodeURIComponent('Karya terkirim. Pengajar akan menilai.'));
});

router.get('/hasil/:id', async (req, res) => {
  const submission = await q.submissionDetail(req.params.id);
  if (!submission) return notFound(res);
  if (submission.user_id !== req.user.id && req.user.role !== 'admin') {
    return res.status(403).render('message', {
      title: 'Akses ditolak',
      heading: 'Hasil ini bukan milik Anda',
      body: 'Anda hanya dapat membuka hasil karya sendiri.',
      actionHref: '/nilai',
      actionLabel: 'Kembali ke nilai',
    });
  }

  const questions = submission.tipe === 'theory' ? await q.questionsFor(submission.assessment_id) : [];
  const answers = q.parseAnswers(submission);
  res.render('submission', {
    title: 'Hasil ' + submission.assessment_judul,
    active: 'results',
    submission,
    questions,
    answers,
    isOwner: submission.user_id === req.user.id,
  });
});

router.get('/nilai', async (req, res) => {
  if (req.user.role === 'admin') return res.redirect('/admin/koreksi');
  const rows = await all(`
    SELECT s.*, a.judul AS assessment_judul, a.tipe AS assessment_tipe,
           l.judul AS lesson_judul, c.id AS class_id, c.nama_kelas
    FROM submissions s
    JOIN assessments a ON a.id = s.assessment_id
    JOIN lessons l ON l.id = s.lesson_id
    JOIN classes c ON c.id = l.class_id
    WHERE s.user_id = ?
    ORDER BY c.urutan ASC, s.submitted_at DESC
  `, [req.user.id]);

  const groups = [];
  for (const row of rows) {
    let group = groups.find((g) => g.class_id === row.class_id);
    if (!group) {
      const enrollment = await q.enrollmentFor(req.user.id, row.class_id);
      group = {
        class_id: row.class_id,
        nama_kelas: row.nama_kelas,
        end_date: enrollment.end_date,
        rows: [],
        state: enrollmentState(enrollment),
        certificate: await q.certificateFor(req.user.id, row.class_id),
      };
      groups.push(group);
    }
    group.rows.push(row);
  }

  res.render('results', {
    title: 'Nilai & Sertifikat',
    active: 'results',
    groups,
  });
});

router.get('/sertifikat/:classId', async (req, res) => {
  const cls = await q.getClass(req.params.classId);
  if (!cls) return notFound(res);
  if (req.user.role === 'admin') return res.redirect(`/admin/kelas/${cls.id}`);
  const enrollment = await q.enrollmentFor(req.user.id, cls.id);
  if (!enrollment) {
    return res.status(403).render('message', {
      title: 'Akses ditolak',
      heading: 'Kelas ini bukan kelas Anda',
      body: 'Sertifikat hanya tersedia untuk siswa yang terdaftar di kelas ini.',
      actionHref: '/nilai',
      actionLabel: 'Kembali ke nilai',
    });
  }
  const certificate = await q.certificateFor(req.user.id, cls.id);
  if (!certificate.eligible) {
    return res.status(403).render('message', {
      title: 'Sertifikat belum tersedia',
      heading: 'Sertifikat belum bisa diterbitkan',
      body: `Semua ujian harus sudah dinilai dengan rata-rata minimal 70. Saat ini ${certificate.graded} dari ${certificate.total} ujian dinilai${certificate.avg != null ? `, rata-rata ${certificate.avg}` : ''}.`,
      actionHref: '/nilai',
      actionLabel: 'Lihat nilai',
    });
  }

  const year = new Date().getFullYear();
  const teacher = await one("SELECT full_name FROM users WHERE role = 'admin' ORDER BY id LIMIT 1");
  res.render('certificate', {
    title: 'Sertifikat ' + cls.nama_kelas,
    classInfo: cls,
    certificate,
    teacherName: teacher ? teacher.full_name : 'Pengajar Qalam Studio',
    certificateCode: `QAL-${String(cls.id).padStart(2, '0')}-${String(req.user.id).padStart(3, '0')}-${year}`,
  });
});

router.get('/akun', async (req, res) => {
  res.render('account', {
    title: 'Akun',
    active: 'account',
    sessions: (await ownSessions(req.user.id)).map((s) => ({ ...s, current: s.id === req.session.id })),
    error: null,
  });
});

router.post('/akun/password', csrfProtect, async (req, res) => {
  const oldPassword = String(req.body.old_password || '');
  const newPassword = String(req.body.new_password || '');
  const confirm = String(req.body.confirm_password || '');
  const errors = [];

  const row = await one('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!verifyPassword(oldPassword, row.password_hash)) errors.push('Password saat ini tidak sesuai.');
  if (newPassword.length < 8) errors.push('Password baru minimal 8 karakter.');
  if (newPassword !== confirm) errors.push('Konfirmasi password tidak sama.');
  if (newPassword && newPassword === oldPassword) errors.push('Password baru harus berbeda dari password lama.');

  if (errors.length) {
    return res.status(400).render('account', {
      title: 'Akun',
      active: 'account',
      sessions: (await ownSessions(req.user.id)).map((s) => ({ ...s, current: s.id === req.session.id })),
      error: errors[0],
    });
  }

  await run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', [hashPassword(newPassword), req.user.id]);
  await revokeOtherSessions(req.user.id, req.session.id);
  res.redirect('/akun?ok=' + encodeURIComponent('Password diperbarui. Perangkat lain sudah dikeluarkan.'));
});

router.post('/akun/perangkat', csrfProtect, async (req, res) => {
  const count = await revokeOtherSessions(req.user.id, req.session.id);
  res.redirect('/akun?ok=' + encodeURIComponent(`${count} perangkat lain dikeluarkan.`));
});

module.exports = router;
