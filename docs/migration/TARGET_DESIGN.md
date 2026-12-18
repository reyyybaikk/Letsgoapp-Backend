# LetsGo target design, data dictionary and rollout decisions

Status: proposed target design for review. The normalized model is implemented
as an additive, isolated PostgreSQL schema in `backend-go/migrations/008_...`.
It is not yet wired to production handlers or backfilled from Sheets.

## Target architecture

```mermaid
flowchart LR
  Android[Android Kotlin / Compose]
  API[Go HTTP API<br/>handler -> service -> repository]
  Worker[Go workers<br/>integration / documents / notifications]
  DB[(PostgreSQL<br/>legacy public + isolated letsgo_v2)]
  Store[(Private object storage)]
  SCM[External SCM / TUG5]
  WA[WhatsApp provider]
  Approval[Responsive approval web page]

  Android -->|OpenAPI HTTPS + JWT| API
  API --> DB
  API --> Store
  Worker --> DB
  Worker --> Store
  Worker --> SCM
  Worker --> WA
  Approval -->|one-use scoped token| API
  API -.->|signed URL| Android
```

Android should use typed API DTOs generated or validated against the checked-in
OpenAPI contract. Composables should call ViewModels; ViewModels call use cases,
which depend on repositories. Go handlers should bind/authenticate, services
should enforce workflow/domain rules, repositories should perform DB work.
Scheduled work belongs in separate durable workers. Offline-first is not
assumed; evaluate network, draft persistence, and conflict trade-offs separately
before adding local sync.

## ERD (proposed normalized target)

```mermaid
erDiagram
  roles ||--o{ role_permissions : grants
  permissions ||--o{ role_permissions : assigned
  users ||--o{ user_roles : has
  roles ||--o{ user_roles : assigned
  users ||--o{ user_warehouse_scopes : scoped
  warehouses ||--o{ user_warehouse_scopes : allows
  warehouses ||--o{ units : contains
  vendors ||--o{ contracts : supplies
  contracts ||--o{ contract_items : includes
  items ||--o{ contract_items : referenced
  warehouses ||--o{ transactions : source
  warehouses ||--o{ transactions : destination
  units ||--o{ transactions : target
  users ||--o{ transactions : creates
  contracts ||--o{ transactions : basis
  vendors ||--o{ transactions : partner
  transactions ||--|{ transaction_items : contains
  items ||--o{ transaction_items : referenced
  transactions ||--o{ approvals : requires
  users ||--o{ approvals : acts
  transactions ||--o{ attachments : has
  transactions ||--o{ generated_documents : publishes
  warehouses ||--o{ stock_movements : location
  items ||--o{ stock_movements : changes
  transactions ||--o{ stock_movements : source
  transaction_items ||--o{ stock_movements : source_line
  warehouses ||--o{ stock_balances : balance
  items ||--o{ stock_balances : balance
  users ||--o{ audit_logs : acts
  transactions ||--o{ audit_logs : audited
  idempotency_keys ||--o{ integration_jobs : protects
```

`stock_balances` is a rebuildable read projection; `stock_movements` is the
ledger. A transfer is represented by linked negative and positive movements,
written in one DB transaction. A posted transaction cancellation is intended
to create compensating movement rows and retain the original record; this
requires the already-recorded owner decision to be refined into status/API
rules before enabling the write path.

## Key and lifecycle policies

| Concern | Target policy |
|---|---|
| Primary keys | UUID generated independently of spreadsheet position. A source tab/legacy row key is retained only as migration provenance, never as the primary key. |
| Document number | Nullable before issue; immutable after issue. Target uniqueness is `(doc_type, doc_number)` for non-null issued values. The format, year scope, allocation point, and sequence policy remain a business decision. |
| Delete/cancel | Do not hard-delete an issued/referenced transaction. Draft cleanup may be separately authorized; posted records are cancelled through an audited reversal/correction path. Foreign keys use `RESTRICT` for issued business records. |
| Approval | Store stage, required role, actor, decision, token hash, expiry and consumption time. Raw bearer token is never stored. Tokens are transaction- and role-scoped, one-use and expiring. |
| Files | Store private object key, checksum, MIME, byte size and uploader; do not persist public object URLs as access control. Signed links are short-lived. |
| Audit/retention | Append-only audit and stock movement records. Retention duration, legal hold and deletion/anonymization rules require owner/legal approval; no TTL cleanup is enabled by the schema migration. |
| Passwords | Plaintext source values are not migrated as active passwords. Accounts remain inactive/unusable until reset or SSO enrollment is confirmed. |
| Stock balance | No `quantity >= 0` constraint is enabled until the owner confirms the no-negative-stock rule and exceptions. Movement rows are never silently edited/deleted; corrections use compensating rows. |

