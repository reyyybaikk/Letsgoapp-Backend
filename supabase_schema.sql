-- ==============================================================================
-- SKEMA DATABASE SUPABASE / POSTGRESQL UNTUK "LETS GO (MONITORING) 2026"
-- Arsitektur: Normalized Relational + RLS Ready + Audit & Stock Ledger
-- Kompatibel: Android Studio (Kotlin Native Room/Retrofit) & Next.js Backend
-- ==============================================================================

-- 0. EXTENSIONS
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ==============================================================================
-- 1. ENUMS
-- ==============================================================================
DO $$ BEGIN
    CREATE TYPE warehouse_type AS ENUM ('UNIT_PELAKSANA', 'UNIT_LAYANAN', 'SUB_GUDANG');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE transaction_doc_type AS ENUM (
        'TUG3_4_PENERIMAAN',
        'TUG5_PERMINTAAN',
        'TUG8_MUTASI_KELUAR',
        'TUG81_MUTASI_MASUK',
        'TUG9_PEMAKAIAN',
        'TUG10_RETURN'
    );
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE transaction_status AS ENUM (
        'DRAFT',
        'SUBMITTED',
        'VERIFIED',
        'APPROVED',
        'NEEDS_CORRECTION',
        'REJECTED',
        'COMPLETED',
        'CANCELLED'
    );
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE contract_type AS ENUM ('KR', 'SPK', 'KONTRAK_DISTRIBUSI', 'PEMBELIAN_LANGSUNG');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE item_condition AS ENUM ('BAIK', 'RUSAK_RINGAN', 'RUSAK_BERAT', 'AFKIR');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

