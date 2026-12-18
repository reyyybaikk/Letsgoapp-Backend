BEGIN;

ALTER TABLE public.transactions
    ADD COLUMN IF NOT EXISTS creator_auto_signatures_applied_at timestamptz;

CREATE OR REPLACE FUNCTION public.initialize_tug9_creator_workflow()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF NEW.doc_type = 'TUG9_PEMAKAIAN'
       AND NEW.tug9_workflow_version IS NULL
    THEN
        NEW.tug9_workflow_version := 2;
        NEW.tug9_workflow_stage := 'warehouse_head';
    END IF;
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_initialize_tug9_creator_workflow ON public.transactions;
CREATE TRIGGER trg_initialize_tug9_creator_workflow
BEFORE INSERT ON public.transactions
FOR EACH ROW
EXECUTE FUNCTION public.initialize_tug9_creator_workflow();

CREATE OR REPLACE FUNCTION public.normalize_creator_auto_signature_workflow()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF NEW.status = 'NEEDS_CORRECTION' THEN
        RETURN NEW;
    END IF;

    IF NEW.doc_type IN ('TUG3_4_PENERIMAAN', 'TUG9_PEMAKAIAN')
       AND NEW.tug9_workflow_version = 2
    THEN
        NEW.tug9_workflow_stage := CASE
            WHEN NEW.sig_warehouse_head_url IS NULL THEN 'warehouse_head'
            WHEN NEW.sig_inspector_url IS NULL THEN 'inspector'
            WHEN NEW.sig_recipient_url IS NULL THEN 'recipient'
            WHEN NEW.sig_approval_url IS NULL THEN 'approval'
            ELSE 'ready'
        END;
        IF NEW.tug9_workflow_stage = 'ready' THEN
            NEW.status := 'APPROVED'::public.transaction_status;
        END IF;
    ELSIF NEW.doc_type = 'TUG8_MUTASI_KELUAR'
       AND NEW.tug8_workflow_version = 2
    THEN
        NEW.tug8_workflow_stage := CASE
            WHEN NEW.sig_warehouse_head_url IS NULL THEN 'warehouse_head'
            WHEN NEW.sig_inspector_url IS NULL THEN 'inspector'
            WHEN NEW.sig_recipient_url IS NULL THEN 'recipient'
            WHEN NEW.sig_approval_url IS NULL THEN 'approval'
            ELSE 'ready'
        END;
        IF NEW.tug8_workflow_stage = 'ready' THEN
            NEW.status := 'APPROVED'::public.transaction_status;
        END IF;
    ELSIF NEW.doc_type = 'TUG10_RETURN'
       AND NEW.tug10_workflow_version = 2
    THEN
        IF NEW.status = 'VERIFIED' THEN
            IF NEW.sig_approval_url IS NOT NULL THEN
                NEW.tug10_workflow_stage := 'ready';
            ELSE
                NEW.tug10_workflow_stage := 'approval';
            END IF;
        ELSIF NEW.status = 'APPROVED' THEN
            NEW.tug10_workflow_stage := 'ready';
        ELSE
            NEW.tug10_workflow_stage := CASE
                WHEN NEW.sig_inspector_url IS NULL THEN 'inspector'
                WHEN NEW.sig_warehouse_head_url IS NULL THEN 'warehouse_head'
                ELSE 'ready'
            END;
        END IF;
    END IF;

    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_normalize_creator_auto_signature_workflow
    ON public.transactions;
CREATE TRIGGER trg_normalize_creator_auto_signature_workflow
BEFORE INSERT OR UPDATE OF
    doc_type,
    status,
    tug9_workflow_version,
    tug8_workflow_version,
    tug10_workflow_version,
    sig_warehouse_head_url,
    sig_inspector_url,
    sig_recipient_url,
    sig_approval_url
ON public.transactions
FOR EACH ROW
EXECUTE FUNCTION public.normalize_creator_auto_signature_workflow();

CREATE OR REPLACE FUNCTION public.normalize_creator_signature_audit_event()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_doc_type public.transaction_doc_type;
    v_status public.transaction_status;
    v_tug9_version smallint;
    v_tug8_version smallint;
    v_tug10_version smallint;
    v_tug9_stage text;
    v_tug8_stage text;
    v_tug10_stage text;
    v_correction_stage text;
    v_stage text;
BEGIN
    IF NEW.event_type <> 'SIGNED'
       OR NEW.reason IS NULL
       OR NEW.reason NOT IN ('warehouse_head', 'inspector', 'recipient', 'approval')
    THEN
        RETURN NEW;
    END IF;

    SELECT doc_type, status, tug9_workflow_version, tug8_workflow_version,
           tug10_workflow_version, tug9_workflow_stage, tug8_workflow_stage,
           tug10_workflow_stage, correction_stage
    INTO v_doc_type, v_status, v_tug9_version, v_tug8_version,
         v_tug10_version, v_tug9_stage, v_tug8_stage, v_tug10_stage,
         v_correction_stage
    FROM public.transactions
    WHERE id = NEW.transaction_id;
    IF NOT FOUND THEN
        RETURN NEW;
    END IF;

    IF v_status = 'NEEDS_CORRECTION' THEN
        v_stage := COALESCE(v_correction_stage, v_tug9_stage, v_tug8_stage, v_tug10_stage);
    ELSIF v_doc_type IN ('TUG3_4_PENERIMAAN', 'TUG9_PEMAKAIAN') AND v_tug9_version = 2 THEN
        v_stage := v_tug9_stage;
    ELSIF v_doc_type = 'TUG8_MUTASI_KELUAR' AND v_tug8_version = 2 THEN
        v_stage := v_tug8_stage;
    ELSIF v_doc_type = 'TUG10_RETURN' AND v_tug10_version = 2 THEN
        v_stage := v_tug10_stage;
    ELSE
        RETURN NEW;
    END IF;

    NEW.new_values := COALESCE(NEW.new_values, '{}'::jsonb) ||
        jsonb_build_object('workflow_stage', v_stage, 'status', v_status);
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_normalize_creator_signature_audit_event
    ON public.transaction_audit_events;
CREATE TRIGGER trg_normalize_creator_signature_audit_event
BEFORE INSERT ON public.transaction_audit_events
FOR EACH ROW
EXECUTE FUNCTION public.normalize_creator_signature_audit_event();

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
    v_next_status public.transaction_status;
    v_next_stage text;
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

    v_next_status := CASE
        WHEN v_transaction.sig_approval_url IS NOT NULL
            THEN 'APPROVED'::public.transaction_status
        ELSE 'VERIFIED'::public.transaction_status
    END;
    v_next_stage := CASE
        WHEN v_next_status = 'APPROVED'::public.transaction_status THEN 'ready'
        ELSE 'approval'
    END;

    UPDATE public.transactions
    SET status = v_next_status,
        tug10_workflow_stage = v_next_stage,
        updated_at = timezone('utc'::text, now())
    WHERE id = v_transaction.id
    RETURNING * INTO v_transaction;

    INSERT INTO public.transaction_audit_events (
        transaction_id, actor_id, event_type, reason, previous_values, new_values
    )
    VALUES (
        v_transaction.id, v_actor_id, 'STATUS_CHANGED', 'SUBMIT_TO_MANAGER',
        jsonb_build_object('status', 'DRAFT'),
        jsonb_build_object('status', v_next_status, 'workflow_stage', v_next_stage)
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

COMMIT;
