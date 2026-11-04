CREATE TABLE IF NOT EXISTS public.transaction_document_counters (
    doc_type public.transaction_doc_type PRIMARY KEY,
    last_number BIGINT NOT NULL
);

INSERT INTO public.transaction_document_counters AS counters (doc_type, last_number)
SELECT
    tx.doc_type,
    COALESCE(MAX(
        CASE
            WHEN tx.doc_number ~ (
                '^' ||
                CASE tx.doc_type
                    WHEN 'TUG3_4_PENERIMAAN' THEN 'TUG4'
                    WHEN 'TUG5_PERMINTAAN' THEN 'TUG5'
                    WHEN 'TUG8_MUTASI_KELUAR' THEN 'TUG8'
                    WHEN 'TUG81_MUTASI_MASUK' THEN 'TUG81'
                    WHEN 'TUG9_PEMAKAIAN' THEN 'TUG9'
                    WHEN 'TUG10_RETURN' THEN 'TUG10'
                END ||
                '-[0-9]{4}-[0-9]+$'
            ) THEN split_part(tx.doc_number, '-', 3)::BIGINT
            WHEN tx.doc_number ~ (
                '^' ||
                CASE tx.doc_type
                    WHEN 'TUG3_4_PENERIMAAN' THEN 'TUG4'
                    WHEN 'TUG5_PERMINTAAN' THEN 'TUG5'
                    WHEN 'TUG8_MUTASI_KELUAR' THEN 'TUG8'
                    WHEN 'TUG81_MUTASI_MASUK' THEN 'TUG81'
                    WHEN 'TUG9_PEMAKAIAN' THEN 'TUG9'
                    WHEN 'TUG10_RETURN' THEN 'TUG10'
                END ||
                '-[0-9]+$'
            ) THEN split_part(tx.doc_number, '-', 2)::BIGINT
            ELSE 0
        END
    ), 0)
FROM public.transactions AS tx
GROUP BY tx.doc_type
ON CONFLICT (doc_type) DO UPDATE
SET last_number = GREATEST(
    counters.last_number,
    EXCLUDED.last_number
);

CREATE TABLE IF NOT EXISTS public.stock_opname_document_counters (
    opname_year INTEGER PRIMARY KEY,
    last_number BIGINT NOT NULL
);

INSERT INTO public.stock_opname_document_counters AS counters (opname_year, last_number)
SELECT
    EXTRACT(YEAR FROM opname.opname_date)::INTEGER,
    COALESCE(MAX(
        CASE
            WHEN opname.opname_number ~ (
                '^SO-' || EXTRACT(YEAR FROM opname.opname_date)::INTEGER || '-[0-9]+$'
            ) THEN split_part(opname.opname_number, '-', 3)::BIGINT
            ELSE 0
        END
    ), 0)
FROM public.stock_opnames AS opname
GROUP BY EXTRACT(YEAR FROM opname.opname_date)
ON CONFLICT (opname_year) DO UPDATE
SET last_number = GREATEST(
    counters.last_number,
    EXCLUDED.last_number
);

REVOKE ALL ON TABLE public.transaction_document_counters FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.stock_opname_document_counters FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.transaction_document_counters TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.stock_opname_document_counters TO service_role;

