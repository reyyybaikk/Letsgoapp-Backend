BEGIN;

CREATE OR REPLACE FUNCTION public.normalize_creator_auto_signature_workflow()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF NEW.status = 'NEEDS_CORRECTION' THEN
        RETURN NEW;
    END IF;

    IF NEW.doc_type = 'TUG3_4_PENERIMAAN'
       AND NEW.tug9_workflow_version = 2
    THEN
        NEW.tug9_workflow_stage := CASE
            WHEN NEW.sig_warehouse_head_url IS NULL THEN 'warehouse_head'
            WHEN NEW.sig_inspector_url IS NULL THEN 'inspector'
            WHEN NEW.sig_approval_url IS NULL THEN 'approval'
            ELSE 'ready'
        END;
        IF NEW.tug9_workflow_stage = 'ready' THEN
            NEW.status := 'APPROVED'::public.transaction_status;
        END IF;
    ELSIF NEW.doc_type = 'TUG9_PEMAKAIAN'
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

COMMIT;
