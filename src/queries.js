const { db } = require('./db');
const { enrollmentState, todayWIB } = require('./helpers');

function getClass(id) {
  return db.prepare('SELECT * FROM classes WHERE id = ?').get(id);
}

function getLesson(id) {
  return db.prepare(`
    SELECT l.*, c.nama_kelas, c.level, c.urutan AS class_urutan
    FROM lessons l JOIN classes c ON c.id = l.class_id
    WHERE l.id = ?
  `).get(id);
}

function enrollmentFor(userId, classId) {
  return db.prepare('SELECT * FROM enrollments WHERE user_id = ? AND class_id = ?').get(userId, classId);
}

function accessFor(user, classId) {
  if (!user) return { allowed: false, reason: 'login' };
  if (user.role === 'admin') return { allowed: true, admin: true, active: true };
  const enr = enrollmentFor(user.id, classId);
  if (!enr) return { allowed: false, reason: 'not-enrolled' };
  const state = enrollmentState(enr);
  return {
    allowed: state.active,
    active: state.active,
    reason: state.active ? null : 'expired',
    daysLeft: state.daysLeft,
    expiringSoon: state.expiringSoon,
    enrollment: enr,
  };
}

function enrollmentsFor(userId) {
  return db.prepare(`
    SELECT e.*, c.nama_kelas, c.deskripsi, c.level, c.urutan
    FROM enrollments e JOIN classes c ON c.id = e.class_id
    WHERE e.user_id = ?
    ORDER BY e.status ASC, e.end_date ASC, c.urutan ASC
  `).all(userId).map((row) => ({
    ...row,
    state: enrollmentState(row),
    progress: classProgress(userId, row.class_id),
  }));
}

function classProgress(userId, classId) {
  const row = db.prepare(`
    SELECT COUNT(a.id) AS total,
           SUM(CASE WHEN s.status = 'dinilai' THEN 1 ELSE 0 END) AS graded,
           AVG(CASE WHEN s.status = 'dinilai' THEN s.nilai END) AS avg
    FROM assessments a
    JOIN lessons l ON l.id = a.lesson_id
    LEFT JOIN submissions s ON s.assessment_id = a.id AND s.user_id = ?
    WHERE l.class_id = ?
  `).get(userId, classId);
  const total = Number(row.total || 0);
  const graded = Number(row.graded || 0);
  return {
    total,
    graded,
    percent: total ? Math.round((graded / total) * 100) : 0,
    avg: row.avg == null ? null : Math.round(row.avg * 10) / 10,
  };
}

function classAssessments(classId, userId) {
  return db.prepare(`
    SELECT a.*, l.judul AS lesson_judul, l.urutan AS lesson_urutan,
           s.id AS submission_id, s.status AS submission_status, s.nilai AS submission_nilai
    FROM assessments a
    JOIN lessons l ON l.id = a.lesson_id
    LEFT JOIN submissions s ON s.assessment_id = a.id AND s.user_id = ?
    WHERE l.class_id = ?
    ORDER BY l.urutan ASC, a.tipe ASC, a.id ASC
  `).all(userId || 0, classId);
}

function lessonAssessments(lessonId, userId) {
  return db.prepare(`
    SELECT a.*, l.judul AS lesson_judul,
           s.id AS submission_id, s.status AS submission_status, s.nilai AS submission_nilai
    FROM assessments a
    JOIN lessons l ON l.id = a.lesson_id
    LEFT JOIN submissions s ON s.assessment_id = a.id AND s.user_id = ?
    WHERE a.lesson_id = ?
    ORDER BY a.tipe ASC, a.id ASC
  `).all(userId || 0, lessonId);
}

function classLessons(classId, userId) {
  const lessons = db.prepare('SELECT * FROM lessons WHERE class_id = ? ORDER BY urutan, id').all(classId);
  const assessments = db.prepare(`
    SELECT a.*, l.id AS lesson_id, s.status AS submission_status, s.id AS submission_id, s.nilai AS submission_nilai
    FROM assessments a
    JOIN lessons l ON l.id = a.lesson_id
    LEFT JOIN submissions s ON s.assessment_id = a.id AND s.user_id = ?
    WHERE l.class_id = ?
    ORDER BY a.id
  `).all(userId || 0, classId);
  return lessons.map((lesson) => ({
    ...lesson,
    assessments: assessments.filter((a) => a.lesson_id === lesson.id),
  }));
}

