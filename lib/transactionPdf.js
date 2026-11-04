const PDFDocument = require('pdfkit');
const {
  TRANSACTION_SIGNATURE_BUCKET,
  getTransactionSignatureObjectPath
} = require('./transactionSignature');

const DOC_TYPE_LABELS = new Map([
  ['TUG3_4_PENERIMAAN', 'TUG 3/4 - PENERIMAAN MATERIAL'],
  ['TUG8_MUTASI_KELUAR', 'TUG 8 - MUTASI KELUAR'],
  ['TUG9_PEMAKAIAN', 'TUG 9 - PEMAKAIAN MATERIAL'],
  ['TUG10_RETURN', 'TUG 10 - PENGEMBALIAN MATERIAL']
]);

const TUG9_SIGNATURES = [
  ['approval', 'sig_approval_url', 'Menyetujui', 'Manager Unit'],
  ['warehouse_head', 'sig_warehouse_head_url', 'Kepala Gudang', 'Team Leader Administrasi Logistik'],
  ['inspector', 'sig_inspector_url', 'Pemeriksa', 'Petugas Gudang'],
  ['recipient', 'sig_recipient_url', 'Penerima', 'Unit Pemohon']
];

async function downloadSignature(supabase, reference, transactionId) {
  const objectPath = getTransactionSignatureObjectPath(reference, transactionId);
  if (!objectPath) throw new Error('A required transaction signature is unavailable.');

  const { data, error } = await supabase.storage
    .from(TRANSACTION_SIGNATURE_BUCKET)
    .download(objectPath);
  if (error) throw error;
  return Buffer.from(await data.arrayBuffer());
}

function drawTug9Header(document, transaction, pageNumber) {
  const pageWidth = document.page.width;
  const margin = 28;
  const contentWidth = pageWidth - margin * 2;
  document.fillColor('#006B75').font('Helvetica-Bold').fontSize(12)
    .text('PLN', margin, 20, { width: 68, align: 'center' });
  document.fillColor('#444444').font('Helvetica').fontSize(7)
    .text('NUSA DAYA', margin, 35, { width: 68, align: 'center' });
  document.strokeColor('#006B75').lineWidth(1)
    .rect(margin, 18, 68, 34).stroke();

  document.fillColor('#111111').font('Helvetica-Bold').fontSize(15)
    .text('TUG-9', margin + 82, 20, { width: contentWidth - 164, align: 'center' });
  document.fontSize(9).text('BUKTI PEMAKAIAN MATERIAL', margin + 82, 39, {
    width: contentWidth - 164,
    align: 'center'
  });
  document.font('Helvetica-Bold').fontSize(9)
    .text(transaction.doc_number || 'Nomor diterbitkan saat publikasi', pageWidth - margin - 190, 22, {
      width: 190,
      align: 'right'
    });
  document.font('Helvetica').fontSize(7)
    .text(`Halaman ${pageNumber}`, pageWidth - margin - 190, 39, { width: 190, align: 'right' });

  document.strokeColor('#222222').lineWidth(0.7)
    .moveTo(margin, 60).lineTo(pageWidth - margin, 60).stroke();
  const details = [
    [`Gudang`, transaction.source_warehouse?.name || '-',
      `Unit pemohon`, transaction.operational_units?.unit_name || '-'],
    [`Tanggal pemakaian`, transaction.transaction_date || '-',
      `No. permintaan`, transaction.request_reference || '-'],
    [`Pekerjaan`, transaction.work_name || '-',
      `Fungsi`, transaction.function_name || '-']
  ];
  let y = 67;
  for (const [leftLabel, leftValue, rightLabel, rightValue] of details) {
    document.font('Helvetica-Bold').fontSize(7).text(`${leftLabel}:`, margin, y, { width: 86 });
    document.font('Helvetica').text(leftValue, margin + 86, y, { width: 250 });
    document.font('Helvetica-Bold').text(`${rightLabel}:`, margin + 405, y, { width: 86 });
    document.font('Helvetica').text(rightValue, margin + 491, y, { width: 260 });
    y += 16;
  }
}