-- ==============================================================================
-- 2. MASTER GUDANG, UNIT, & KOORDINAT
-- ==============================================================================
CREATE TABLE IF NOT EXISTS warehouses (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    code VARCHAR(50) UNIQUE NOT NULL,
    name VARCHAR(255) NOT NULL,
    type warehouse_type NOT NULL DEFAULT 'UNIT_LAYANAN',
    parent_id UUID REFERENCES warehouses(id) ON DELETE SET NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS warehouse_locations (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
    latitude NUMERIC(11, 8) NOT NULL,
    longitude NUMERIC(11, 8) NOT NULL,
    geofence_radius_meters NUMERIC(6, 2) NOT NULL DEFAULT 150.00,
    address_notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS operational_units (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    warehouse_id UUID REFERENCES warehouses(id) ON DELETE SET NULL,
    unit_name VARCHAR(255) NOT NULL,
    job_type VARCHAR(100), -- Pelayanan Teknik, Ground Patrol, Rabas, dsb.
    function_name VARCHAR(100), -- Distribusi, Transmisi, K3, dsb.
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- ==============================================================================
-- 3. MASTER PENGGUNA, ROLES, & PIC/PEMERIKSA
-- ==============================================================================
CREATE TABLE IF NOT EXISTS roles (
    id SERIAL PRIMARY KEY,
    role_key VARCHAR(50) UNIQUE NOT NULL, -- admin, manager, pic_gudang, pemeriksa, lapangan
    name VARCHAR(100) NOT NULL,
    permissions JSONB NOT NULL DEFAULT '[]'::jsonb, -- daftar modul akses
    description TEXT
);

CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    username VARCHAR(100) UNIQUE NOT NULL,
    password_hash TEXT,
    full_name VARCHAR(255) NOT NULL,
    phone_number VARCHAR(30),
    role_id INT NOT NULL REFERENCES roles(id),
    primary_warehouse_id UUID REFERENCES warehouses(id) ON DELETE SET NULL,
    must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS warehouse_officers (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
    officer_name VARCHAR(255) NOT NULL,
    role_title VARCHAR(100), -- Manager, PIC Gudang, Asman, Team Leader
    position_type VARCHAR(50), -- MANAGER, PIC_GUDANG, PEMERIKSA
    phone_number VARCHAR(30),
    wag_group VARCHAR(100), -- LOGISTIK2, dll.
    function_category VARCHAR(100), -- Operasi Distribusi, dsb.
    role_rank VARCHAR(50), -- Anggota1, Anggota2, Anggota5
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    user_id UUID UNIQUE REFERENCES users(id) ON DELETE SET NULL
);

-- ==============================================================================
-- 4. MASTER BARANG, KATALOG & HARGA
-- ==============================================================================
CREATE TABLE IF NOT EXISTS item_categories (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) UNIQUE NOT NULL -- Alat Kerja/APD, Aksesoris, Peralatan Kerja, dll.
);

CREATE TABLE IF NOT EXISTS items (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    item_code VARCHAR(100) UNIQUE NOT NULL, -- No Item (e.g., AKS-T-K3-19-000005)
    name VARCHAR(255) NOT NULL,
    category_id INT REFERENCES item_categories(id) ON DELETE SET NULL,
    unit_of_measure VARCHAR(30) NOT NULL, -- unit, pcs, psg, set, mtr
    barcode VARCHAR(100),
    item_group VARCHAR(50),
    manufacturer VARCHAR(100),
    standard_price NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
    last_eval_price NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
    last_purchase_price NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
    qr_code_url TEXT,
    photo_url TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS inventories (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
    item_id UUID NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    initial_stock NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    current_stock NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    physical_stock NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    variance_stock NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    safety_stock NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    avg_monthly_usage NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    procurement_request NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    notes TEXT,
    last_updated TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT unique_warehouse_item UNIQUE (warehouse_id, item_id)
);

-- ==============================================================================
-- 5. MASTER MITRA, KONTRAK (KR & SPK), & STANDAR ARMADA
-- ==============================================================================
CREATE TABLE IF NOT EXISTS vendors (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(255) UNIQUE NOT NULL,
    address TEXT,
    phone VARCHAR(50),
    email VARCHAR(100),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS contracts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    contract_number VARCHAR(150) UNIQUE NOT NULL, -- Nomor KR atau Nomor SPK
    contract_type contract_type NOT NULL,
    vendor_id UUID REFERENCES vendors(id) ON DELETE SET NULL,
    warehouse_id UUID REFERENCES warehouses(id) ON DELETE SET NULL,
    division VARCHAR(100), -- DISTRIBUSI, PEMBANGKITAN, TRANSMISI
    contract_category VARCHAR(100),
    job_description TEXT,
    contract_date DATE,
    bapp_date DATE,
    bastp_date DATE,
    vendor_acc_date DATE,
    status VARCHAR(100),
    payment_status VARCHAR(100),
    for_requirement TEXT,
    total_amount NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS distribution_contract_quotas (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    category VARCHAR(100),
    item_id UUID NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    unit_id UUID REFERENCES operational_units(id) ON DELETE SET NULL,
    fleet_team VARCHAR(100), -- e.g. R4 - OPDIST ULP AYN-14
    lifetime_months NUMERIC(6, 2),
    quota_r4_opdist_ulp NUMERIC(8, 2) DEFAULT 0,
    quota_r4_opdist_kp NUMERIC(8, 2) DEFAULT 0,
    quota_r2_opdist_ulp_urc NUMERIC(8, 2) DEFAULT 0,
    quota_r2_opdist_utama_kp NUMERIC(8, 2) DEFAULT 0,
    quota_r2_opdist_pendukung_kp NUMERIC(8, 2) DEFAULT 0,
    quota_r2_inspeksi NUMERIC(8, 2) DEFAULT 0,
    quota_r4_row_rabas NUMERIC(8, 2) DEFAULT 0,
    quota_r4_row_tebang NUMERIC(8, 2) DEFAULT 0,
    quota_r4_har NUMERIC(8, 2) DEFAULT 0,
    quota_skylift NUMERIC(8, 2) DEFAULT 0
);

-- ==============================================================================
-- 6. TRANSAKSI DOKUMEN TUG (HEADER & DETAIL)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS transactions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    doc_number VARCHAR(100) UNIQUE, -- Assigned only when staged TUG documents are published
    doc_type transaction_doc_type NOT NULL,
    transaction_date DATE NOT NULL,
    month_period VARCHAR(20), -- e.g. Januari, Februari
    
    -- Relasi Gudang
    source_warehouse_id UUID REFERENCES warehouses(id) ON DELETE RESTRICT,
    target_warehouse_id UUID REFERENCES warehouses(id) ON DELETE RESTRICT,
    target_unit_id UUID REFERENCES operational_units(id) ON DELETE SET NULL,
    fleet_team VARCHAR(100),
    
    -- Relasi Mitra & Kontrak
    vendor_id UUID REFERENCES vendors(id) ON DELETE SET NULL,
    contract_id UUID REFERENCES contracts(id) ON DELETE SET NULL,
    request_reference VARCHAR(150), -- Dasar Permintaan (misal referensi No TUG5)
    
    -- Detail Pelaksanaan & Fungsi
    work_name VARCHAR(255), -- Pelayanan Teknik, Ground Patrol, dll.
    function_name VARCHAR(100), -- Distribusi, Transmisi
    
    -- Aktor & Tanda Tangan
    submitted_by UUID REFERENCES users(id) ON DELETE SET NULL,
    handed_over_by VARCHAR(255), -- Diserahkan oleh
    recipient_name VARCHAR(255), -- Penerima
    recipient_phone VARCHAR(50),
    inspector_name VARCHAR(255), -- Diperiksa oleh
    known_by_name VARCHAR(255), -- Mengetahui
    known_by_title VARCHAR(150), -- Jabatan
    
    -- Digital Signature Base64 / File Links
    sig_inspector_url TEXT,
    sig_recipient_url TEXT,
    sig_warehouse_head_url TEXT,
    sig_verification_url TEXT,
    sig_approval_url TEXT,
    tug9_workflow_version SMALLINT,
    tug9_workflow_stage TEXT,
    
    -- Multi Tim Pemeriksa (Sesuai kolom Anggota1..Anggota5 di sheet TUG)
    committee_members JSONB DEFAULT '[]'::jsonb,
    
    -- Lampiran Dokumen
    photo_item_url TEXT,
    photo_delivery_order_url TEXT,
    pdf_tug3_url TEXT,
    pdf_tug_doc_url TEXT,
    wa_notification_status VARCHAR(50),
    
    -- Status Alur Dokumen
    status transaction_status NOT NULL DEFAULT 'DRAFT',
    requires_publication BOOLEAN NOT NULL DEFAULT FALSE,
    correction_resume_status transaction_status CHECK (
        correction_resume_status IS NULL
        OR correction_resume_status IN ('DRAFT', 'SUBMITTED', 'VERIFIED')
    ),
    correction_stage TEXT CHECK (
        correction_stage IS NULL
        OR correction_stage IN ('inspector', 'recipient', 'verification', 'approval', 'warehouse_head')
    ),
    notes TEXT,
    CONSTRAINT transactions_tug9_workflow_version_check
        CHECK (tug9_workflow_version IS NULL OR tug9_workflow_version IN (1, 2)),
    CONSTRAINT transactions_tug9_workflow_document_check
        CHECK (tug9_workflow_version IS NULL OR doc_type = 'TUG9_PEMAKAIAN'),
    CONSTRAINT transactions_tug9_workflow_stage_check
        CHECK (
            tug9_workflow_stage IS NULL
            OR (
                doc_type = 'TUG9_PEMAKAIAN'
                AND tug9_workflow_version = 2
                AND tug9_workflow_stage IN ('approval', 'warehouse_head', 'inspector', 'recipient', 'ready')
            )
        ),
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS transaction_items (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    transaction_id UUID NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    item_id UUID NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
    item_index INT NOT NULL DEFAULT 1, -- urutan item dalam 1 form TUG (1..20)
    quantity NUMERIC(12, 2) NOT NULL,
    unit_price NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
    total_price NUMERIC(15, 2) GENERATED ALWAYS AS (quantity * unit_price) STORED,
    condition item_condition NOT NULL DEFAULT 'BAIK',
    remarks TEXT,
    item_photo_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS transaction_audit_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    transaction_id UUID NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
    event_type VARCHAR(30) NOT NULL CHECK (event_type IN ('UPDATED', 'CANCELLED', 'SIGNED', 'STATUS_CHANGED', 'PUBLISHED')),
    reason TEXT,
    previous_values JSONB NOT NULL DEFAULT '{}'::JSONB,
    new_values JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS transaction_workflow_approvers (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    doc_type transaction_doc_type NOT NULL,
    stage TEXT NOT NULL,
    warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT transaction_workflow_approvers_stage_check
        CHECK (
            doc_type = 'TUG9_PEMAKAIAN'
            AND stage IN ('warehouse_head', 'verification')
        ),
    CONSTRAINT transaction_workflow_approvers_unique
        UNIQUE (doc_type, stage, warehouse_id, user_id)
);

-- ==============================================================================
-- 7. AUDIT STOK OPNAME (HEADER & DETAIL NORMALISASI)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS stock_opnames (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    opname_number VARCHAR(100) UNIQUE NOT NULL,
    warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
    opname_date DATE NOT NULL,
    auditor_id UUID REFERENCES users(id) ON DELETE SET NULL,
    auditor_name VARCHAR(255),
    status VARCHAR(50) NOT NULL DEFAULT 'IN_PROGRESS', -- IN_PROGRESS, COMPLETED
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS stock_opname_items (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    stock_opname_id UUID NOT NULL REFERENCES stock_opnames(id) ON DELETE CASCADE,
    item_id UUID NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
    system_qty NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    physical_qty NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    variance_qty NUMERIC(12, 2) GENERATED ALWAYS AS (physical_qty - system_qty) STORED,
    notes TEXT,
    photo_evidence_url TEXT,
    CONSTRAINT unique_opname_item UNIQUE (stock_opname_id, item_id)
);

-- ==============================================================================
-- 8. INDEXING OPTIMIZATION (CEPAT UNTUK SCANNER HP & FILTERING TANGGAL)
-- ==============================================================================
CREATE INDEX IF NOT EXISTS idx_items_code ON items(item_code);
CREATE INDEX IF NOT EXISTS idx_items_barcode ON items(barcode);
CREATE INDEX IF NOT EXISTS idx_inventories_wh_item ON inventories(warehouse_id, item_id);
CREATE INDEX IF NOT EXISTS idx_transactions_type_date ON transactions(doc_type, transaction_date DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_doc_number ON transactions(doc_number);
CREATE INDEX IF NOT EXISTS idx_transactions_source_wh ON transactions(source_warehouse_id);
CREATE INDEX IF NOT EXISTS idx_transactions_target_wh ON transactions(target_warehouse_id);
CREATE INDEX IF NOT EXISTS idx_transaction_items_tx ON transaction_items(transaction_id);
CREATE INDEX IF NOT EXISTS idx_transaction_items_item ON transaction_items(item_id);
CREATE INDEX IF NOT EXISTS idx_transaction_audit_events_tx_created
    ON transaction_audit_events(transaction_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_opnames_wh_date ON stock_opnames(warehouse_id, opname_date DESC);

-- ==============================================================================
-- 9. TRIGGER: OTOMATIS HITUNG / UPDATE STOK REALTIME DARI TRANSAKSI SELESAI
-- ==============================================================================
CREATE OR REPLACE FUNCTION update_inventory_on_transaction()
RETURNS TRIGGER AS $$
DECLARE
    t_item RECORD;
    v_warehouse_id UUID;
    v_delta NUMERIC(12, 2);
    v_posting_factor NUMERIC(3, 0);
BEGIN
    IF TG_OP <> 'UPDATE' THEN
        RETURN NEW;
    END IF;

    IF NEW.status IN ('APPROVED', 'COMPLETED')
       AND OLD.status NOT IN ('APPROVED', 'COMPLETED') THEN
        v_posting_factor := 1;
    ELSIF OLD.status IN ('APPROVED', 'COMPLETED')
       AND NEW.status NOT IN ('APPROVED', 'COMPLETED') THEN
        v_posting_factor := -1;
    ELSE
        RETURN NEW;
    END IF;

    FOR t_item IN
        SELECT item_id, quantity
        FROM transaction_items
        WHERE transaction_id = NEW.id
    LOOP
        IF NEW.doc_type IN ('TUG3_4_PENERIMAAN', 'TUG81_MUTASI_MASUK', 'TUG10_RETURN') THEN
            v_warehouse_id := COALESCE(NEW.target_warehouse_id, NEW.source_warehouse_id);
            v_delta := t_item.quantity * v_posting_factor;
        ELSIF NEW.doc_type IN ('TUG8_MUTASI_KELUAR', 'TUG9_PEMAKAIAN') THEN
            v_warehouse_id := NEW.source_warehouse_id;
            v_delta := -t_item.quantity * v_posting_factor;
        ELSE
            CONTINUE;
        END IF;

        IF v_warehouse_id IS NULL THEN
            RAISE EXCEPTION 'Transaction % has no warehouse for stock posting', NEW.id;
        END IF;

        INSERT INTO inventories (warehouse_id, item_id, current_stock, last_updated)
        VALUES (v_warehouse_id, t_item.item_id, v_delta, now())
        ON CONFLICT (warehouse_id, item_id)
        DO UPDATE SET
            current_stock = inventories.current_stock + EXCLUDED.current_stock,
            last_updated = now();
    END LOOP;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_update_inventory ON transaction_items;
DROP TRIGGER IF EXISTS trg_update_inventory_on_transaction ON transactions;
CREATE TRIGGER trg_update_inventory_on_transaction
AFTER UPDATE OF status ON transactions
FOR EACH ROW
WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION update_inventory_on_transaction();

-- Atomic transaction document creation and concurrency-safe numbering.
CREATE TABLE IF NOT EXISTS transaction_document_counters (
    doc_type transaction_doc_type PRIMARY KEY,
    last_number BIGINT NOT NULL
);

CREATE OR REPLACE FUNCTION create_transaction_with_items(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    v_doc_type transaction_doc_type;
    v_prefix TEXT;
    v_sequence BIGINT;
    v_doc_number TEXT;
    v_transaction transactions%ROWTYPE;
BEGIN
    v_doc_type := (payload->>'doc_type')::transaction_doc_type;
    v_prefix := CASE v_doc_type
        WHEN 'TUG3_4_PENERIMAAN' THEN 'TUG4'
        WHEN 'TUG5_PERMINTAAN' THEN 'TUG5'
        WHEN 'TUG8_MUTASI_KELUAR' THEN 'TUG8'
        WHEN 'TUG81_MUTASI_MASUK' THEN 'TUG81'
        WHEN 'TUG9_PEMAKAIAN' THEN 'TUG9'
        WHEN 'TUG10_RETURN' THEN 'TUG10'
    END;

    IF COALESCE(jsonb_typeof(payload->'items'), '') <> 'array'
       OR jsonb_array_length(payload->'items') = 0 THEN
        RAISE EXCEPTION 'Transaction must contain at least one item';
    END IF;

    INSERT INTO transaction_document_counters (doc_type, last_number)
    SELECT v_doc_type, COUNT(*) + 1
    FROM transactions
    WHERE doc_type = v_doc_type
    ON CONFLICT (doc_type)
    DO UPDATE SET last_number = transaction_document_counters.last_number + 1
    RETURNING last_number INTO v_sequence;

    v_doc_number := v_prefix || '-' || EXTRACT(YEAR FROM CURRENT_DATE)::INTEGER
        || '-' || LPAD(v_sequence::TEXT, 5, '0');

    INSERT INTO transactions (
        doc_number, doc_type, transaction_date,
        source_warehouse_id, target_warehouse_id, target_unit_id,
        vendor_id, contract_id, request_reference, work_name, function_name,
        submitted_by, handed_over_by, recipient_name, inspector_name,
        photo_delivery_order_url, photo_item_url,
        sig_inspector_url, sig_recipient_url, status
    )
    VALUES (
        v_doc_number, v_doc_type,
        COALESCE(NULLIF(payload->>'transaction_date', '')::DATE, CURRENT_DATE),
        NULLIF(payload->>'source_warehouse_id', '')::UUID,
        NULLIF(payload->>'target_warehouse_id', '')::UUID,
        NULLIF(payload->>'target_unit_id', '')::UUID,
        NULLIF(payload->>'vendor_id', '')::UUID,
        NULLIF(payload->>'contract_id', '')::UUID,
        NULLIF(payload->>'request_reference', ''),
        NULLIF(payload->>'work_name', ''),
        NULLIF(payload->>'function_name', ''),
        NULLIF(payload->>'submitted_by', '')::UUID,
        NULLIF(payload->>'handed_over_by', ''),
        NULLIF(payload->>'recipient_name', ''),
        NULLIF(payload->>'inspector_name', ''),
        NULLIF(payload->>'photo_delivery_order_url', ''),
        NULLIF(payload->>'photo_item_url', ''),
        NULLIF(payload->>'sig_inspector_url', ''),
        NULLIF(payload->>'sig_recipient_url', ''),
        'SUBMITTED'
    )
    RETURNING * INTO v_transaction;

    INSERT INTO transaction_items (
        transaction_id, item_id, item_index, quantity, unit_price,
        condition, remarks, item_photo_url
    )
    SELECT
        v_transaction.id,
        (entry.value->>'item_id')::UUID,
        entry.ordinality::INTEGER,
        (entry.value->>'quantity')::NUMERIC(12, 2),
        COALESCE(NULLIF(entry.value->>'unit_price', '')::NUMERIC(15, 2), 0),
        COALESCE(NULLIF(entry.value->>'condition', '')::item_condition, 'BAIK'),
        NULLIF(entry.value->>'remarks', ''),
        NULLIF(entry.value->>'item_photo_url', '')
    FROM jsonb_array_elements(payload->'items') WITH ORDINALITY AS entry(value, ordinality);

    RETURN jsonb_build_object(
        'id', v_transaction.id,
        'doc_number', v_transaction.doc_number,
        'doc_type', v_transaction.doc_type,
        'status', v_transaction.status,
        'created_at', v_transaction.created_at
    );
END;
$$;

REVOKE ALL ON FUNCTION create_transaction_with_items(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION create_transaction_with_items(JSONB) TO service_role;

CREATE TABLE IF NOT EXISTS stock_opname_document_counters (
    opname_year INTEGER PRIMARY KEY,
    last_number BIGINT NOT NULL
);

CREATE OR REPLACE FUNCTION submit_stock_opname(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    v_year INTEGER;
    v_sequence BIGINT;
    v_opname_number TEXT;
    v_header stock_opnames%ROWTYPE;
BEGIN
    IF COALESCE(jsonb_typeof(payload->'items'), '') <> 'array'
       OR jsonb_array_length(payload->'items') = 0 THEN
        RAISE EXCEPTION 'Stock opname must contain at least one item';
    END IF;

    v_year := EXTRACT(YEAR FROM COALESCE(NULLIF(payload->>'opname_date', '')::DATE, CURRENT_DATE))::INTEGER;
    INSERT INTO stock_opname_document_counters (opname_year, last_number)
    SELECT v_year, COUNT(*) + 1
    FROM stock_opnames
    WHERE EXTRACT(YEAR FROM opname_date) = v_year
    ON CONFLICT (opname_year)
    DO UPDATE SET last_number = stock_opname_document_counters.last_number + 1
    RETURNING last_number INTO v_sequence;

    v_opname_number := 'SO-' || v_year || '-' || LPAD(v_sequence::TEXT, 4, '0');

    INSERT INTO stock_opnames (
        opname_number, warehouse_id, opname_date, auditor_id, auditor_name, status, notes
    )
    VALUES (
        v_opname_number,
        (payload->>'warehouse_id')::UUID,
        COALESCE(NULLIF(payload->>'opname_date', '')::DATE, CURRENT_DATE),
        (payload->>'auditor_id')::UUID,
        NULLIF(payload->>'auditor_name', ''),
        'COMPLETED',
        NULLIF(payload->>'notes', '')
    )
    RETURNING * INTO v_header;

    INSERT INTO stock_opname_items (
        stock_opname_id, item_id, system_qty, physical_qty, notes, photo_evidence_url
    )
    SELECT
        v_header.id,
        (entry.value->>'item_id')::UUID,
        COALESCE(inventory.current_stock, 0),
        (entry.value->>'physical_qty')::NUMERIC(12, 2),
        NULLIF(entry.value->>'notes', ''),
        NULLIF(entry.value->>'photo_evidence_url', '')
    FROM jsonb_array_elements(payload->'items') AS entry(value)
    LEFT JOIN inventories AS inventory
      ON inventory.warehouse_id = v_header.warehouse_id
     AND inventory.item_id = (entry.value->>'item_id')::UUID;

    RETURN jsonb_build_object(
        'id', v_header.id,
        'opname_number', v_header.opname_number,
        'opname_date', v_header.opname_date
    );
END;
$$;

REVOKE ALL ON FUNCTION submit_stock_opname(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION submit_stock_opname(JSONB) TO service_role;

-- ==============================================================================
-- 10. ROW LEVEL SECURITY (RLS) POLICIES DASAR SUPABASE
-- ==============================================================================
ALTER TABLE warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE items ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventories ENABLE ROW LEVEL SECURITY;
ALTER TABLE transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE transaction_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE transaction_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE transaction_workflow_approvers ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_opnames ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_opname_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE transaction_workflow_approvers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE transaction_workflow_approvers TO service_role;

-- The API uses the service role and enforces user/warehouse access itself.
-- Leave browser/mobile Supabase roles denied until user-aware policies exist.
DROP POLICY IF EXISTS "Allow authenticated read master" ON warehouses;
DROP POLICY IF EXISTS "Allow authenticated read items" ON items;
DROP POLICY IF EXISTS "Allow authenticated read inventories" ON inventories;
DROP POLICY IF EXISTS "Allow authenticated read transactions" ON transactions;
DROP POLICY IF EXISTS "Allow authenticated read transaction_items" ON transaction_items;
DROP POLICY IF EXISTS "Allow authenticated read transaction_audit_events" ON transaction_audit_events;
DROP POLICY IF EXISTS "Allow authenticated read stock_opnames" ON stock_opnames;
DROP POLICY IF EXISTS "Allow authenticated read stock_opname_items" ON stock_opname_items;