CREATE OR REPLACE FUNCTION public.create_transaction_with_items(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_doc_type public.transaction_doc_type;
    v_prefix TEXT;
    v_sequence BIGINT;
    v_doc_number TEXT;
    v_transaction public.transactions%ROWTYPE;
BEGIN
    IF jsonb_typeof(payload) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Transaction payload must be an object';
    END IF;

    v_doc_type := (payload->>'doc_type')::public.transaction_doc_type;
    v_prefix := CASE v_doc_type
        WHEN 'TUG3_4_PENERIMAAN' THEN 'TUG4'
        WHEN 'TUG5_PERMINTAAN' THEN 'TUG5'
        WHEN 'TUG8_MUTASI_KELUAR' THEN 'TUG8'
        WHEN 'TUG81_MUTASI_MASUK' THEN 'TUG81'
        WHEN 'TUG9_PEMAKAIAN' THEN 'TUG9'
        WHEN 'TUG10_RETURN' THEN 'TUG10'
    END;

    IF jsonb_typeof(payload->'items') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Transaction items must be an array';
    END IF;
    IF jsonb_array_length(payload->'items') NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'Transaction must contain between 1 and 100 items';
    END IF;

    INSERT INTO public.transaction_document_counters AS counters (doc_type, last_number)
    SELECT
        v_doc_type,
        COALESCE(MAX(
            CASE
                WHEN tx.doc_number ~ ('^' || v_prefix || '-[0-9]{4}-[0-9]+$')
                    THEN split_part(tx.doc_number, '-', 3)::BIGINT
                WHEN tx.doc_number ~ ('^' || v_prefix || '-[0-9]+$')
                    THEN split_part(tx.doc_number, '-', 2)::BIGINT
                ELSE 0
            END
        ), 0) + 1
    FROM public.transactions AS tx
    WHERE tx.doc_type = v_doc_type
    ON CONFLICT (doc_type)
    DO UPDATE SET last_number = GREATEST(
        counters.last_number,
        EXCLUDED.last_number - 1
    ) + 1
    RETURNING last_number INTO v_sequence;

    v_doc_number := v_prefix || '-' || EXTRACT(YEAR FROM CURRENT_DATE)::INTEGER
        || '-' || LPAD(v_sequence::TEXT, 5, '0');

    INSERT INTO public.transactions (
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

    INSERT INTO public.transaction_items (
        transaction_id, item_id, item_index, quantity, unit_price,
        condition, remarks, item_photo_url
    )
    SELECT
        v_transaction.id,
        (entry.value->>'item_id')::UUID,
        entry.ordinality::INTEGER,
        (entry.value->>'quantity')::NUMERIC(12, 2),
        COALESCE(NULLIF(entry.value->>'unit_price', '')::NUMERIC(15, 2), 0),
        COALESCE(NULLIF(entry.value->>'condition', '')::public.item_condition, 'BAIK'),
        NULLIF(entry.value->>'remarks', ''),
        NULLIF(entry.value->>'item_photo_url', '')
    FROM jsonb_array_elements(payload->'items')
        WITH ORDINALITY AS entry(value, ordinality);

    RETURN jsonb_build_object(
        'id', v_transaction.id,
        'doc_number', v_transaction.doc_number,
        'doc_type', v_transaction.doc_type,
        'status', v_transaction.status,
        'created_at', v_transaction.created_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.create_transaction_with_items(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_transaction_with_items(JSONB) TO service_role;

CREATE OR REPLACE FUNCTION public.submit_stock_opname(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_year INTEGER;
    v_sequence BIGINT;
    v_opname_number TEXT;
    v_header public.stock_opnames%ROWTYPE;
BEGIN
    IF jsonb_typeof(payload) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Stock opname payload must be an object';
    END IF;
    IF jsonb_typeof(payload->'items') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Stock opname items must be an array';
    END IF;
    IF jsonb_array_length(payload->'items') NOT BETWEEN 1 AND 1000 THEN
        RAISE EXCEPTION 'Stock opname must contain between 1 and 1000 items';
    END IF;
    IF NULLIF(payload->>'warehouse_id', '') IS NULL THEN
        RAISE EXCEPTION 'Stock opname warehouse_id is required';
    END IF;

    v_year := EXTRACT(YEAR FROM COALESCE(
        NULLIF(payload->>'opname_date', '')::DATE,
        CURRENT_DATE
    ))::INTEGER;

    INSERT INTO public.stock_opname_document_counters AS counters (opname_year, last_number)
    SELECT
        v_year,
        COALESCE(MAX(
            CASE
                WHEN opname.opname_number ~ ('^SO-' || v_year || '-[0-9]+$')
                    THEN split_part(opname.opname_number, '-', 3)::BIGINT
                ELSE 0
            END
        ), 0) + 1
    FROM public.stock_opnames AS opname
    WHERE EXTRACT(YEAR FROM opname.opname_date) = v_year
    ON CONFLICT (opname_year)
    DO UPDATE SET last_number = GREATEST(
        counters.last_number,
        EXCLUDED.last_number - 1
    ) + 1
    RETURNING last_number INTO v_sequence;

    v_opname_number := 'SO-' || v_year || '-' || LPAD(v_sequence::TEXT, 4, '0');

    INSERT INTO public.stock_opnames (
        opname_number, warehouse_id, opname_date, auditor_id, auditor_name, status, notes
    )
    VALUES (
        v_opname_number,
        (payload->>'warehouse_id')::UUID,
        COALESCE(NULLIF(payload->>'opname_date', '')::DATE, CURRENT_DATE),
        NULLIF(payload->>'auditor_id', '')::UUID,
        NULLIF(payload->>'auditor_name', ''),
        'COMPLETED',
        NULLIF(payload->>'notes', '')
    )
    RETURNING * INTO v_header;

    INSERT INTO public.stock_opname_items (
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
    LEFT JOIN public.inventories AS inventory
      ON inventory.warehouse_id = v_header.warehouse_id
     AND inventory.item_id = (entry.value->>'item_id')::UUID;

    RETURN jsonb_build_object(
        'id', v_header.id,
        'opname_number', v_header.opname_number,
        'opname_date', v_header.opname_date
    );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_stock_opname(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_stock_opname(JSONB) TO service_role;

NOTIFY pgrst, 'reload schema';
