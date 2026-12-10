const fs = require('node:fs');

const A4 = { w: 595, h: 842 };

function esc(text) {
  return String(text)
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrap(text, width = 86) {
  const out = [];
  for (const raw of String(text).split('\n')) {
    let line = '';
    for (const word of raw.split(/\s+/)) {
      if (!word) continue;
      if ((line + ' ' + word).trim().length > width) {
        if (line) out.push(line);
        line = word;
      } else {
        line = (line + ' ' + word).trim();
      }
    }
    if (line) out.push(line);
  }
  return out;
}

// PDF satu halaman, font standar Helvetica. Teks non-ASCII dibuang (batasan format ini).
function buildPdf({ title, subtitle = '', paragraphs = [], footer = 'Qalam Studio - materi kelas privat' }) {
  const body = [];
  paragraphs.forEach((p) => {
    body.push(...wrap(p));
    body.push('');
  });
  const lines = body.slice(0, 38);
  const titleLines = wrap(title, 46).slice(0, 2);

  let y = 770;
  let stream = '0.965 0.945 0.902 rg 0 0 595 842 re f\n';
  stream += '0.09 0.12 0.11 rg\n';
  for (const line of titleLines) {
    stream += `BT /F1 21 Tf 1 0 0 1 56 ${y} Tm (${esc(line)}) Tj ET\n`;
    y -= 27;
  }
  stream += `0.66 0.47 0.23 RG 0.8 w 56 ${y} m 539 ${y} l S\n`;
  y -= 26;
  if (subtitle) {
    stream += `BT /F2 10 Tf 0.35 0.38 0.36 rg 1 0 0 1 56 ${y} Tm (${esc(subtitle)}) Tj ET\n`;
    stream += '0.09 0.12 0.11 rg\n';
    y -= 26;
  }
  stream += 'BT /F2 10.5 Tf 15 TL 56 ' + y + ' Td\n';
  for (const line of lines) {
    stream += `(${esc(line)}) Tj T*\n`;
  }
  stream += 'ET\n';
  stream += `BT /F2 8 Tf 0.45 0.47 0.45 rg 1 0 0 1 56 42 Tm (${esc(footer)}) Tj ET\n`;

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.w} ${A4.h}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}endstream`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((obj, i) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += String(off).padStart(10, '0') + ' 00000 n \n';
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

function writePdfIfMissing(filePath, data) {
  if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, buildPdf(data));
}

module.exports = { buildPdf, writePdfIfMissing };
