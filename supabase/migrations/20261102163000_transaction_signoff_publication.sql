ALTER TABLE public.transactions
    ALTER COLUMN doc_number DROP NOT NULL;
ALTER TABLE public.transactions
    ADD COLUMN IF NOT EXISTS requires_publication BOOLEAN NOT NULL DEFAULT FALSE;

INSERT INTO storage.buckets (
    id,
    name,
    public,
    file_size_limit,
    allowed_mime_types
)
VALUES
    (
        'transaction-signatures',
        'transaction-signatures',
        false,
        5242880,
        ARRAY['image/jpeg', 'image/png']::TEXT[]
    ),
    (
        'transaction-documents',
        'transaction-documents',
        false,
        20971520,
        ARRAY['application/pdf']::TEXT[]
    )
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM storage.buckets
        WHERE id = 'transaction-signatures'
          AND public = false
          AND file_size_limit = 5242880
          AND allowed_mime_types @> ARRAY['image/jpeg', 'image/png']::TEXT[]
    ) THEN
        RAISE EXCEPTION 'The transaction-signatures bucket has incompatible settings.';
    END IF;
    IF NOT EXISTS (
        SELECT 1
        FROM storage.buckets
        WHERE id = 'transaction-documents'
          AND public = false
          AND file_size_limit = 20971520
          AND allowed_mime_types @> ARRAY['application/pdf']::TEXT[]
    ) THEN
        RAISE EXCEPTION 'The transaction-documents bucket has incompatible settings.';
    END IF;
END;
$$;

ALTER TABLE public.transaction_audit_events
    DROP CONSTRAINT IF EXISTS transaction_audit_events_event_type_check;
ALTER TABLE public.transaction_audit_events
    ADD CONSTRAINT transaction_audit_events_event_type_check
    CHECK (event_type IN ('UPDATED', 'CANCELLED', 'SIGNED', 'STATUS_CHANGED', 'PUBLISHED'));

