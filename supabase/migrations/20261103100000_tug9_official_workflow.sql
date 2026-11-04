ALTER TABLE public.transactions
    ADD COLUMN IF NOT EXISTS sig_warehouse_head_url TEXT,
    ADD COLUMN IF NOT EXISTS tug9_workflow_version SMALLINT,
    ADD COLUMN IF NOT EXISTS tug9_workflow_stage TEXT;

ALTER TABLE public.transactions
    DROP CONSTRAINT IF EXISTS transactions_tug9_workflow_version_check,
    DROP CONSTRAINT IF EXISTS transactions_tug9_workflow_document_check;
ALTER TABLE public.transactions
    ADD CONSTRAINT transactions_tug9_workflow_version_check
        CHECK (tug9_workflow_version IS NULL OR tug9_workflow_version IN (1, 2)),
    ADD CONSTRAINT transactions_tug9_workflow_document_check
        CHECK (tug9_workflow_version IS NULL OR doc_type = 'TUG9_PEMAKAIAN');

ALTER TABLE public.transactions
    DROP CONSTRAINT IF EXISTS transactions_tug9_workflow_stage_check;
ALTER TABLE public.transactions
    ADD CONSTRAINT transactions_tug9_workflow_stage_check
    CHECK (
        tug9_workflow_stage IS NULL
        OR (
            doc_type = 'TUG9_PEMAKAIAN'
            AND tug9_workflow_version = 2
            AND tug9_workflow_stage IN ('approval', 'warehouse_head', 'inspector', 'recipient', 'ready')
        )
    );

UPDATE public.transactions
SET tug9_workflow_version = 1
WHERE doc_type = 'TUG9_PEMAKAIAN'
  AND tug9_workflow_version IS NULL;

ALTER TABLE public.transactions
    DROP CONSTRAINT IF EXISTS transactions_correction_stage_check;
ALTER TABLE public.transactions
    ADD CONSTRAINT transactions_correction_stage_check
    CHECK (
        correction_stage IS NULL
        OR correction_stage IN ('inspector', 'recipient', 'verification', 'approval', 'warehouse_head')
    );

CREATE TABLE IF NOT EXISTS public.transaction_workflow_approvers (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    doc_type public.transaction_doc_type NOT NULL,
    stage TEXT NOT NULL,
    warehouse_id UUID NOT NULL REFERENCES public.warehouses(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::TEXT, now()),
    CONSTRAINT transaction_workflow_approvers_stage_check
        CHECK (doc_type = 'TUG9_PEMAKAIAN' AND stage = 'warehouse_head'),
    CONSTRAINT transaction_workflow_approvers_unique
        UNIQUE (doc_type, stage, warehouse_id, user_id)
);

ALTER TABLE public.transaction_workflow_approvers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.transaction_workflow_approvers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.transaction_workflow_approvers TO service_role;

INSERT INTO public.transaction_workflow_approvers (
    doc_type, stage, warehouse_id, user_id, is_active
)
SELECT
    'TUG9_PEMAKAIAN',
    'warehouse_head',
    wo.warehouse_id,
    u.id,
    TRUE
FROM public.users AS u
JOIN public.roles AS r ON r.id = u.role_id
JOIN public.warehouse_officers AS wo
  ON wo.user_id = u.id
 AND wo.is_active
WHERE (
      lower(btrim(u.username)) = 'sofyan.hartopo'
      OR lower(btrim(u.full_name)) = 'sofyan hartopo'
      OR lower(btrim(wo.officer_name)) = 'sofyan hartopo'
  )
  AND u.is_active
  AND r.role_key = 'pic_gudang'
  AND upper(btrim(wo.position_type)) = 'PIC_GUDANG'
