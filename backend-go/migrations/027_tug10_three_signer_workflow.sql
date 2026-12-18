BEGIN;

ALTER TABLE public.transactions
    ADD COLUMN IF NOT EXISTS tug10_workflow_version smallint,
    ADD COLUMN IF NOT EXISTS tug10_workflow_stage text;

UPDATE public.transactions
SET tug10_workflow_version = 1
WHERE doc_type = 'TUG10_RETURN'
  AND tug10_workflow_version IS NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'transactions_tug10_workflow_version_check'
          AND conrelid = 'public.transactions'::regclass
    ) THEN
        ALTER TABLE public.transactions
            ADD CONSTRAINT transactions_tug10_workflow_version_check
            CHECK (tug10_workflow_version IS NULL OR tug10_workflow_version IN (1, 2));
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'transactions_tug10_workflow_stage_check'
          AND conrelid = 'public.transactions'::regclass
    ) THEN
        ALTER TABLE public.transactions
            ADD CONSTRAINT transactions_tug10_workflow_stage_check
            CHECK (
                tug10_workflow_stage IS NULL
                OR tug10_workflow_stage IN ('inspector', 'warehouse_head', 'approval', 'ready')
            );
    END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.record_tug10_signature(payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_transaction_id uuid := NULLIF(payload->>'transaction_id', '')::uuid;
    v_actor_id uuid := NULLIF(payload->>'actor_id', '')::uuid;
    v_stage text := payload->>'stage';
    v_reference text := payload->>'signature_reference';
    v_transaction public.transactions%ROWTYPE;
    v_actor_role text;
    v_actor_username text;
    v_actor_name text;
    v_column text;
    v_next_stage text;
BEGIN
    IF v_stage IS NULL
       OR v_stage NOT IN ('inspector', 'warehouse_head', 'approval')
       OR v_reference IS NULL
       OR v_reference !~ ('^storage://transaction-signatures/' || v_transaction_id::text || '/')
    THEN
        RAISE EXCEPTION 'TUG-10 signature stage or reference is invalid';
    END IF;

    SELECT *
    INTO v_transaction
    FROM public.transactions
    WHERE id = v_transaction_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'P0001';
    END IF;
    IF v_transaction.doc_type <> 'TUG10_RETURN'
       OR v_transaction.tug10_workflow_version <> 2
    THEN
        RAISE EXCEPTION 'Transaction does not use the three-signer TUG-10 workflow'
            USING ERRCODE = 'P0001';
    END IF;

    SELECT role.role_key,
           account.username,
           COALESCE(NULLIF(btrim(account.full_name), ''), account.username)
    INTO v_actor_role, v_actor_username, v_actor_name
    FROM public.users AS account
    JOIN public.roles AS role ON role.id = account.role_id
    WHERE account.id = v_actor_id
      AND account.is_active;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Active signer account was not found' USING ERRCODE = 'P0001';
    END IF;

    CASE v_stage
    WHEN 'inspector' THEN
        IF v_transaction.status <> 'DRAFT'
           OR v_transaction.sig_inspector_url IS NOT NULL
           OR v_transaction.target_warehouse_id IS NULL
           OR v_actor_role <> 'pemeriksa'
           OR regexp_replace(lower(btrim(v_actor_name)), '\s+', ' ', 'g')
                <> regexp_replace(lower(btrim(COALESCE(v_transaction.inspector_name, ''))), '\s+', ' ', 'g')
           OR NOT (
                EXISTS (
                    SELECT 1 FROM public.users AS account
                    WHERE account.id = v_actor_id
                      AND account.primary_warehouse_id = v_transaction.target_warehouse_id
                )
                OR EXISTS (
                    SELECT 1 FROM public.warehouse_officers AS officer
                    WHERE officer.user_id = v_actor_id
                      AND officer.warehouse_id = v_transaction.target_warehouse_id
                      AND officer.position_type = 'PEMERIKSA'
                      AND officer.is_active
                )
                OR EXISTS (
                    SELECT 1 FROM public.global_warehouse_officer_roles AS global_role
                    WHERE global_role.user_id = v_actor_id
                      AND global_role.position_type = 'PEMERIKSA'
                      AND global_role.is_active
                )
           )
        THEN
            RAISE EXCEPTION 'Account is not the assigned TUG-10 inspector'
                USING ERRCODE = 'P0001';
        END IF;
        v_column := 'sig_inspector_url';
        v_next_stage := 'warehouse_head';

    WHEN 'warehouse_head' THEN
        IF v_transaction.status <> 'DRAFT'
           OR v_transaction.sig_inspector_url IS NULL
           OR v_transaction.sig_warehouse_head_url IS NOT NULL
           OR v_transaction.target_warehouse_id IS NULL
           OR lower(btrim(v_actor_username)) <> 'sofyan.hartopo'
           OR v_actor_role <> 'pic_gudang'
           OR NOT (
                EXISTS (
                    SELECT 1 FROM public.users AS account
                    WHERE account.id = v_actor_id
                      AND account.primary_warehouse_id = v_transaction.target_warehouse_id
                )
                OR EXISTS (
                    SELECT 1 FROM public.warehouse_officers AS officer
                    WHERE officer.user_id = v_actor_id
                      AND officer.warehouse_id = v_transaction.target_warehouse_id
                      AND officer.position_type = 'PIC_GUDANG'
                      AND officer.is_active
                )
                OR EXISTS (
                    SELECT 1 FROM public.global_warehouse_officer_roles AS global_role
                    WHERE global_role.user_id = v_actor_id
                      AND global_role.position_type = 'PIC_GUDANG'
                      AND global_role.is_active
                )
           )
        THEN
            RAISE EXCEPTION 'Only sofyan.hartopo assigned to the receiving warehouse can sign as TUG-10 warehouse head'
                USING ERRCODE = 'P0001';
        END IF;
        v_column := 'sig_warehouse_head_url';
        v_next_stage := 'ready';

    WHEN 'approval' THEN
        IF v_transaction.status <> 'VERIFIED'
           OR v_transaction.sig_inspector_url IS NULL
           OR v_transaction.sig_warehouse_head_url IS NULL
           OR v_transaction.sig_approval_url IS NOT NULL
           OR v_transaction.target_warehouse_id IS NULL
           OR v_actor_role <> 'manager'
           OR NOT (
                EXISTS (
                    SELECT 1 FROM public.users AS account
                    WHERE account.id = v_actor_id
                      AND account.primary_warehouse_id = v_transaction.target_warehouse_id
                )
                OR EXISTS (
                    SELECT 1 FROM public.warehouse_officers AS officer
                    WHERE officer.user_id = v_actor_id
                      AND officer.warehouse_id = v_transaction.target_warehouse_id
                      AND officer.position_type IN ('MANAGER', 'MANAGER_UNIT')
                      AND officer.is_active
                )
                OR EXISTS (
                    SELECT 1 FROM public.global_warehouse_officer_roles AS global_role
                    WHERE global_role.user_id = v_actor_id
                      AND global_role.position_type IN ('MANAGER', 'MANAGER_UNIT')
                      AND global_role.is_active
                )
           )
        THEN
            RAISE EXCEPTION 'Manager is not assigned to the receiving warehouse or the TUG-10 is not ready for approval'
                USING ERRCODE = 'P0001';
        END IF;
        v_column := 'sig_approval_url';
        v_next_stage := 'ready';
    END CASE;

    EXECUTE format(
        'UPDATE public.transactions
         SET %I = $1, tug10_workflow_stage = $2, updated_at = timezone(''utc''::text, now())
         WHERE id = $3',
        v_column
    ) USING v_reference, v_next_stage, v_transaction_id;

    INSERT INTO public.transaction_audit_events (
        transaction_id, actor_id, event_type, reason, previous_values, new_values
    )
    VALUES (
        v_transaction_id, v_actor_id, 'SIGNED', v_stage,
        jsonb_build_object('workflow_stage', v_stage, 'status', v_transaction.status),
        jsonb_build_object('signature', v_reference, 'workflow_stage', v_next_stage, 'status', v_transaction.status)
    );

    RETURN jsonb_build_object(
        'id', v_transaction_id,
        'stage', v_stage,
        'workflow_stage', v_next_stage,
        'status', v_transaction.status
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.record_tug10_signature(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_tug10_signature(jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.submit_tug10_transaction(payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_transaction_id uuid := NULLIF(payload->>'transaction_id', '')::uuid;
    v_actor_id uuid := NULLIF(payload->>'actor_id', '')::uuid;
    v_transaction public.transactions%ROWTYPE;
    v_actor_role text;
BEGIN
    SELECT *
    INTO v_transaction
    FROM public.transactions
    WHERE id = v_transaction_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'P0001';
    END IF;
    IF v_transaction.doc_type <> 'TUG10_RETURN'
       OR v_transaction.tug10_workflow_version <> 2
       OR v_transaction.status <> 'DRAFT'
    THEN
        RAISE EXCEPTION 'TUG-10 draft is not eligible for submission' USING ERRCODE = 'P0001';
    END IF;
    IF v_transaction.transaction_date IS NULL
       OR NULLIF(btrim(v_transaction.work_name), '') IS NULL
       OR NULLIF(btrim(v_transaction.function_name), '') IS NULL
       OR NULLIF(btrim(v_transaction.inspector_name), '') IS NULL
       OR NULLIF(btrim(v_transaction.recipient_name), '') IS NULL
       OR v_transaction.target_warehouse_id IS NULL
       OR v_transaction.target_unit_id IS NULL
       OR v_transaction.sig_inspector_url IS NULL
       OR v_transaction.sig_warehouse_head_url IS NULL
       OR NOT EXISTS (
           SELECT 1 FROM public.transaction_items WHERE transaction_id = v_transaction.id
       )
    THEN
        RAISE EXCEPTION 'Required TUG-10 data and inspector/warehouse-head signatures are incomplete'
            USING ERRCODE = 'P0001';
    END IF;

    SELECT role.role_key
    INTO v_actor_role
    FROM public.users AS account
    JOIN public.roles AS role ON role.id = account.role_id
    WHERE account.id = v_actor_id
      AND account.is_active
      AND role.role_key IN ('pic_gudang', 'lapangan')
      AND (
          account.primary_warehouse_id = v_transaction.target_warehouse_id
          OR EXISTS (
              SELECT 1 FROM public.warehouse_officers AS officer
              WHERE officer.user_id = account.id
                AND officer.warehouse_id = v_transaction.target_warehouse_id
                AND officer.is_active
          )
          OR EXISTS (
              SELECT 1 FROM public.global_warehouse_officer_roles AS global_role
              WHERE global_role.user_id = account.id
                AND global_role.is_active
          )
      );
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Only an authorized PIC Gudang or field officer can submit TUG-10'
            USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.transactions
    SET status = 'VERIFIED'::public.transaction_status,
        tug10_workflow_stage = 'approval',
        updated_at = timezone('utc'::text, now())
    WHERE id = v_transaction.id
    RETURNING * INTO v_transaction;

    INSERT INTO public.transaction_audit_events (
        transaction_id, actor_id, event_type, reason, previous_values, new_values
    )
    VALUES (
        v_transaction.id, v_actor_id, 'STATUS_CHANGED', 'SUBMIT_TO_MANAGER',
        jsonb_build_object('status', 'DRAFT'),
        jsonb_build_object('status', 'VERIFIED', 'workflow_stage', 'approval')
    );

    RETURN jsonb_build_object(
        'id', v_transaction.id,
        'doc_number', v_transaction.doc_number,
        'status', v_transaction.status
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.submit_tug10_transaction(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_tug10_transaction(jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.prepare_tug10_publication(payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_transaction_id uuid := NULLIF(payload->>'transaction_id', '')::uuid;
    v_transaction public.transactions%ROWTYPE;
    v_sequence bigint;
BEGIN
    SELECT *
    INTO v_transaction
    FROM public.transactions
    WHERE id = v_transaction_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Transaction not found' USING ERRCODE = 'P0001';
    END IF;
    IF v_transaction.doc_type <> 'TUG10_RETURN'
       OR v_transaction.tug10_workflow_version <> 2
       OR v_transaction.status <> 'APPROVED'
       OR v_transaction.sig_inspector_url IS NULL
       OR v_transaction.sig_warehouse_head_url IS NULL
       OR v_transaction.sig_approval_url IS NULL
    THEN
        RAISE EXCEPTION 'All three TUG-10 signatures and manager approval are required before publication'
            USING ERRCODE = 'P0001';
    END IF;

    IF v_transaction.doc_number IS NULL THEN
        INSERT INTO public.transaction_document_counters AS counters (doc_type, last_number)
        SELECT
            v_transaction.doc_type,
            COALESCE(MAX(
                CASE
                    WHEN tx.doc_number ~ '^TUG10-[0-9]{4}-[0-9]+$'
                        THEN split_part(tx.doc_number, '-', 3)::bigint
                    WHEN tx.doc_number ~ '^TUG10-[0-9]+$'
                        THEN split_part(tx.doc_number, '-', 2)::bigint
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
        SET doc_number = 'TUG10-' ||
            EXTRACT(YEAR FROM CURRENT_DATE)::integer || '-' ||
            LPAD(v_sequence::text, 5, '0')
        WHERE id = v_transaction.id
        RETURNING * INTO v_transaction;
    END IF;

    RETURN to_jsonb(v_transaction);
END;
$function$;

REVOKE ALL ON FUNCTION public.prepare_tug10_publication(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_tug10_publication(jsonb) TO service_role;

COMMIT;