CREATE OR REPLACE FUNCTION public.create_transaction_draft_with_items(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_doc_type public.transaction_doc_type;
    v_transaction public.transactions%ROWTYPE;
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

    INSERT INTO public.transactions (
        doc_type, transaction_date,
        source_warehouse_id, target_warehouse_id, target_unit_id,
        vendor_id, contract_id, request_reference, work_name, function_name,
        submitted_by, handed_over_by, recipient_name, inspector_name,
        photo_delivery_order_url, photo_item_url, requires_publication, status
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
        'DRAFT'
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

REVOKE ALL ON FUNCTION public.create_transaction_draft_with_items(JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_transaction_draft_with_items(JSONB)
    TO service_role;

CREATE OR REPLACE FUNCTION public.record_transaction_signature(payload JSONB)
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
    v_column TEXT;
BEGIN
    IF v_stage IS NULL
       OR v_stage NOT IN ('inspector', 'recipient', 'verification', 'approval')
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
    IF v_transaction.doc_type NOT IN (
        'TUG3_4_PENERIMAAN',
        'TUG8_MUTASI_KELUAR',
        'TUG9_PEMAKAIAN',
        'TUG10_RETURN'
    ) THEN
        RAISE EXCEPTION 'Document type does not use staged signatures';
    END IF;

    v_column := CASE v_stage
        WHEN 'inspector' THEN 'sig_inspector_url'
        WHEN 'recipient' THEN 'sig_recipient_url'
        WHEN 'verification' THEN 'sig_verification_url'
        WHEN 'approval' THEN 'sig_approval_url'
    END;

    IF v_stage IN ('inspector', 'recipient') AND v_transaction.status <> 'DRAFT'
       OR v_stage = 'verification' AND v_transaction.status <> 'SUBMITTED'
       OR v_stage = 'approval' AND v_transaction.status <> 'VERIFIED'
    THEN
        RAISE EXCEPTION 'Signature is not allowed at the current workflow stage'
            USING ERRCODE = 'P0001';
    END IF;
    IF (to_jsonb(v_transaction)->>v_column) IS NOT NULL THEN
        RAISE EXCEPTION 'This transaction stage has already been signed'
            USING ERRCODE = 'P0001';
    END IF;

    EXECUTE format(
        'UPDATE public.transactions SET %I = $1, updated_at = timezone(''utc''::TEXT, now()) WHERE id = $2',
        v_column
    ) USING v_reference, v_transaction_id;

    INSERT INTO public.transaction_audit_events (
        transaction_id, actor_id, event_type, reason, previous_values, new_values
    )
    VALUES (
        v_transaction_id, v_actor_id, 'SIGNED', v_stage,
        jsonb_build_object('signature', NULL),
        jsonb_build_object('signature', v_reference, 'status', v_transaction.status)
    );

    RETURN jsonb_build_object('id', v_transaction_id, 'stage', v_stage, 'status', v_transaction.status);
END;
$$;

REVOKE ALL ON FUNCTION public.record_transaction_signature(JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_transaction_signature(JSONB)
    TO service_role;

CREATE OR REPLACE FUNCTION public.advance_transaction_workflow(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_transaction_id UUID := NULLIF(payload->>'transaction_id', '')::UUID;
    v_actor_id UUID := NULLIF(payload->>'actor_id', '')::UUID;
    v_action TEXT := payload->>'action';
    v_transaction public.transactions%ROWTYPE;
    v_next_status public.transaction_status;
BEGIN
    SELECT * INTO v_transaction
    FROM public.transactions
    WHERE id = v_transaction_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'P0001';
    END IF;
    IF v_transaction.doc_type NOT IN (
        'TUG3_4_PENERIMAAN',
        'TUG8_MUTASI_KELUAR',
        'TUG9_PEMAKAIAN',
        'TUG10_RETURN'
    ) THEN
        RAISE EXCEPTION 'Document type does not use staged workflow';
    END IF;

    IF v_action = 'SUBMIT' AND v_transaction.status = 'DRAFT' THEN
        IF v_transaction.transaction_date IS NULL
           OR NULLIF(btrim(v_transaction.work_name), '') IS NULL
           OR NULLIF(btrim(v_transaction.function_name), '') IS NULL
           OR NULLIF(btrim(v_transaction.inspector_name), '') IS NULL
           OR NULLIF(btrim(v_transaction.recipient_name), '') IS NULL
           OR v_transaction.sig_inspector_url IS NULL
           OR v_transaction.sig_recipient_url IS NULL
           OR NOT EXISTS (
               SELECT 1 FROM public.transaction_items WHERE transaction_id = v_transaction.id
           )
           OR (v_transaction.doc_type = 'TUG3_4_PENERIMAAN'
               AND v_transaction.target_warehouse_id IS NULL)
           OR (v_transaction.doc_type = 'TUG8_MUTASI_KELUAR'
               AND (v_transaction.source_warehouse_id IS NULL
                   OR v_transaction.target_warehouse_id IS NULL))
           OR (v_transaction.doc_type = 'TUG9_PEMAKAIAN'
               AND (v_transaction.source_warehouse_id IS NULL
                   OR v_transaction.target_unit_id IS NULL))
           OR (v_transaction.doc_type = 'TUG10_RETURN'
               AND (v_transaction.target_warehouse_id IS NULL
                   OR v_transaction.target_unit_id IS NULL))
        THEN
            RAISE EXCEPTION 'Required transaction data and inspector/recipient signatures are incomplete'
                USING ERRCODE = 'P0001';
        END IF;
        v_next_status := 'SUBMITTED';
    ELSIF v_action = 'VERIFY' AND v_transaction.status = 'SUBMITTED'
          AND v_transaction.sig_verification_url IS NOT NULL THEN
        v_next_status := 'VERIFIED';
    ELSIF v_action = 'APPROVE' AND v_transaction.status = 'VERIFIED'
          AND v_transaction.sig_approval_url IS NOT NULL THEN
        v_next_status := 'APPROVED';
    ELSE
        RAISE EXCEPTION 'Workflow requirements are incomplete or the action is out of order'
            USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.transactions
    SET status = v_next_status,
        updated_at = timezone('utc'::TEXT, now())
    WHERE id = v_transaction.id;

    INSERT INTO public.transaction_audit_events (
        transaction_id, actor_id, event_type, reason, previous_values, new_values
    )
    VALUES (
        v_transaction.id, v_actor_id, 'STATUS_CHANGED', v_action,
        jsonb_build_object('status', v_transaction.status),
        jsonb_build_object('status', v_next_status)
    );

    RETURN jsonb_build_object(
        'id', v_transaction.id,
        'doc_number', v_transaction.doc_number,
        'status', v_next_status
    );
END;
$$;

REVOKE ALL ON FUNCTION public.advance_transaction_workflow(JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.advance_transaction_workflow(JSONB)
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
       OR v_transaction.sig_verification_url IS NULL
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

CREATE OR REPLACE FUNCTION public.complete_transaction_publication(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_transaction_id UUID := NULLIF(payload->>'transaction_id', '')::UUID;
    v_actor_id UUID := NULLIF(payload->>'actor_id', '')::UUID;
    v_pdf_reference TEXT := payload->>'pdf_reference';
    v_transaction public.transactions%ROWTYPE;
BEGIN
    SELECT * INTO v_transaction
    FROM public.transactions
    WHERE id = v_transaction_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'P0001';
    END IF;
    IF v_transaction.status <> 'APPROVED'
       OR v_transaction.doc_number IS NULL
       OR v_pdf_reference IS NULL
       OR v_pdf_reference !~ ('^storage://transaction-documents/' || v_transaction_id::TEXT || '/')
    THEN
        RAISE EXCEPTION 'The approved transaction is not ready to be published'
            USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.transactions
    SET pdf_tug_doc_url = v_pdf_reference,
        status = 'COMPLETED',
        updated_at = timezone('utc'::TEXT, now())
    WHERE id = v_transaction.id
    RETURNING * INTO v_transaction;

    INSERT INTO public.transaction_audit_events (
        transaction_id, actor_id, event_type, reason, previous_values, new_values
    )
    VALUES (
        v_transaction.id, v_actor_id, 'PUBLISHED', 'PDF resmi berhasil dibuat',
        jsonb_build_object('status', 'APPROVED'),
        jsonb_build_object('status', 'COMPLETED', 'doc_number', v_transaction.doc_number)
    );

    RETURN jsonb_build_object(
        'id', v_transaction.id,
        'doc_number', v_transaction.doc_number,
        'status', v_transaction.status,
        'pdf_tug_doc_url', v_transaction.pdf_tug_doc_url
    );
END;
$$;

REVOKE ALL ON FUNCTION public.complete_transaction_publication(JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_transaction_publication(JSONB)
    TO service_role;

CREATE OR REPLACE FUNCTION public.update_draft_transaction(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_transaction_id UUID := NULLIF(payload->>'transaction_id', '')::UUID;
    v_actor_id UUID := NULLIF(payload->>'actor_id', '')::UUID;
    v_changes JSONB := payload->'changes';
    v_transaction public.transactions%ROWTYPE;
    v_updated public.transactions%ROWTYPE;
BEGIN
    IF jsonb_typeof(v_changes) IS DISTINCT FROM 'object'
       OR NOT EXISTS (SELECT 1 FROM jsonb_object_keys(v_changes)) THEN
        RAISE EXCEPTION 'Transaction changes are required';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM jsonb_object_keys(v_changes) AS changed(key)
        WHERE changed.key NOT IN (
            'transaction_date', 'target_unit_id', 'vendor_id', 'contract_id',
            'request_reference', 'work_name', 'function_name', 'handed_over_by',
            'recipient_name', 'inspector_name', 'photo_item_url',
            'photo_delivery_order_url', 'notes', 'items'
        )
    ) THEN
        RAISE EXCEPTION 'Transaction contains a field that cannot be changed';
    END IF;

    SELECT * INTO v_transaction
    FROM public.transactions
    WHERE id = v_transaction_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'P0001';
    END IF;
    IF v_transaction.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'Transaction is no longer a draft' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.transactions
    SET
        transaction_date = CASE WHEN v_changes ? 'transaction_date'
            THEN (v_changes->>'transaction_date')::DATE ELSE transaction_date END,
        target_unit_id = CASE WHEN v_changes ? 'target_unit_id'
            THEN NULLIF(v_changes->>'target_unit_id', '')::UUID ELSE target_unit_id END,
        vendor_id = CASE WHEN v_changes ? 'vendor_id'
            THEN NULLIF(v_changes->>'vendor_id', '')::UUID ELSE vendor_id END,
        contract_id = CASE WHEN v_changes ? 'contract_id'
            THEN NULLIF(v_changes->>'contract_id', '')::UUID ELSE contract_id END,
        request_reference = CASE WHEN v_changes ? 'request_reference'
            THEN NULLIF(v_changes->>'request_reference', '') ELSE request_reference END,
        work_name = CASE WHEN v_changes ? 'work_name'
            THEN NULLIF(v_changes->>'work_name', '') ELSE work_name END,
        function_name = CASE WHEN v_changes ? 'function_name'
            THEN NULLIF(v_changes->>'function_name', '') ELSE function_name END,
        handed_over_by = CASE WHEN v_changes ? 'handed_over_by'
            THEN NULLIF(v_changes->>'handed_over_by', '') ELSE handed_over_by END,
        recipient_name = CASE WHEN v_changes ? 'recipient_name'
            THEN NULLIF(v_changes->>'recipient_name', '') ELSE recipient_name END,
        inspector_name = CASE WHEN v_changes ? 'inspector_name'
            THEN NULLIF(v_changes->>'inspector_name', '') ELSE inspector_name END,
        photo_item_url = CASE WHEN v_changes ? 'photo_item_url'
            THEN NULLIF(v_changes->>'photo_item_url', '') ELSE photo_item_url END,
        photo_delivery_order_url = CASE WHEN v_changes ? 'photo_delivery_order_url'
            THEN NULLIF(v_changes->>'photo_delivery_order_url', '') ELSE photo_delivery_order_url END,
        notes = CASE WHEN v_changes ? 'notes'
            THEN NULLIF(v_changes->>'notes', '') ELSE notes END,
        updated_at = timezone('utc'::TEXT, now())
    WHERE id = v_transaction.id
    RETURNING * INTO v_updated;

    IF v_changes ? 'items' THEN
        IF jsonb_typeof(v_changes->'items') IS DISTINCT FROM 'array'
           OR jsonb_array_length(v_changes->'items') NOT BETWEEN 1 AND 100 THEN
            RAISE EXCEPTION 'Transaction must contain between 1 and 100 items';
        END IF;
        DELETE FROM public.transaction_items WHERE transaction_id = v_transaction.id;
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
        FROM jsonb_array_elements(v_changes->'items')
            WITH ORDINALITY AS entry(value, ordinality);
    END IF;

    INSERT INTO public.transaction_audit_events (
        transaction_id, actor_id, event_type, reason, previous_values, new_values
    )
    VALUES (
        v_transaction.id, v_actor_id, 'UPDATED', 'Draft transaction updated',
        jsonb_build_object('status', v_transaction.status),
        jsonb_build_object('status', v_updated.status, 'changed_fields', v_changes - 'items')
    );

    RETURN jsonb_build_object(
        'id', v_updated.id,
        'doc_number', v_updated.doc_number,
        'doc_type', v_updated.doc_type,
        'status', v_updated.status,
        'updated_at', v_updated.updated_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.update_draft_transaction(JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_draft_transaction(JSONB)
    TO service_role;

CREATE OR REPLACE FUNCTION public.cancel_draft_transaction(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_transaction_id UUID := NULLIF(payload->>'transaction_id', '')::UUID;
    v_actor_id UUID := NULLIF(payload->>'actor_id', '')::UUID;
    v_reason TEXT := NULLIF(btrim(payload->>'reason'), '');
    v_transaction public.transactions%ROWTYPE;
    v_cancelled public.transactions%ROWTYPE;
BEGIN
    IF v_reason IS NULL OR length(v_reason) NOT BETWEEN 3 AND 1000 THEN
        RAISE EXCEPTION 'Cancellation reason must contain 3 to 1000 characters';
    END IF;

    SELECT * INTO v_transaction
    FROM public.transactions
    WHERE id = v_transaction_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'P0001';
    END IF;
    IF v_transaction.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'Transaction is no longer a draft' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.transactions
    SET status = 'CANCELLED'::public.transaction_status,
        updated_at = timezone('utc'::TEXT, now())
    WHERE id = v_transaction.id
    RETURNING * INTO v_cancelled;

    INSERT INTO public.transaction_audit_events (
        transaction_id, actor_id, event_type, reason, previous_values, new_values
    )
    VALUES (
        v_transaction.id, v_actor_id, 'CANCELLED', v_reason,
        to_jsonb(v_transaction), to_jsonb(v_cancelled)
    );

    RETURN jsonb_build_object(
        'id', v_cancelled.id,
        'doc_number', v_cancelled.doc_number,
        'doc_type', v_cancelled.doc_type,
        'status', v_cancelled.status,
        'updated_at', v_cancelled.updated_at,
        'cancellation_reason', v_reason
    );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_draft_transaction(JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_draft_transaction(JSONB)
    TO service_role;

CREATE OR REPLACE FUNCTION public.update_inventory_on_transaction()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    t_item RECORD;
    v_warehouse_id UUID;
    v_delta NUMERIC(12, 2);
    v_posting_factor NUMERIC(3, 0);
    v_new_posted BOOLEAN;
    v_old_posted BOOLEAN;
BEGIN
    IF TG_OP <> 'UPDATE' THEN
        RETURN NEW;
    END IF;

    IF NEW.requires_publication THEN
        v_new_posted := NEW.status = 'COMPLETED';
        v_old_posted := OLD.status = 'COMPLETED';
    ELSE
        v_new_posted := NEW.status IN ('APPROVED', 'COMPLETED');
        v_old_posted := OLD.status IN ('APPROVED', 'COMPLETED');
    END IF;

    IF v_new_posted AND NOT v_old_posted THEN
        v_posting_factor := 1;
    ELSIF v_old_posted AND NOT v_new_posted THEN
        v_posting_factor := -1;
    ELSE
        RETURN NEW;
    END IF;

    FOR t_item IN
        SELECT item_id, quantity
        FROM public.transaction_items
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

        INSERT INTO public.inventories (warehouse_id, item_id, current_stock, last_updated)
        VALUES (v_warehouse_id, t_item.item_id, v_delta, now())
        ON CONFLICT (warehouse_id, item_id)
        DO UPDATE SET
            current_stock = inventories.current_stock + EXCLUDED.current_stock,
            last_updated = now();
    END LOOP;

    RETURN NEW;
END;
$$;

NOTIFY pgrst, 'reload schema';