## Data dictionary (high-level)

All target tables live in `letsgo_v2`; exact SQL is authoritative for types and
constraints. Timestamps are `timestamptz` in UTC. The schema deliberately
keeps unresolved business values as text or nullable fields rather than
inventing a closed policy.

| Table | Primary key | Important columns and relationships | Unique/check/retention notes |
|---|---|---|---|
| `roles`, `permissions`, `role_permissions` | UUID / composite | Role key/name; permission key; many-to-many grants. | Unique role/permission keys; no implicit privilege from client payload. |
| `users`, `user_roles`, `user_warehouse_scopes` | UUID / composite | Username, nullable password hash, active flag; many-to-many role and warehouse scopes. | Case-insensitive unique username. No plaintext password column. Scope assignment is server-managed. |
| `warehouses`, `units` | UUID | Warehouse code/name/type/parent/active; unit's warehouse and source label/name. | Warehouse code unique. Unit business uniqueness is unresolved; retain source identifiers. |
| `items`, `item_categories` | UUID | Item code/name/UOM/category, barcode, standard/evaluation/purchase price, active. | Unique item code; monetary precision explicit; no inferred item-number parsing. |
| `vendors`, `contracts`, `contract_items` | UUID | Vendor details; contract number/type/area/dates/status/payment; contract item, quantity, price and need. | Contract number unique within contract type in target. Source KR/SPK may be split or unified only after mapping review. |
| `transactions` | UUID | Type, permanent number, status/date, source/target warehouse, target unit, vendor/contract, creator, legacy source reference, cancellation reference/reason. | Unique `(doc_type, doc_number)` when number exists; status check is generic lifecycle, not a per-TUG approval policy. |
| `transaction_items` | UUID | Transaction, item, ordinal, positive quantity, price, condition/remarks. | Unique transaction/ordinal. Quantity > 0 for new target writes; legacy invalid values are quarantined. |
| `approvals` | UUID | Transaction, stage, required role, approver, decision, token hash, issue/expiry/used timestamps. | Unique token hash; no plaintext token. Approval matrix is configured from approved TUG template mapping, not inferred from field labels alone. |
| `attachments` | UUID | Transaction/item, private object key, kind, content type, size, hash, uploader. | Unique object key; positive size; access default private. |
| `generated_documents` | UUID | Transaction/version/type/number snapshot/object key/hash/status/issuer/time. | Unique transaction/version; retain published versions and revocation evidence. |
| `stock_movements` | UUID | Warehouse/item, signed delta, movement type, transaction/item source, reversal link, idempotency key, actor/time. | Non-zero delta; reversal is a new row; no negative balance constraint until policy approval. |
| `stock_balances` | `(warehouse_id,item_id)` | Current projected quantity and update time. | One row per warehouse/item; rebuild from movements; quantity may be negative until policy decision. |
| `stock_opnames`, `stock_opname_items` | UUID | Warehouse/date/auditor/status; item, system/physical/count variance/evidence. | Unique opname number; variance is derived from explicit snapshot/count, policy still requires review. |
| `idempotency_keys` | UUID | Principal/operation/key/request hash/state/response reference/expiry. | Unique principal/operation/key; same key with different payload must conflict. Retention duration requires approval. |
| `integration_jobs` | UUID | Integration/type/source key/payload/state/attempts/next run/error/lease. | Unique source key per integration/type when present; bounded retries and manual replay. |
| `audit_logs` | UUID | Actor, action, resource, warehouse, request ID, before/after JSON, timestamp. | Append-only by application role. Retention and sensitive field redaction require policy. |

## API contract and compatibility

`backend-go/openapi.yaml` is a proposed OpenAPI 3.1 contract for the mobile API.
It documents the current route families and the target error/idempotency
conventions. Current handlers are not yet fully generated from or validated
against that contract. Android DTOs and API calls must be aligned before claiming
contract compliance.

Every protected request derives actor and scope from the verified server-side
JWT. Client-supplied role, username, warehouse scope or status is not proof of
authority. Every error response includes a stable machine code, safe message and
request ID. Internal SQL, provider responses, tokens, passwords and stack
traces must never be returned to clients.

The Go authentication path now rejects plaintext password values; only bcrypt
and the existing scrypt hash format are accepted. Before cutover, identify any
legacy plaintext accounts and require a verified password reset or SSO
enrollment before activation. Such accounts will not be able to sign in through
this Go path until that process is complete. Login rate limiting currently
stores counters in process memory (5 requests per IP per 15 minutes); keep one
API replica or replace the limiter with a shared store before scaling out.
Authentication and middleware error responses have focused tests, but the
contract is not yet validated against every handler or the Android client.