function dashboardData(user) {
  const enrollments = enrollmentsFor(user.id);
  const activeClasses = enrollments.filter((e) => e.state.active);
  const todo = db.prepare(`
    SELECT a.id, a.tipe, a.judul, l.id AS lesson_id, l.judul AS lesson_judul,
           c.id AS class_id, c.nama_kelas
    FROM assessments a
    JOIN lessons l ON l.id = a.lesson_id
    JOIN classes c ON c.id = l.class_id
    JOIN enrollments e ON e.class_id = c.id AND e.user_id = ?
    LEFT JOIN submissions s ON s.assessment_id = a.id AND s.user_id = ?
    WHERE s.id IS NULL AND e.end_date >= ?
    ORDER BY c.urutan ASC, l.urutan ASC, a.id ASC
    LIMIT 6
  `).all(user.id, user.id, todayWIB());
  const recent = db.prepare(`
    SELECT s.id, s.tipe, s.status, s.nilai, s.submitted_at, s.catatan_guru,
           a.judul AS assessment_judul, l.judul AS lesson_judul, c.nama_kelas
    FROM submissions s
    JOIN assessments a ON a.id = s.assessment_id
    JOIN lessons l ON l.id = s.lesson_id
    JOIN classes c ON c.id = l.class_id
    WHERE s.user_id = ?
    ORDER BY s.submitted_at DESC
    LIMIT 4
  `).all(user.id);
  const nearest = enrollments
    .filter((e) => e.state.active)
    .sort((a, b) => a.state.daysLeft - b.state.daysLeft)[0] || null;
  return { enrollments, activeClasses, todo, recent, nearest };
}

function submissionDetail(id) {
  return db.prepare(`
    SELECT s.*, a.judul AS assessment_judul, a.tipe AS assessment_tipe, a.instruksi,
           l.judul AS lesson_judul, l.id AS lesson_id, c.id AS class_id, c.nama_kelas,
           u.full_name AS student_name, u.username
    FROM submissions s
    JOIN assessments a ON a.id = s.assessment_id
    JOIN lessons l ON l.id = s.lesson_id
    JOIN classes c ON c.id = l.class_id
    JOIN users u ON u.id = s.user_id
    WHERE s.id = ?
  `).get(id);
}

function questionsFor(assessmentId) {
  return db.prepare('SELECT * FROM questions WHERE assessment_id = ? ORDER BY urutan, id').all(assessmentId);
}

function parseAnswers(submission) {
  try {
    return JSON.parse(submission.jawaban || '{}');
  } catch {
    return {};
  }
}

function certificateFor(userId, classId) {
  const rows = classAssessments(classId, userId);
  const graded = rows.filter((r) => r.submission_status === 'dinilai');
  const avg = graded.length
    ? Math.round((graded.reduce((sum, r) => sum + Number(r.submission_nilai || 0), 0) / graded.length) * 10) / 10
    : null;
  return {
    rows,
    total: rows.length,
    graded: graded.length,
    avg,
    eligible: rows.length > 0 && graded.length === rows.length && avg != null && avg >= 70,
  };
}

function pendingForAdmin() {
  return db.prepare(`
    SELECT s.id, s.tipe, s.status, s.submitted_at, s.nilai,
           a.judul AS assessment_judul, l.judul AS lesson_judul, c.nama_kelas,
           u.full_name AS student_name, u.username
    FROM submissions s
    JOIN assessments a ON a.id = s.assessment_id
    JOIN lessons l ON l.id = s.lesson_id
    JOIN classes c ON c.id = l.class_id
    JOIN users u ON u.id = s.user_id
    WHERE s.status = 'menunggu'
    ORDER BY s.submitted_at ASC
  `).all();
}

function commentsFor(lessonId) {
  const rows = db.prepare(`
    SELECT c.*, u.full_name, u.role
    FROM comments c JOIN users u ON u.id = c.user_id
    WHERE c.lesson_id = ?
    ORDER BY c.created_at ASC, c.id ASC
  `).all(lessonId);
  const roots = rows.filter((c) => !c.parent_id);
  return roots.map((root) => ({
    ...root,
    replies: rows.filter((c) => c.parent_id === root.id),
  }));
}

module.exports = {
  getClass,
  getLesson,
  enrollmentFor,
  accessFor,
  enrollmentsFor,
  classProgress,
  classAssessments,
  lessonAssessments,
  classLessons,
  dashboardData,
  submissionDetail,
  questionsFor,
  parseAnswers,
  certificateFor,
  pendingForAdmin,
  commentsFor,
};
