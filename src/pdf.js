function esc(value) {
  return String(value == null ? '' : value)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function textLine(x, y, text, size = 11) {
  return `BT /F1 ${size} Tf 1 0 0 1 ${x} ${y} Tm (${esc(text)}) Tj ET`;
}

function money(value) {
  return 'Rp ' + Number(value || 0).toLocaleString('id-ID');
}

function invoicePdf(order, items, settings) {
  const lines = [];
  let y = 790;
  const add = (text, size = 11, gap = 16) => {
    lines.push(textLine(50, y, text, size));
    y -= gap;
  };

  add('QALAM STUDIO', 18, 22);
  add('Invoice / Bukti Pembelian', 12, 24);
  add('Kode pesanan: ' + order.kode, 11, 14);
  add('Tanggal: ' + String(order.created_at || '').slice(0, 19), 11, 14);
  add('Status: ' + order.status, 11, 20);
  add('Penerima: ' + order.nama, 11, 14);
  add('WhatsApp: ' + order.whatsapp, 11, 14);
  if (order.email) add('Email: ' + order.email, 11, 14);
  if (order.alamat) add('Alamat: ' + order.alamat, 11, 14);
  y -= 8;
  add('Rincian:', 12, 18);
  for (const item of items) {
    add(`${item.nama_produk}${item.nama_varian ? ' - ' + item.nama_varian : ''} x${item.jumlah} = ${money(item.subtotal)}`, 10, 13);
  }
  if (order.tipe === 'kelas') {
    add(`${order.class_nama || 'Kelas'} = ${money(order.total)}`, 10, 13);
  }
  y -= 6;
  add('Subtotal: ' + money(order.subtotal), 11, 14);
  if (order.discount) add('Diskon: -' + money(order.discount), 11, 14);
  if (order.ongkir) add('Ongkir: ' + money(order.ongkir), 11, 14);
  add('Total: ' + money(order.total), 12, 20);
  if (settings && settings.bank_name) {
    add('Pembayaran: ' + settings.bank_name + ' ' + (settings.bank_account || '') + ' a.n. ' + (settings.bank_holder || ''), 10, 14);
  }
  add('Terima kasih telah berbelanja di Qalam Studio.', 10, 14);

  const content = lines.join('\n');
  const objects = [];
  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  objects.push('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n');
  objects.push('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');
  objects.push(`5 0 obj\n<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream\nendobj\n`);

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

module.exports = { invoicePdf };