function drawTug9TableHeader(document, y) {
  const margin = 28;
  const widths = [30, 48, 48, 240, 100, 100, 100, 120];
  const labels = ['No.', 'Jumlah', 'Satuan', 'Nama / Spesifikasi Material', 'Kode Material', 'No. Permintaan', 'Nilai (Rp.)', 'Keterangan'];
  let x = margin;
  document.font('Helvetica-Bold').fontSize(6.5).fillColor('#111111');
  widths.forEach((width, index) => {
    document.rect(x, y, width, 27).stroke();
    document.text(labels[index], x + 3, y + 8, { width: width - 6, height: 15, align: 'center' });
    x += width;
  });
  return { widths, nextY: y + 27 };
}

function drawTug9ItemRow(document, item, index, y, widths) {
  const margin = 28;
  const rowHeight = 22;
  const material = item.items || {};
  const cells = [
    String(index + 1),
    String(item.quantity ?? '-'),
    material.unit_of_measure || '-',
    material.name || '-',
    material.item_code || '-',
    item.item_reference || '-',
    item.total_price == null ? '-' : Number(item.total_price).toLocaleString('id-ID'),
    item.remarks || item.condition || '-'
  ];
  let x = margin;
  document.font('Helvetica').fontSize(6.5).fillColor('#111111');
  widths.forEach((width, cellIndex) => {
    document.rect(x, y, width, rowHeight).stroke();
    document.text(cells[cellIndex], x + 3, y + 5, {
      width: width - 6,
      height: rowHeight - 8,
      align: cellIndex < 3 || cellIndex === 6 ? 'center' : 'left',
      ellipsis: true
    });
    x += width;
  });
  return y + rowHeight;
}

async function createTug9OfficialPdfBuffer(supabase, transaction) {
  const auditEvents = [...(transaction.transaction_audit_events || [])]
    .filter(event => event.event_type === 'SIGNED')
    .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)));
  const signatures = await Promise.all(TUG9_SIGNATURES.map(async ([stage, column, role, title]) => {
    const auditEvent = auditEvents.find(event => event.reason === stage);
    return {
      role,
      title,
      actorName: auditEvent?.actor?.full_name || '-',
      signedAt: auditEvent?.created_at || '-',
      image: await downloadSignature(supabase, transaction[column], transaction.id)
    };
  }));

  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 0 });
    const chunks = [];
    document.on('data', chunk => chunks.push(chunk));
    document.on('error', reject);
    document.on('end', () => resolve(Buffer.concat(chunks)));

    let pageNumber = 1;
    drawTug9Header(document, transaction, pageNumber);
    let { widths, nextY } = drawTug9TableHeader(document, 119);
    const items = [...(transaction.transaction_items || [])]
      .sort((left, right) => (left.item_index || 0) - (right.item_index || 0));
    const rows = items.length ? items : [{}];
    for (const [index, item] of rows.entries()) {
      if (nextY + 22 > document.page.height - 155) {
        document.addPage({ size: 'A4', layout: 'landscape', margin: 0 });
        pageNumber += 1;
        drawTug9Header(document, transaction, pageNumber);
        ({ widths, nextY } = drawTug9TableHeader(document, 119));
      }
      nextY = drawTug9ItemRow(document, item, index, nextY, widths);
    }

    const pageWidth = document.page.width;
    const margin = 28;
    const contentWidth = pageWidth - margin * 2;
    const signatureTop = document.page.height - 145;
    if (nextY > signatureTop - 8) {
      document.addPage({ size: 'A4', layout: 'landscape', margin: 0 });
      pageNumber += 1;
      drawTug9Header(document, transaction, pageNumber);
    }
    const signatureY = document.page.height - 145;
    const columnWidth = contentWidth / signatures.length;
    signatures.forEach((signature, index) => {
      const x = margin + index * columnWidth;
      const centerX = x + columnWidth / 2;
      document.font('Helvetica-Bold').fontSize(7).fillColor('#111111')
        .text(signature.role, x + 3, signatureY, { width: columnWidth - 6, align: 'center' });
      document.font('Helvetica').fontSize(6)
        .text(signature.title, x + 3, signatureY + 11, { width: columnWidth - 6, align: 'center' });
      document.image(signature.image, centerX - 48, signatureY + 25, { fit: [96, 46], align: 'center', valign: 'center' });
      document.strokeColor('#666666').lineWidth(0.5)
        .moveTo(x + 16, signatureY + 76).lineTo(x + columnWidth - 16, signatureY + 76).stroke();
      document.font('Helvetica-Bold').fontSize(6.5)
        .text(signature.actorName, x + 4, signatureY + 80, { width: columnWidth - 8, align: 'center', ellipsis: true });
      document.font('Helvetica').fontSize(5.5)
        .text(signature.signedAt === '-' ? '' : signature.signedAt, x + 4, signatureY + 91, {
          width: columnWidth - 8,
          align: 'center'
        });
    });
    document.font('Helvetica').fontSize(6).fillColor('#555555')
      .text('Dokumen resmi LetsGo • Tanda tangan digital tercatat sesuai tahapan workflow TUG 9.', margin, document.page.height - 20, {
        width: contentWidth,
        align: 'center'
      });
    document.end();
  });
}