ON CONFLICT (doc_type, stage, warehouse_id, user_id)
DO UPDATE SET is_active = TRUE;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM public.transaction_workflow_approvers AS approver
        JOIN public.users AS u ON u.id = approver.user_id
        WHERE approver.doc_type = 'TUG9_PEMAKAIAN'
          AND approver.stage = 'warehouse_head'
          AND approver.is_active
          AND u.is_active
          AND (
              lower(btrim(u.username)) = 'sofyan.hartopo'
              OR lower(btrim(u.full_name)) = 'sofyan hartopo'
          )
    ) THEN
        RAISE NOTICE 'Migration applied, but Sofyan Hartopo was not auto-assigned. Add an active warehouse-head assignment after verifying the correct account and warehouse.';
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_transaction_draft_with_items(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_doc_type public.transaction_doc_type;
    v_transaction public.transactions%ROWTYPE;
    v_workflow_version SMALLINT;
    v_workflow_stage TEXT;
BEGIN
    IF jsonb_typeof(payload) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Transaction payload must be an object';
    END IF;

    v_doc_type := (payload->>'doc_type')::public.transaction_doc_type;
    IF v_doc_type NOT IN (
        'TUG3_4_PENERIMAAN',
        'TUG8_MUTASI_KELUAR',
        'TUG9_PEMAKAIAN',
        'TUG10_RETURN'
    ) THEN
        RAISE EXCEPTION 'Document type does not use staged publication';
    END IF;
    IF jsonb_typeof(payload->'items') IS DISTINCT FROM 'array'
       OR jsonb_array_length(payload->'items') NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'Transaction must contain between 1 and 100 items';
    END IF;

    IF v_doc_type = 'TUG9_PEMAKAIAN' THEN
        v_workflow_version := 2;
        v_workflow_stage := 'approval';
    END IF;

    INSERT INTO public.transactions (
        doc_type, transaction_date,
        source_warehouse_id, target_warehouse_id, target_unit_id,
        vendor_id, contract_id, request_reference, work_name, function_name,
        submitted_by, handed_over_by, recipient_name, inspector_name,
        photo_delivery_order_url, photo_item_url, requires_publication, status,
        tug9_workflow_version, tug9_workflow_stage
    )
    VALUES (
        v_doc_type,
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
        TRUE,
        'DRAFT',
        v_workflow_version,
        v_workflow_stage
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
        'doc_number', NULL,
        'doc_type', v_transaction.doc_type,
        'status', v_transaction.status,
        'created_at', v_transaction.created_at
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.record_tug9_signature(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_transaction_id UUID := NULLIF(payload->>'transaction_id', '')::UUID;
    v_actor_id UUID := NULLIF(payload->>'actor_id', '')::UUID;
    v_stage TEXT := payload->>'stage';
    v_reference TEXT := payload->>'signature_reference';
    v_transaction public.transactions%ROWTYPE;
    v_actor_role TEXT;
    v_actor_warehouse_id UUID;
    v_target_warehouse_id UUID;
    v_column TEXT;
    v_next_stage TEXT;
    v_next_correction_stage TEXT;
    v_status public.transaction_status;
BEGIN
    IF v_stage IS NULL
       OR v_stage NOT IN ('approval', 'warehouse_head', 'inspector', 'recipient')
       OR v_reference IS NULL
       OR v_reference !~ ('^storage://transaction-signatures/' || v_transaction_id::TEXT || '/')
    THEN
        RAISE EXCEPTION 'Signature stage or reference is invalid';
    END IF;

    SELECT * INTO v_transaction
    FROM public.transactions
    WHERE id = v_transaction_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'P0001';
    END IF;
    IF v_transaction.doc_type <> 'TUG9_PEMAKAIAN'
       OR v_transaction.tug9_workflow_version <> 2
       OR v_transaction.status NOT IN ('DRAFT', 'NEEDS_CORRECTION')
       OR v_transaction.tug9_workflow_stage IS DISTINCT FROM v_stage
    THEN
        RAISE EXCEPTION 'Signature is not allowed at the current workflow stage'
            USING ERRCODE = 'P0001';
    END IF;
    IF v_transaction.status = 'NEEDS_CORRECTION'
       AND v_transaction.correction_stage IS DISTINCT FROM v_stage
    THEN
        RAISE EXCEPTION 'Correction signature does not match the active stage'
            USING ERRCODE = 'P0001';
    END IF;

    SELECT ou.warehouse_id INTO v_target_warehouse_id
    FROM public.operational_units AS ou
    WHERE ou.id = v_transaction.target_unit_id;
    IF v_target_warehouse_id IS NULL THEN
        RAISE EXCEPTION 'Target unit warehouse is unavailable' USING ERRCODE = 'P0001';
    END IF;

    SELECT r.role_key, u.primary_warehouse_id
    INTO v_actor_role, v_actor_warehouse_id
    FROM public.users AS u
    JOIN public.roles AS r ON r.id = u.role_id
    WHERE u.id = v_actor_id
      AND u.is_active;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Active signer account was not found' USING ERRCODE = 'P0001';
    END IF;

    IF v_stage = 'approval' AND (
        v_actor_role <> 'manager'
        OR v_actor_warehouse_id IS DISTINCT FROM v_target_warehouse_id
    ) THEN
        RAISE EXCEPTION 'Manager is not assigned to the target unit warehouse' USING ERRCODE = 'P0001';
    ELSIF v_stage = 'warehouse_head' AND (
        v_actor_role <> 'pic_gudang'
        OR NOT EXISTS (
            SELECT 1
            FROM public.transaction_workflow_approvers AS approver
            WHERE approver.doc_type = 'TUG9_PEMAKAIAN'
              AND approver.stage = 'warehouse_head'
              AND approver.warehouse_id = v_transaction.source_warehouse_id
              AND approver.user_id = v_actor_id
              AND approver.is_active
        )
    ) THEN
        RAISE EXCEPTION 'Account is not assigned as the TUG 9 warehouse head' USING ERRCODE = 'P0001';
    ELSIF v_stage = 'inspector' AND (
        v_actor_role <> 'pemeriksa'
        OR NOT EXISTS (
            SELECT 1
            FROM public.warehouse_officers AS officer
            WHERE officer.warehouse_id = v_transaction.source_warehouse_id
              AND officer.user_id = v_actor_id
              AND officer.position_type = 'PEMERIKSA'
              AND officer.is_active
        )
    ) THEN
        RAISE EXCEPTION 'Account is not an active inspector for the source warehouse' USING ERRCODE = 'P0001';
    ELSIF v_stage = 'recipient' AND (
        v_actor_role <> 'lapangan'
        OR v_actor_warehouse_id IS DISTINCT FROM v_target_warehouse_id
    ) THEN
        RAISE EXCEPTION 'Account is not an active recipient for the target unit warehouse' USING ERRCODE = 'P0001';
    END IF;

    v_column := CASE v_stage
        WHEN 'approval' THEN 'sig_approval_url'
        WHEN 'warehouse_head' THEN 'sig_warehouse_head_url'
        WHEN 'inspector' THEN 'sig_inspector_url'
        WHEN 'recipient' THEN 'sig_recipient_url'
    END;
    IF to_jsonb(v_transaction)->>v_column IS NOT NULL THEN
        RAISE EXCEPTION 'This transaction stage has already been signed'
            USING ERRCODE = 'P0001';
    END IF;

    v_next_stage := CASE v_stage
        WHEN 'approval' THEN 'warehouse_head'
        WHEN 'warehouse_head' THEN 'inspector'
        WHEN 'inspector' THEN 'recipient'
        WHEN 'recipient' THEN 'ready'
    END;
    v_status := CASE WHEN v_next_stage = 'ready'
        THEN 'APPROVED'::public.transaction_status
        ELSE v_transaction.status
    END;
    v_next_correction_stage := CASE WHEN v_status = 'NEEDS_CORRECTION'
        THEN v_next_stage
        ELSE NULL
    END;

    EXECUTE format(
        'UPDATE public.transactions SET %I = $1, tug9_workflow_stage = $2, status = $3, correction_stage = $4, correction_resume_status = CASE WHEN $3 = ''NEEDS_CORRECTION''::public.transaction_status THEN ''DRAFT''::public.transaction_status ELSE NULL END, updated_at = timezone(''utc''::TEXT, now()) WHERE id = $5',
        v_column
    ) USING v_reference, v_next_stage, v_status, v_next_correction_stage, v_transaction_id;

    INSERT INTO public.transaction_audit_events (
        transaction_id, actor_id, event_type, reason, previous_values, new_values
    )
    VALUES (
        v_transaction_id, v_actor_id, 'SIGNED', v_stage,
        jsonb_build_object('workflow_stage', v_stage, 'status', v_transaction.status),
        jsonb_build_object('signature', v_reference, 'workflow_stage', v_next_stage, 'status', v_status)
    );

    RETURN jsonb_build_object(
        'id', v_transaction_id,
        'stage', v_stage,
        'workflow_stage', v_next_stage,
        'status', v_status
    );
END;
$$;

REVOKE ALL ON FUNCTION public.record_tug9_signature(JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_tug9_signature(JSONB) TO service_role;

CREATE OR REPLACE FUNCTION public.return_tug9_transaction_for_correction(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_transaction_id UUID := NULLIF(payload->>'transaction_id', '')::UUID;
    v_actor_id UUID := NULLIF(payload->>'actor_id', '')::UUID;
    v_reason TEXT := NULLIF(btrim(payload->>'reason'), '');
    v_transaction public.transactions%ROWTYPE;
    v_updated public.transactions%ROWTYPE;
BEGIN
    IF v_reason IS NULL OR length(v_reason) NOT BETWEEN 3 AND 1000 THEN
        RAISE EXCEPTION 'Correction reason must contain 3 to 1000 characters';
    END IF;

    SELECT * INTO v_transaction
    FROM public.transactions
    WHERE id = v_transaction_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'P0001';
    END IF;
    IF v_transaction.doc_type <> 'TUG9_PEMAKAIAN'
       OR v_transaction.tug9_workflow_version <> 2
       OR v_transaction.status <> 'APPROVED'
    THEN
        RAISE EXCEPTION 'Only approved TUG 9 transactions can be returned for correction'
            USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.transactions
    SET status = 'NEEDS_CORRECTION',
        correction_resume_status = 'DRAFT',
        correction_stage = 'approval',
        tug9_workflow_stage = 'approval',
        sig_approval_url = NULL,
        sig_warehouse_head_url = NULL,
        sig_inspector_url = NULL,
        sig_recipient_url = NULL,
        pdf_tug_doc_url = NULL,
        updated_at = timezone('utc'::TEXT, now())
    WHERE id = v_transaction.id
    RETURNING * INTO v_updated;

    INSERT INTO public.transaction_audit_events (
        transaction_id, actor_id, event_type, reason, previous_values, new_values
    )
    VALUES (
        v_transaction.id,
        v_actor_id,
        'STATUS_CHANGED',
        'RETURN_FOR_CORRECTION:' || v_reason,
        jsonb_build_object('status', v_transaction.status),
        jsonb_build_object('status', v_updated.status, 'correction_stage', 'approval')
    );

    RETURN jsonb_build_object(
        'id', v_updated.id,
        'status', v_updated.status,
        'correction_stage', v_updated.correction_stage,
        'correction_resume_status', v_updated.correction_resume_status
    );
END;
$$;

REVOKE ALL ON FUNCTION public.return_tug9_transaction_for_correction(JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.return_tug9_transaction_for_correction(JSONB)
    TO service_role;

CREATE OR REPLACE FUNCTION public.prepare_transaction_publication(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_transaction_id UUID := NULLIF(payload->>'transaction_id', '')::UUID;
    v_transaction public.transactions%ROWTYPE;
    v_prefix TEXT;
    v_sequence BIGINT;
BEGIN
    SELECT * INTO v_transaction
    FROM public.transactions
    WHERE id = v_transaction_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'P0001';
    END IF;
    IF v_transaction.status <> 'APPROVED'
       OR v_transaction.sig_inspector_url IS NULL
       OR v_transaction.sig_recipient_url IS NULL
       OR (
           v_transaction.doc_type = 'TUG9_PEMAKAIAN'
           AND v_transaction.tug9_workflow_version = 2
           AND (
               v_transaction.sig_warehouse_head_url IS NULL
               OR v_transaction.tug9_workflow_stage <> 'ready'
           )
       )
       OR v_transaction.sig_verification_url IS NULL
          AND NOT (
              v_transaction.doc_type = 'TUG9_PEMAKAIAN'
              AND v_transaction.tug9_workflow_version = 2
          )
       OR v_transaction.sig_approval_url IS NULL
    THEN
        RAISE EXCEPTION 'All signatures and approval are required before publication'
            USING ERRCODE = 'P0001';
    END IF;

    IF v_transaction.doc_number IS NULL THEN
        v_prefix := CASE v_transaction.doc_type
            WHEN 'TUG3_4_PENERIMAAN' THEN 'TUG4'
            WHEN 'TUG8_MUTASI_KELUAR' THEN 'TUG8'
            WHEN 'TUG9_PEMAKAIAN' THEN 'TUG9'
            WHEN 'TUG10_RETURN' THEN 'TUG10'
        END;

        INSERT INTO public.transaction_document_counters AS counters (doc_type, last_number)
        SELECT
            v_transaction.doc_type,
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
        WHERE tx.doc_type = v_transaction.doc_type
        ON CONFLICT (doc_type)
        DO UPDATE SET last_number = GREATEST(
            counters.last_number,
            EXCLUDED.last_number - 1
        ) + 1
        RETURNING last_number INTO v_sequence;

        UPDATE public.transactions
        SET doc_number = v_prefix || '-' ||
            EXTRACT(YEAR FROM CURRENT_DATE)::INTEGER || '-' ||
            LPAD(v_sequence::TEXT, 5, '0')
        WHERE id = v_transaction.id
        RETURNING * INTO v_transaction;
    END IF;

    RETURN to_jsonb(v_transaction);
END;
$$;

REVOKE ALL ON FUNCTION public.prepare_transaction_publication(JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_transaction_publication(JSONB)
    TO service_role;
