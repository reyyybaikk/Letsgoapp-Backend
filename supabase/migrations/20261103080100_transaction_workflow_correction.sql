ALTER TABLE public.transactions
    ADD COLUMN IF NOT EXISTS correction_resume_status public.transaction_status,
    ADD COLUMN IF NOT EXISTS correction_stage TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'transactions_correction_resume_status_check'
          AND conrelid = 'public.transactions'::regclass
    ) THEN
        ALTER TABLE public.transactions
            ADD CONSTRAINT transactions_correction_resume_status_check
            CHECK (
                correction_resume_status IS NULL
                OR correction_resume_status IN ('DRAFT', 'SUBMITTED', 'VERIFIED')
            );
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'transactions_correction_stage_check'
          AND conrelid = 'public.transactions'::regclass
    ) THEN
        ALTER TABLE public.transactions
            ADD CONSTRAINT transactions_correction_stage_check
            CHECK (
                correction_stage IS NULL
                OR correction_stage IN ('inspector', 'recipient', 'verification', 'approval')
            );
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.return_approved_transaction_for_correction(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_transaction_id UUID := NULLIF(payload->>'transaction_id', '')::UUID;
    v_actor_id UUID := NULLIF(payload->>'actor_id', '')::UUID;
    v_reason TEXT := NULLIF(btrim(payload->>'reason'), '');
    v_transaction public.transactions%ROWTYPE;
    v_first_missing_stage TEXT;
    v_resume_status public.transaction_status;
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
    IF v_transaction.status <> 'APPROVED' THEN
        RAISE EXCEPTION 'Only approved transactions can be returned for correction'
            USING ERRCODE = 'P0001';
    END IF;
    IF v_transaction.doc_type NOT IN (
        'TUG3_4_PENERIMAAN',
        'TUG8_MUTASI_KELUAR',
        'TUG9_PEMAKAIAN',
        'TUG10_RETURN'
    ) THEN
        RAISE EXCEPTION 'Document type does not use staged workflow';
    END IF;

    v_first_missing_stage := CASE
        WHEN v_transaction.sig_inspector_url IS NULL THEN 'inspector'
        WHEN v_transaction.sig_recipient_url IS NULL THEN 'recipient'
        WHEN v_transaction.sig_verification_url IS NULL THEN 'verification'
        WHEN v_transaction.sig_approval_url IS NULL THEN 'approval'
        ELSE NULL
    END;
    IF v_first_missing_stage IS NULL THEN
        RAISE EXCEPTION 'All required signatures are present; correction is not needed'
            USING ERRCODE = 'P0001';
    END IF;

    v_resume_status := CASE v_first_missing_stage
        WHEN 'inspector' THEN 'DRAFT'::public.transaction_status
        WHEN 'recipient' THEN 'DRAFT'::public.transaction_status
        WHEN 'verification' THEN 'SUBMITTED'::public.transaction_status
        WHEN 'approval' THEN 'VERIFIED'::public.transaction_status
    END;

    UPDATE public.transactions
    SET status = 'NEEDS_CORRECTION'::public.transaction_status,
        correction_resume_status = v_resume_status,
        correction_stage = v_first_missing_stage,
        sig_inspector_url = CASE
            WHEN v_first_missing_stage = 'inspector' THEN NULL
            ELSE sig_inspector_url
        END,
        sig_recipient_url = CASE
            WHEN v_first_missing_stage IN ('inspector', 'recipient') THEN NULL
            ELSE sig_recipient_url
        END,
        sig_verification_url = CASE
            WHEN v_first_missing_stage IN ('inspector', 'recipient', 'verification') THEN NULL
            ELSE sig_verification_url
        END,
        sig_approval_url = NULL,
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
        'RETURN_FOR_CORRECTION: ' || v_reason,
        jsonb_build_object(
            'status', v_transaction.status,
            'sig_inspector_url', v_transaction.sig_inspector_url,
            'sig_recipient_url', v_transaction.sig_recipient_url,
            'sig_verification_url', v_transaction.sig_verification_url,
            'sig_approval_url', v_transaction.sig_approval_url,
            'pdf_tug_doc_url', v_transaction.pdf_tug_doc_url
        ),
        jsonb_build_object(
            'status', v_updated.status,
            'correction_stage', v_first_missing_stage,
            'correction_resume_status', v_resume_status
        )
    );

    RETURN jsonb_build_object(
        'id', v_updated.id,
        'doc_number', v_updated.doc_number,
        'status', v_updated.status,
        'correction_stage', v_updated.correction_stage,
        'correction_resume_status', v_updated.correction_resume_status
    );
END;
$$;

