const test = require('node:test');
const assert = require('node:assert/strict');
const { createTransactionPdfBuffer } = require('../lib/transactionPdf');

const transactionId = 'c0a80123-4567-489a-8abc-1234567890ab';
const signaturePng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lXcAAAAASUVORK5CYII=',
  'base64'
);

test('final transaction PDF contains a PDF document and embeds all private signatures', async () => {
  const downloads = [];
  const supabase = {
    storage: {
      from(bucket) {
        return {
          async download(path) {
            downloads.push({ bucket, path });
            return { data: new Blob([signaturePng]), error: null };
          }
        };
      }
    }
  };
  const transaction = {
    id: transactionId,
    doc_number: 'TUG9-2026-00001',
    doc_type: 'TUG9_PEMAKAIAN',
    transaction_date: '2026-11-02',
    recipient_name: 'Penerima Uji',
    inspector_name: 'Pemeriksa Uji',
    transaction_items: []
  };
  for (const stage of ['inspector', 'recipient', 'verification', 'approval']) {
    transaction[`sig_${stage === 'verification' ? 'verification' : stage === 'approval' ? 'approval' : stage}_url`] =
      `storage://transaction-signatures/${transactionId}/${stage}-test.png`;
  }

  const pdf = await createTransactionPdfBuffer(supabase, transaction);
  assert.equal(pdf.subarray(0, 4).toString('ascii'), '%PDF');
  assert.equal(downloads.length, 4);
  assert.ok(downloads.every(entry => entry.bucket === 'transaction-signatures'));
});

test('TUG 9 v2 PDF renders the ordered official landscape form with all four signatures', async () => {
  const downloads = [];
  const supabase = {
    storage: {
      from(bucket) {
        return {
          async download(path) {
            downloads.push({ bucket, path });
            return { data: new Blob([signaturePng]), error: null };
          }
        };
      }
    }
  };
  const transaction = {
    id: transactionId,
    doc_number: 'TUG9-2026-00002',
    doc_type: 'TUG9_PEMAKAIAN',
    tug9_workflow_version: 2,
    tug9_workflow_stage: 'ready',
    transaction_date: '2026-11-02',
    request_reference: 'REQ-2026-18',
    source_warehouse: { name: 'Gudang Banjarmasin' },
    operational_units: { unit_name: 'Unit Layanan Banjarmasin' },
    transaction_items: [{
      item_index: 1,
      quantity: 2,
      unit_price: 1500,
      total_price: 3000,
      condition: 'BAIK',
      remarks: 'Uji',
      items: { item_code: 'M-01', name: 'Material uji', unit_of_measure: 'pcs' }
    }],
    transaction_audit_events: []
  };
  for (const [stage, column] of [
    ['approval', 'sig_approval_url'],
    ['warehouse_head', 'sig_warehouse_head_url'],
    ['inspector', 'sig_inspector_url'],
    ['recipient', 'sig_recipient_url']
  ]) {
    transaction[column] = `storage://transaction-signatures/${transactionId}/${stage}-test.png`;
    transaction.transaction_audit_events.push({
      event_type: 'SIGNED',
      reason: stage,
      created_at: `2026-11-02T0${downloads.length}:00:00Z`,
      actor: { full_name: `${stage} signer` }
    });
  }

  const pdf = await createTransactionPdfBuffer(supabase, transaction);
  assert.equal(pdf.subarray(0, 4).toString('ascii'), '%PDF');
  assert.ok(pdf.includes(Buffer.from('/MediaBox [0 0 841.89 595.28]')));
  assert.equal(downloads.length, 4);
  assert.deepEqual(downloads.map(entry => entry.path.split('/').pop().split('-')[0]), [
    'approval',
    'warehouse_head',
    'inspector',
    'recipient'
  ]);
});
