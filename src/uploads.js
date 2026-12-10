const path = require('node:path');
const multer = require('multer');
const { UPLOAD_DIR } = require('./db');
const { randomToken } = require('./helpers');

const MIME = {
  image: ['image/jpeg', 'image/png', 'image/webp'],
  video: ['video/mp4', 'video/webm', 'video/quicktime'],
  pdf: ['application/pdf'],
};

const EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'application/pdf': '.pdf',
};

function uploader(kinds, maxMb) {
  const allowed = kinds.flatMap((k) => MIME[k]);
  return multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
      filename: (_req, file, cb) => {
        const ext = EXT[file.mimetype] || path.extname(file.originalname).toLowerCase().slice(0, 8);
        cb(null, `${Date.now()}-${randomToken(6)}${ext}`);
      },
    }),
    limits: { fileSize: maxMb * 1024 * 1024, files: 4 },
    fileFilter: (_req, file, cb) => {
      if (!allowed.includes(file.mimetype)) {
        return cb(new Error('Tipe file tidak didukung.'));
      }
      cb(null, true);
    },
  });
}

const mediaUrl = (file) => (file ? '/media/' + path.basename(file.path) : null);

function removeFiles(files = {}) {
  const list = Array.isArray(files) ? files : Object.values(files).flat();
  for (const file of list.filter(Boolean)) {
    try {
      require('node:fs').unlinkSync(file.path);
    } catch {
      // file sudah tidak ada
    }
  }
}

module.exports = {
  imageUpload: uploader(['image'], 8),
  practiceUpload: uploader(['image', 'video'], 200),
  lessonUpload: uploader(['video', 'pdf', 'image'], 200),
  productUpload: uploader(['image', 'video'], 120),
  proofUpload: uploader(['image', 'pdf'], 8),
  mediaUrl,
  removeFiles,
};
