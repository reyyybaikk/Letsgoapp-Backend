CREATE TABLE IF NOT EXISTS public.transaction_audit_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    transaction_id UUID NOT NULL REFERENCES public.transactions(id) ON DELETE CASCADE,
    actor_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
    event_type VARCHAR(30) NOT NULL CHECK (event_type IN ('UPDATED', 'CANCELLED')),
    reason TEXT,
    previous_values JSONB NOT NULL DEFAULT '{}'::JSONB,
    new_values JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::TEXT, now())
);

CREATE INDEX IF NOT EXISTS idx_transaction_audit_events_tx_created
    ON public.transaction_audit_events(transaction_id, created_at DESC);

ALTER TABLE public.transaction_audit_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.transaction_audit_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.transaction_audit_events TO service_role;

CREATE OR REPLACE FUNCTION public.update_submitted_transaction(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_transaction_id UUID;
    v_actor_id UUID;
    v_changes JSONB;
    v_transaction public.transactions%ROWTYPE;
    v_updated public.transactions%ROWTYPE;
    v_old_items JSONB;
    v_new_items JSONB;
BEGIN
    IF jsonb_typeof(payload) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Transaction update payload must be an object';
    END IF;

    v_transaction_id := NULLIF(payload->>'transaction_id', '')::UUID;
    v_actor_id := NULLIF(payload->>'actor_id', '')::UUID;
    v_changes := payload->'changes';
    IF jsonb_typeof(v_changes) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Transaction changes must be an object';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_object_keys(v_changes)) THEN
        RAISE EXCEPTION 'No transaction changes were provided';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM jsonb_object_keys(v_changes) AS changed(key)
        WHERE changed.key NOT IN (
            'transaction_date', 'target_unit_id', 'vendor_id', 'contract_id',
            'request_reference', 'work_name', 'function_name', 'handed_over_by',
            'recipient_name', 'inspector_name', 'sig_inspector_url',
            'sig_recipient_url', 'sig_verification_url', 'sig_approval_url',
            'photo_item_url', 'photo_delivery_order_url', 'pdf_tug_doc_url',
            'notes', 'items'
        )
    ) THEN
        RAISE EXCEPTION 'Transaction contains a field that cannot be changed';
    END IF;

    SELECT *
    INTO v_transaction
    FROM public.transactions
    WHERE id = v_transaction_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'P0001';
    END IF;
    IF v_transaction.status <> 'SUBMITTED' THEN
        RAISE EXCEPTION 'Transaction must still be SUBMITTED' USING ERRCODE = 'P0001';
    END IF;

    SELECT COALESCE(
        jsonb_agg(to_jsonb(item) - 'transaction_id' ORDER BY item.item_index),
        '[]'::JSONB
    )
    INTO v_old_items
    FROM public.transaction_items AS item
    WHERE item.transaction_id = v_transaction.id;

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
        sig_inspector_url = CASE WHEN v_changes ? 'sig_inspector_url'
            THEN NULLIF(v_changes->>'sig_inspector_url', '') ELSE sig_inspector_url END,
        sig_recipient_url = CASE WHEN v_changes ? 'sig_recipient_url'
            THEN NULLIF(v_changes->>'sig_recipient_url', '') ELSE sig_recipient_url END,
        sig_verification_url = CASE WHEN v_changes ? 'sig_verification_url'
            THEN NULLIF(v_changes->>'sig_verification_url', '') ELSE sig_verification_url END,
        sig_approval_url = CASE WHEN v_changes ? 'sig_approval_url'
            THEN NULLIF(v_changes->>'sig_approval_url', '') ELSE sig_approval_url END,
        photo_item_url = CASE WHEN v_changes ? 'photo_item_url'
            THEN NULLIF(v_changes->>'photo_item_url', '') ELSE photo_item_url END,
        photo_delivery_order_url = CASE WHEN v_changes ? 'photo_delivery_order_url'
            THEN NULLIF(v_changes->>'photo_delivery_order_url', '') ELSE photo_delivery_order_url END,
        pdf_tug_doc_url = CASE WHEN v_changes ? 'pdf_tug_doc_url'
            THEN NULLIF(v_changes->>'pdf_tug_doc_url', '') ELSE pdf_tug_doc_url END,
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

        DELETE FROM public.transaction_items
        WHERE transaction_id = v_transaction.id;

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

    SELECT COALESCE(
        jsonb_agg(to_jsonb(item) - 'transaction_id' ORDER BY item.item_index),
        '[]'::JSONB
    )
    INTO v_new_items
    FROM public.transaction_items AS item
    WHERE item.transaction_id = v_transaction.id;

    INSERT INTO public.transaction_audit_events (
        transaction_id, actor_id, event_type, previous_values, new_values
    )
    VALUES (
        v_transaction.id,
        v_actor_id,
        'UPDATED',
        to_jsonb(v_transaction) || jsonb_build_object('items', v_old_items),
        to_jsonb(v_updated) || jsonb_build_object('items', v_new_items)
    );

    RETURN jsonb_build_object(
        'id', v_updated.id,
        'doc_number', v_updated.doc_number,
        'doc_type', v_updated.doc_type,
        'status', v_updated.status,
        'transaction_date', v_updated.transaction_date,
        'updated_at', v_updated.updated_at
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_submitted_transaction(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_transaction_id UUID;
    v_actor_id UUID;
    v_reason TEXT;
    v_transaction public.transactions%ROWTYPE;
    v_cancelled public.transactions%ROWTYPE;
BEGIN
    IF jsonb_typeof(payload) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Transaction cancellation payload must be an object';
    END IF;

    v_transaction_id := NULLIF(payload->>'transaction_id', '')::UUID;
    v_actor_id := NULLIF(payload->>'actor_id', '')::UUID;
    v_reason := NULLIF(btrim(payload->>'reason'), '');
    IF v_reason IS NULL OR length(v_reason) NOT BETWEEN 3 AND 1000 THEN
        RAISE EXCEPTION 'Cancellation reason must contain 3 to 1000 characters';
    END IF;

    SELECT *
    INTO v_transaction
    FROM public.transactions
    WHERE id = v_transaction_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'P0001';
    END IF;
    IF v_transaction.status <> 'SUBMITTED' THEN
        RAISE EXCEPTION 'Transaction must still be SUBMITTED' USING ERRCODE = 'P0001';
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
        v_transaction.id,
        v_actor_id,
        'CANCELLED',
        v_reason,
        to_jsonb(v_transaction),
        to_jsonb(v_cancelled)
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

REVOKE ALL ON FUNCTION public.update_submitted_transaction(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_submitted_transaction(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_submitted_transaction(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_submitted_transaction(JSONB) TO service_role;

NOTIFY pgrst, 'reload schema';