async function createTransactionPdfBuffer(supabase, transaction) {
  if (transaction.doc_type === 'TUG9_PEMAKAIAN' &&
      Number(transaction.tug9_workflow_version) === 2) {
    return createTug9OfficialPdfBuffer(supabase, transaction);
  }

  const signatureEntries = [
    ['inspector', 'Pemeriksa', transaction.sig_inspector_url],
    ['recipient', 'Penerima', transaction.sig_recipient_url],
    ['verification', 'Verifikasi', transaction.sig_verification_url],
    ['approval', 'Approval', transaction.sig_approval_url]
  ];
  const signatures = await Promise.all(signatureEntries.map(async ([stage, label, reference]) => {
    const auditEvent = transaction.transaction_audit_events?.find(event =>
      event.event_type === 'SIGNED' && event.reason === stage
    );
    return {
      label,
      actorName: auditEvent?.actor?.full_name || '-',
      signedAt: auditEvent?.created_at || '-',
      image: await downloadSignature(supabase, reference, transaction.id)
    };
  }));

  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true });
    const chunks = [];
    document.on('data', chunk => chunks.push(chunk));
    document.on('error', reject);
    document.on('end', () => resolve(Buffer.concat(chunks)));

    document.font('Helvetica-Bold').fontSize(16)
      .text(DOC_TYPE_LABELS.get(transaction.doc_type) || transaction.doc_type, { align: 'center' });
    document.moveDown(0.5);
    document.font('Helvetica').fontSize(10)
      .text(`Nomor: ${transaction.doc_number}`)
      .text(`Tanggal: ${transaction.transaction_date || '-'}`)
      .text(`Gudang asal: ${transaction.source_warehouse?.name || '-'}`)
      .text(`Gudang tujuan: ${transaction.target_warehouse?.name || '-'}`)
      .text(`Unit kerja: ${transaction.operational_units?.unit_name || '-'}`)
      .text(`Pekerjaan: ${transaction.work_name || '-'}`)
      .text(`Fungsi: ${transaction.function_name || '-'}`)
      .text(`Diserahkan oleh: ${transaction.handed_over_by || '-'}`)
      .text(`Pemeriksa: ${transaction.inspector_name || '-'}`)
      .text(`Penerima: ${transaction.recipient_name || '-'}`);
    document.moveDown();

    document.font('Helvetica-Bold').text('Rincian Barang');
    document.moveDown(0.25);
    for (const [index, item] of (transaction.transaction_items || []).entries()) {
      if (document.y > 690) document.addPage();
      const material = item.items || {};
      document.font('Helvetica-Bold').text(`${index + 1}. ${material.name || 'Barang'}`);
      document.font('Helvetica').text(
        `Kode: ${material.item_code || '-'} | Jumlah: ${item.quantity} ${material.unit_of_measure || ''} | Kondisi: ${item.condition || '-'}`
      );
      if (item.remarks) document.text(`Catatan: ${item.remarks}`);
      document.moveDown(0.35);
    }

    if (document.y > 610) document.addPage();
    document.moveDown();
    document.font('Helvetica-Bold').text('Tanda Tangan');
    document.moveDown(0.4);
    const startX = document.x;
    const columnWidth = 245;
    const imageWidth = 100;
    for (const [index, signature] of signatures.entries()) {
      if (index === 2) {
        document.addPage();
      }
      const column = index % 2;
      const row = Math.floor(index / 2);
      const x = startX + column * columnWidth;
      const y = document.y + row * 108;
      document.font('Helvetica').fontSize(9).text(signature.label, x, y);
      document.fontSize(7).text(`Oleh: ${signature.actorName} | ${signature.signedAt}`, x, y + 11, { width: columnWidth - 12 });
      document.image(signature.image, x, y + 28, { fit: [imageWidth, 44] });
    }

    document.end();
  });
}

module.exports = { createTransactionPdfBuffer };