REVOKE ALL ON FUNCTION public.return_approved_transaction_for_correction(JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.return_approved_transaction_for_correction(JSONB)
    TO service_role;

CREATE OR REPLACE FUNCTION public.record_transaction_correction_signature(payload JSONB)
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
    v_next_stage TEXT;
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
    IF v_transaction.status <> 'NEEDS_CORRECTION'
       OR v_transaction.correction_stage IS DISTINCT FROM v_stage
    THEN
        RAISE EXCEPTION 'Signature is not the active correction stage'
            USING ERRCODE = 'P0001';
    END IF;
    IF v_stage = 'inspector' AND NULLIF(btrim(v_transaction.inspector_name), '') IS NULL
       OR v_stage = 'recipient' AND NULLIF(btrim(v_transaction.recipient_name), '') IS NULL
    THEN
        RAISE EXCEPTION 'Assigned inspector and recipient names are required'
            USING ERRCODE = 'P0001';
    END IF;

    v_column := CASE v_stage
        WHEN 'inspector' THEN 'sig_inspector_url'
        WHEN 'recipient' THEN 'sig_recipient_url'
        WHEN 'verification' THEN 'sig_verification_url'
        WHEN 'approval' THEN 'sig_approval_url'
    END;

    EXECUTE format(
        'UPDATE public.transactions SET %I = $1, updated_at = timezone(''utc''::TEXT, now()) WHERE id = $2',
        v_column
    ) USING v_reference, v_transaction_id;

    IF v_transaction.correction_resume_status = 'DRAFT'
       AND v_stage = 'inspector'
    THEN
        v_next_stage := 'recipient';
    END IF;

    UPDATE public.transactions
    SET correction_stage = v_next_stage
    WHERE id = v_transaction_id;

    INSERT INTO public.transaction_audit_events (
        transaction_id, actor_id, event_type, reason, previous_values, new_values
    )
    VALUES (
        v_transaction_id,
        v_actor_id,
        'SIGNED',
        'CORRECTION: ' || v_stage,
        jsonb_build_object('signature', NULL, 'status', v_transaction.status),
        jsonb_build_object('signature', v_reference, 'correction_stage', v_next_stage)
    );

    RETURN jsonb_build_object(
        'id', v_transaction_id,
        'stage', v_stage,
        'status', v_transaction.status,
        'correction_stage', v_next_stage
    );
END;
$$;

REVOKE ALL ON FUNCTION public.record_transaction_correction_signature(JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_transaction_correction_signature(JSONB)
    TO service_role;

CREATE OR REPLACE FUNCTION public.resume_transaction_correction(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_transaction_id UUID := NULLIF(payload->>'transaction_id', '')::UUID;
    v_actor_id UUID := NULLIF(payload->>'actor_id', '')::UUID;
    v_transaction public.transactions%ROWTYPE;
    v_next_status public.transaction_status;
    v_action TEXT;
BEGIN
    SELECT * INTO v_transaction
    FROM public.transactions
    WHERE id = v_transaction_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'P0001';
    END IF;
    IF v_transaction.status <> 'NEEDS_CORRECTION'
       OR v_transaction.correction_stage IS NOT NULL
       OR v_transaction.correction_resume_status IS NULL
    THEN
        RAISE EXCEPTION 'Correction requirements are incomplete'
            USING ERRCODE = 'P0001';
    END IF;

    IF v_transaction.correction_resume_status = 'DRAFT' THEN
        IF v_transaction.sig_inspector_url IS NULL
           OR v_transaction.sig_recipient_url IS NULL
           OR NULLIF(btrim(v_transaction.inspector_name), '') IS NULL
           OR NULLIF(btrim(v_transaction.recipient_name), '') IS NULL
           OR NOT EXISTS (
               SELECT 1 FROM public.transaction_items WHERE transaction_id = v_transaction.id
           )
        THEN
            RAISE EXCEPTION 'Inspector and recipient signatures and transaction details are incomplete'
                USING ERRCODE = 'P0001';
        END IF;
        v_next_status := 'SUBMITTED';
        v_action := 'RESUBMIT_CORRECTION';
    ELSIF v_transaction.correction_resume_status = 'SUBMITTED'
          AND v_transaction.sig_verification_url IS NOT NULL THEN
        v_next_status := 'VERIFIED';
        v_action := 'VERIFY_CORRECTION';
    ELSIF v_transaction.correction_resume_status = 'VERIFIED'
          AND v_transaction.sig_approval_url IS NOT NULL THEN
        v_next_status := 'APPROVED';
        v_action := 'APPROVE_CORRECTION';
    ELSE
        RAISE EXCEPTION 'Correction signature is incomplete'
            USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.transactions
    SET status = v_next_status,
        correction_resume_status = NULL,
        correction_stage = NULL,
        updated_at = timezone('utc'::TEXT, now())
    WHERE id = v_transaction.id;

    INSERT INTO public.transaction_audit_events (
        transaction_id, actor_id, event_type, reason, previous_values, new_values
    )
    VALUES (
        v_transaction.id,
        v_actor_id,
        'STATUS_CHANGED',
        v_action,
        jsonb_build_object(
            'status', v_transaction.status,
            'correction_resume_status', v_transaction.correction_resume_status
        ),
        jsonb_build_object('status', v_next_status)
    );

    RETURN jsonb_build_object(
        'id', v_transaction.id,
        'doc_number', v_transaction.doc_number,
        'status', v_next_status
    );
END;
$$;

REVOKE ALL ON FUNCTION public.resume_transaction_correction(JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resume_transaction_correction(JSONB)
    TO service_role;