## Rollout plan and gates

1. Checksum the owner-confirmed workbook and capture tab/header/formula inventory.
2. Obtain formula, approval, status, numbering, negative-stock and retention decisions.
3. Apply the additive `letsgo_v2` migration only to an isolated local/staging database; do not point existing handlers at it. The SQL has not been executed or validated against a PostgreSQL instance in this workspace.
4. Compare the deployed `public` schema and required RPC signatures with the Go models and migrations. Missing definitions are blockers, not assumed compatibility.
5. Implement service/repository writes and API contract tests against `letsgo_v2`.
6. Run ETL dry-run and import a copy into staging; preserve raw values and exceptions.
7. Reconcile all required counts, document identifiers, item/quantity/amount, balances, approvals and file links.
8. Run shadow reads; do not dual-write without an explicit authoritative-source and consistency design.
9. Cut over only after approval; use freeze/delta import, backups and tested restore/rollback.
10. Keep Apps Script and source Sheets available until operational acceptance and rollback window closure.

## Decisions still requiring sign-off

| Decision | Evidence/current answer | Gate |
|---|---|---|
| Negative stock | Owner: unknown. | Keep behavior undecided; no nonnegative constraint or claim of prevention. |
| Posting status per transaction type | Owner: unknown. | Do not activate ledger posting behavior based solely on existing Go trigger. |
| Cancellation after posting | Owner selected reversal ledger movement. | Approve exact reversal document/status and who can initiate/approve before enabling. |
| Approval roles | Legacy PDF checks and owner-provided sources show different levels of detail. TUG3/TUG10 exports show `Menyetujui`, `Kepala Gudang`, and `Pemeriksa`; TUG4 shows a five-person roster and Manager Unit footer. The TUG8 sample shows Manager Unit approval, Kepala Gudang, Petugas Gudang review, and Penerima captions. Owner confirmed the TUG-9 XLSX source, authorized a TUG-8 header adaptation, and authorized the TUG9 v2 signer sequence for new TUG8 transactions. Owner later clarified that the original XLSX signer block/captions must be preserved, the Penerima digital signer should be the destination warehouse PIC, and only username `sofyan.hartopo` may sign as Kepala Gudang while retaining PIC role and source scope. | Use the confirmed XLSX layout, unchanged source file, and sequence designated source PIC (`sofyan.hartopo`) → source-scoped inspector → destination PIC as receiving signer → destination manager for new transactions. `recipient_name` remains a free-text document field, not signer identity. Fill actual signers and per-signer QR in the source-template slots without changing labels or styles. Only the TUG-8 header is adapted. Existing transactions retain their legacy stage order. Migrations 009/010/011/012 are additive. Staging validation of database functions, warehouse-role assignments, PDF signatures/QRs, and reconciliation is still required before production. See [MIGRATION_BASELINE.md](./MIGRATION_BASELINE.md). |
| Document numbering | Format/scope unresolved; issued numbers immutable. | Choose type/year/sequence scope before allocator/API activation. |
| Formula definitions/ROP | Not confirmed. | Formula parity and saldo reconciliation blocked until reviewed. |
| Offline-first | Not required/confirmed. | Do not implement local sync/conflict resolution without a separate trade-off decision. |
| Retention | Not confirmed. | No automatic deletion/anonymization. |

For new TUG-8 transactions, the v2 signer matrix follows the TUG-9 v2 stage
order. `warehouse_head` is restricted to username `sofyan.hartopo`, who must
also have an active `pic_gudang` role and source-warehouse scope through their
primary warehouse, active source assignment, or active global PIC assignment;
`inspector` requires the `pemeriksa` role and source-warehouse
scope via primary warehouse, active source assignment, or active global
assignment; `recipient` is an active `pic_gudang` scoped to the destination
warehouse (primary warehouse, destination assignment, or explicit global PIC
assignment); and `approval` is a `manager` assigned to the destination
warehouse. `recipient_name` is not used as authentication or authorization.
The API and database RPC enforce the same username, role, and warehouse-scope
checks for the active stage. Migration 011 adds this restriction without
changing TUG-9 signer access. This matrix does not convert existing TUG-8 rows.
The PDF retains the XLSX source signer captions and styles; actual signer names
and individual QR codes are placed in the matching slots. Only the visible
TUG-8 header is adapted; the template sheet, layout, signer blocks, captions,
and styles stay unchanged. It does not print the template's prefilled signer
name as the TUG-8 signer.
TUG-8 v2 publication requires the four workflow signatures and the `ready`
stage, but not the legacy `sig_verification_url`. Migration 012 updates the
publication RPC while preserving its document-number allocation behavior.
