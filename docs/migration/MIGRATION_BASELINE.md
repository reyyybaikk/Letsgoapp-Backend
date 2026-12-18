# LetsGo migration baseline and evidence

Status: inventory based on the owner-confirmed workbook snapshot and the
legacy Apps Script source copied under `C:\Users\USER\Desktop\letsgoweb`.
This document records evidence, not an assertion that the workbook is the
live production spreadsheet. The owner identified `Lets Go (Monitoring) 2026.xlsx`
as the official migration baseline on 2026-11-13.

## Evidence sources and limitations

| Source | What it establishes | What it does not establish |
|---|---|---|
| 16 `.gs` and 15 `.html` files in the legacy snapshot | Client/server function names, sheet names referenced in code, visible workflow steps, integration URLs/operations, and some validation logic. | Apps Script deployment identity/access, active installed triggers, live permissions, or that every function runs in production. |
| `Lets Go (Monitoring) 2026.xlsx` | A 32-tab workbook snapshot, header labels and formula cells present in that snapshot. | Whether formulas are current/correct, their business meaning, named ranges, protected ranges, hidden configuration, Apps Script-bound context, or whether the workbook remains live after export. |
| Owner-provided Google template spreadsheet IDs (exported 2026-11-16) and TUG8 example PDF | The exported workbook sheet names, document titles, visible fields, and signature captions recorded below; the supplied TUG8 example shows a completed TUG8 document and its visible signer captions. | Whether a spreadsheet ID is the deployed template, whether a single example proves the complete workflow, signer authority, or whether the export includes all live script behavior. The owner confirmed the provided XLSX is the TUG-9 source and authorized deriving the TUG-8 header from it. |
| `backend-go/internal/model`, handlers, migrations | Current Go table/column/RPC assumptions and implemented HTTP handlers. | The complete deployed PostgreSQL schema or whether all required RPCs exist in the target database. |
| `erd.svg`, `usecase diagram.svg`, audit and fix reports | Logical proposals and recorded findings. | Enforced production schema, policies, or independently reproduced test results. |

No ETL or production database connection is performed by this inventory.
Workbook formula cells were observed in the unit stock tabs, stock opname,
`Alat Kerja & APD`, `Kontrak Distribusi`, `Rekap Pengeluaran BJM`, and
`Database Barang`. Formula semantics are deliberately not inferred.

## Owner-provided document template sources

The following IDs were supplied by the owner and exported as XLSX on
2026-11-16. The SHA-256 values identify the downloaded snapshots, not the
mutable Google Drive files. They should be recomputed at implementation and
ETL time if the owner updates a source template.

| Intended form | Source spreadsheet | Exported sheet/title and observed signature area | Export SHA-256 |
|---|---|---|---|
| TUG3 | [1yPNdfmVxRSFonUBD8NskogMBwkyOiB0bq8pdWz9Pplg](https://docs.google.com/spreadsheets/d/1yPNdfmVxRSFonUBD8NskogMBwkyOiB0bq8pdWz9Pplg/edit) | Sheet `TUG-3`; footer captions `Menyetujui`, `Kepala Gudang`, `Pemeriksa`. | `76FE056EA97B3287EFC5527F99A77953A7877F16A4DF1D18B709A270493B3F55` |
| TUG4 | [1HEmlJK2EDAHxbpS8DAZO2-gWJ-THXGOX9oCmRD0DWMg](https://docs.google.com/spreadsheets/d/1HEmlJK2EDAHxbpS8DAZO2-gWJ-THXGOX9oCmRD0DWMg/edit) | Sheet `TUG-4`; five roster rows with `Nama`, `Jabatan`, `Tanda Tangan`, plus a footer caption `PT PLN Services Kalimantan 2` and manager name `Andrian Hadi Pramono`. | `DC90DA53282BC01458DECD7AC6189672F8FA673A0D76E79212DB8478EE8C9627` |
| TUG9 source reused for TUG8 header | [1zrPZOdRUWdq4nYo2_MWtjpxgpfIpYayhVXop6FbROCE](https://docs.google.com/spreadsheets/d/1zrPZOdRUWdq4nYo2_MWtjpxgpfIpYayhVXop6FbROCE/edit) | Exports sheet `TUG-9` titled `FORM PEMAKAIAN (TUG-9)`. The owner confirmed this is the TUG-9 source and approved using its XLSX layout with a TUG-8 title/header derived from the supplied TUG8 PDF. | `23F90F500AC1D64690612ECEBA8A24027E4898DA0622D09A1F2E110F3A440FF5` |
| TUG10 | [1A196yy6b3fdV2gOV3ubMlIvvTvxQ9d_0CpMABcwMzaA](https://docs.google.com/spreadsheets/d/1A196yy6b3fdV2gOV3ubMlIvvTvxQ9d_0CpMABcwMzaA/edit) | Sheet `TUG-10`; footer captions `Menyetujui`, `Kepala Gudang`, `Pemeriksa`. | `A11A7625A2F2E36299748DE7C5F90C66BD6A5B9600D6D432522735B60933F647` |

The owner also supplied the completed local example
`TUG8 002  - Jumat, 2 Januari 2026.pdf` (SHA-256
`CE62DCA62DC766032719CD060F54B014CB915E99D673B3CC4CD90228B6EC794B`).
Its visible title is `DAFTAR PENGELUARAN (MUTASI) BARANG-BARANG` and its
signature captions are `Menyetujui` / `Manager Unit Layanan Banjarmasin`,
`Kepala Gudang` / `Team Leader Administrasi Logistik`, `Diperiksa Oleh` /
`Petugas Gudang`, and `Penerima`. This is evidence of one completed document's
layout and captions, not proof that each caption is a mandatory approval stage
or that the named position-holder is authorized by policy. The PDF remains at
the owner's Downloads path and was not copied into the repository.

These are field/layout observations only. Captions and prefilled job titles do
not prove who is authorized to sign, the order in which approvals occur, or
whether a signature is mandatory in every case. The supplied TUG8 ID must be
treated as the TUG-9 base, not as a TUG-8 workbook. The owner authorized a
TUG-8 derived XLSX output with the visible TUG-8 title and header labels;
the source workbook itself remains unchanged. The owner later clarified that
the source XLSX signer block and captions must remain unchanged. For new TUG-8
v2 documents, actual signers and per-signer QR codes are placed in the
matching source-template slots; the prefilled source name is not treated as a
TUG-8 signer. TUG-8 header data remains separate from the source signer block.
The owner later confirmed that only username `sofyan.hartopo` may sign the
TUG-8 `warehouse_head` stage, and that this account must retain an active
`pic_gudang` role and source-warehouse scope through primary warehouse,
active source assignment, or active global PIC assignment.

## Feature mapping: legacy to target

| Legacy function/workflow | Evidence in legacy source | Target Android/API/database mapping | Migration status / required verification |
|---|---|---|---|
| Login and session | `code.gs:350-375` reads `User Manager`; `js.html:11-77` stores session in browser `localStorage`. | Android auth/session; API identity, role, permission and warehouse scope; `users`, `roles`, `permissions`, `user_warehouse_scopes`. | Authentication exists in Go, but legacy user mapping, password reset/SSO, deployment policy and endpoint-by-endpoint authorization require verification. Never import sheet passwords as active hashes. |
| Dashboard, map, monitoring | `DashboardGS.gs`; `MonitoringGS.gs`; `Database Tikor`; unit stock sheets. | Dashboard/monitoring APIs; Android dashboard/map; `warehouses`, `warehouse_locations`, `stock_balances`, transactions and items. | Some Android summary/monitoring APIs exist. Validate map parity and dashboard calculations against the workbook; no formula meaning assumed. |
| Inventory and reorder point | Unit sheet headers include `Stock Awal`, `Penerimaan`, `Pengeluaran`, `Ke Unit Lain`, `Stock Akhir`, `Stock Fisik`, `Selisih`, average usage, safety stock, procurement request and price. `Rata2Pemakaian.gs`; `MonitoringGS.gs`. | Inventory API/UI; `stock_movements` as source of truth; optional `stock_balances` projection; explicit ROP calculation after formula review. | Android/API screens exist; exact formula and historical balance reconciliation remain open. |
| TUG5 request and SCM import | `CopyData.gs:88-194` imports/deduplicates external TUG5; `KontrakSCM.gs` accepts a POST and replaces allowed target sheet contents. | TUG5 Android/API; integration job/outbox and idempotency; `transactions`, `transaction_items`, `integration_jobs`. | Android TUG5 entry exists. External import authentication, field mapping, replay and status tracking are not proven in current Go backend. |
| TUG3/4 reception | `InputPenerimaan.gs`; `PDF&KirimWaTUG3&4.gs`; `TUG3&4` and `TUG4` tabs. | Reception workflow/API; approvals, attachments, generated documents, stock ledger. | Go has shared transaction workflow and PDF support, but full parity and exact receipt posting point require owner confirmation. |
| TUG8 transfer | `TransferAntarGudangGS.gs`; `pdf&kirimwatug8.gs`; `TUG8`/`TUG81` tabs; completed sample PDF listed above. | Transfer UI/API; two linked stock movement legs in one database transaction; approvals/documents. | Go renders TUG8 from the owner-confirmed TUG9 XLSX template, changing only the visible TUG-8 header while preserving sheet/layout/signature blocks and filling the template data/signature slots. Digital signer sequence is designated source PIC (`sofyan.hartopo`, also requiring active PIC role and source scope) → source-scoped inspector → destination PIC as receiving signer → destination manager. `recipient_name` remains a text field, not signer identity. Migrations 009/010/011/012 are additive; existing rows retain their legacy stage order. TUG-8 v2 publication uses its four ordered signers and does not require the legacy verification signature. Workflow changes are not deployed or reconciled against production role assignments. |
| TUG9 usage | `InputPemakaianGS.gs`; `Pdf&kirimwatug9.gs`; `TUG9`/`Pemakaian` tabs. | Usage UI/API/workflow; approval/signature records; stock movements; PDF verification. | Most complete Android workflow. Target approval sequence and stock-negative policy still require confirmation. |
| TUG10 return | `InputPengembalianGS.gs`; `pdf&kirimwatug10.gs`; `TUG10`/`Return` tabs. | Return UI/API; item condition, approvals, stock movement and documents. | Screen/API exist. `Return` report columns differ from the TUG10 input tab; exact mapping and stock effect need verification. |
| Master data | `Database Barang`, `Database Unit`, `Database Mitra`, `Database KR`, `Database SPK`, `Database Manager`, `Database PIC Gudang`, `Database Pemeriksa`, `Kontrak Distribusi`, `Database Tikor`. | Master APIs/UI; `items`, `units`, `vendors`, `contracts`, `warehouse_officers`, user-role/scope associations. | Some read/create endpoints and screens exist. Full master CRUD and management parity are not evidenced. |
| Stock opname | `code.gs:381-556`; `Stok Opname` tab; browser upload in `index.html`/`js.html`. | Opname API/UI; `stock_opnames`, `stock_opname_items`, approved adjustment movements and audit. | Submit and list APIs exist. Workbook's dated columns are not proof of the opname calculation or adjustment policy. |
| Photo and signatures | Transaction tabs include photo/TTD columns; Supabase upload in `code.gs`, input modules and external TTD page. | Private object storage, `attachments`, `approvals`; signed URLs. | Go upload endpoints exist, but local `/uploads` is static and is not private object storage. External signature must be a one-use, expiring server-validated token. |
| PDF, QR, WhatsApp | `PDF&KirimWaTUG3&4.gs`, `pdf&kirimwatug8.gs`, `Pdf&kirimwatug9.gs`, `pdf&kirimwatug10.gs`, `QrCode.gs`. | Document generation worker, private document objects, verification API, notification outbox. | Go PDF and document verification exist. WhatsApp worker and parity for every document type are not evidenced. |
| Triggers and recovery | `Trigger.gs` runs minute-gated functions; `CopyData.gs` synchronizes reports; PDF jobs update links/statuses. | Separate workers, durable `integration_jobs`, retries, dead-letter and replay, audit. | Go worker/queue and scheduled integration replacement not found. Some legacy trigger references are missing or not invoked; provider success is not consistently checked. |

## Workbook tabs and observed header groups

The following are exact tab names observed in the owner-confirmed snapshot.
Header spelling may vary among tabs and is preserved as source data during
initial import.

| Tab(s) | Observed columns / role |
|---|---|
| `PT PLN Services Kalimantan 2`; `Unit Layanan Banjarmasin`; `Unit Layanan Barabai`; `Unit Layanan Kuala Kapuas`; `Unit Layanan Palangka Raya`; `Unit Layanan Pangkalan Bun` | Stock report fields: `Jenis`, `Item No`, `Item Description`, `Satuan`, `Stock Awal`, `Penerimaan`, `Pengeluaran`, `Ke Unit Lain`, `Stock Akhir`, `Stock Fisik`, `Selisih`, average monthly usage, safety stock, procurement request, price. Some tabs also show monthly columns and contract-need fields. |
| `TUG3&4` | `NoTUG4`, received warehouse/date, vendor, contract, work/function, inspector, item/name/code/UOM/quantity/price/total/condition, photos, inspector/committee/approval signatures, TUG3/TUG4 PDF URLs, process and WA statuses. |
| `TUG4` | Denormalized header with up to five item groups (`Nama Barang1..`, `No Item1..`, quantity and condition fields) plus signature/document fields. |
| `Penerimaan` | TUG4 grouped reporting rows, item/quantity/price/total, period, photo and PDF URLs. |
| `TUG8` | Transfer header, source/destination, reference, work/function, sender/recipient, item/quantity/total, role/title, four TTD columns, status, photo, PDF and WA status. |
| `TUG81` | TUG8 denormalized groups with up to five item groups and header fields. |
| `TransferMutasi` | TUG8 report fields, item/quantity/condition, unit price/total, period, photo and PDF. |
| `TUG9` | Usage header, source/destination, reference, work/function, sender/recipient, item/quantity/total/condition, manager/title, four TTD columns, status, photo, PDF and WA status. |
| `Pemakaian` | TUG9 reporting rows with item/quantity/condition/price/total, period, photo and PDF. |
| `TUG10` | Return header, receiving warehouse/date, unit/function/work, inspector, item/quantity/condition, manager/title, inspector/warehouse-head/approval TTD, photo/PDF and process/WA status. |
| `Return` | Report fields use a different receipt/vendor/contract layout and TUG3/TUG10 PDF labels; mapping to `TUG10` requires owner review. |
| `Permintaan` | TUG5 request number, warehouse/name/date/unit/phone/work, item/quantity/condition/price/total/period/PDF. |
| `Stok Opname` | Item identity columns followed by many dated warehouse/opname columns in this snapshot. These do not alone define an opname event schema. |
| `Alat Kerja & APD` | Date, unit, team/fleet, item, quantity/condition, recipient, photo and PDF. |
| `Kontrak Distribusi` | Category/item/lifetime and quota-like columns by work/team; formula and quota meanings require validation. |
| `Database KR`; `Database SPK` | Contract/SPK number, area/unit, vendor, division/category, dates, status/payment, item, quantity, unit/total price and need. |
| `Database Unit` | Warehouse, unit, work and function. |
| `Database Manager` | Warehouse, work, approver name/title and phone. |
| `Database PIC Gudang` | Warehouse, phone, PIC and WhatsApp group. |
| `Database Pemeriksa` | Warehouse, function, role, title, inspector and phone. |
| `Database Mitra` | Vendor/partner name in the first column; remaining header cells are blank in the snapshot. |
| `Database Tikor` | Unit, warehouse/unit and coordinate. |
| `Database Barang` | Type, item number, description, UOM, unit price, URL and QR code. |
| `Daftar Harga Barang` | Item number/description, stock, barcode, group, manufacturer, UOM and evaluation/purchase prices. |
| `Rekap Pengeluaran BJM` | Header row is not a usable field header in the snapshot; requires explicit mapping. |

## Approval evidence; not a complete role policy

The legacy PDF eligibility checks establish field/column expectations, not the
identity or authority of each signer:

| Document | Fields required by PDF batch code |
|---|---|
| TUG3/4 | `TTD Pemeriksa`, `Anggota1` through `Anggota5`, and `Approval` (the PDF code skips a column if it is absent). |
| TUG8 | `TTD Pemeriksa`, `TTD Penerima`, `TTD Verifikasi`, and `TTD Approval`. |
| TUG9 | `TTD Pemeriksa`, `TTD Penerima`, `TTD Verifikasi`, and `TTD Approval`. |
| TUG10 | `TTD Pemeriksa`, `TTD Kepala Gudang`, and `TTD Approval`. |

The owner-provided templates and TUG8 example add visible role captions, but
do not by themselves establish authorization or workflow order. The TUG3 and
TUG10 templates each show `Menyetujui`, `Kepala Gudang`, and `Pemeriksa`; the
TUG4 template shows a five-person roster and a `Manager Unit Pelaksana
Kalimantan 2` footer; the completed TUG8 example shows manager approval,
warehouse head, warehouse officer review, and recipient captions. The owner
confirmed that the supplied XLSX is the TUG-9 source and authorized deriving a
TUG-8 header from its layout. The derived renderer changes the visible form
title, document number, source/destination labels, inspector caption and
document-verification line without altering the source XLSX.

The owner explicitly approved using the TUG9 version-2 sequence for new TUG8
transactions: warehouse head, inspector, recipient, then manager approval. Only
the case-insensitive username `sofyan.hartopo` may sign `warehouse_head`; this
identity restriction does not waive the active `pic_gudang` role or
source-warehouse scope requirement (primary warehouse, active source
assignment, or active global PIC assignment). TUG-9 access is unchanged.
Each digital confirmation is tied to an authenticated actor and signed
timestamp in the audit trail. New version-2 transactions also embed a QR beside
each signer block. Existing rows keep their legacy stage order; the Android
screen uses digital confirmation, while the signature-upload endpoint remains
available for compatibility. The migration and real warehouse/role
assignments must be verified in staging before production use; this approval
does not authorize cutover or alter existing documents.

## Migration exception rules

1. Keep the source workbook and Apps Script unchanged and available for rollback.
2. Use generated UUIDs as target primary keys. Do not use sheet row numbers as identifiers.
3. Keep the original document number as an immutable source reference. Never renumber an issued or referenced document.
4. Preserve raw source values and formula text/value snapshots where export permits; do not silently evaluate, reinterpret, round, or normalize them.
5. Quarantine ambiguous keys, duplicate numbers, unparseable dates/numbers, missing master references, and inconsistent multi-item headers. Emit a row-level exception with tab, source key, field, raw value and reason.
6. Do not make a plaintext password into an active credential. Require reset/SSO before activation.
7. No inventory migration is accepted until per-warehouse/item balances can be reconciled to source and transaction history; any discrepancy remains an explicit exception.

## Open decisions and prerequisites

| Decision / prerequisite | Current state |
|---|---|
| Spreadsheet baseline | Owner-confirmed snapshot `Lets Go (Monitoring) 2026.xlsx`; snapshot should be checksummed at each ETL run because the workspace copy has changed during review. |
| Meaning of stock formulas, monthly usage, ROP and contract quota | Not confirmed. |
| Negative stock rule | Not confirmed; no nonnegative balance constraint or rejection behavior is activated in the target schema. |
| Stock posting lifecycle point by transaction type | Not confirmed. Existing trigger is evidence of current Go behavior, not owner approval. |
| Cancellation after stock posting | Owner selected reversing ledger movements while retaining original transaction. Exact reversal document/status requirements still need sign-off. |
| Approver authority/role matrix | TUG-8 v2 signer sequence and the designated `sofyan.hartopo` account for the `warehouse_head` stage are owner-confirmed; other document types and detailed mandatory-stage policies remain unverified. |
| Document number scope and format | Unresolved; issued values remain immutable. Proposed uniqueness is per document type and number in the target store. |
| Deployment, triggers, external SCM, Drive, Supabase and WhatsApp permissions/config | Not available for direct verification. |
| Full PostgreSQL schema/RPC inventory | Not available. Current migrations patch an existing `public` schema; many RPCs called by Go are not defined in the checked-in migrations. |
| PostgreSQL migration execution | No database connection or PostgreSQL CLI was available during this work. The isolated `letsgo_v2` migration remains unexecuted and requires disposable staging validation before any deployment. |
| Password migration | Plaintext values are not accepted as active Go credentials. Identify affected accounts and complete a verified reset/SSO enrollment before activating them; do not bulk-import their values into `password_hash`. |

