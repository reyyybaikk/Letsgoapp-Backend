CREATE TABLE IF NOT EXISTS public.transaction_workflow_manager_assignments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    doc_type public.transaction_doc_type NOT NULL,
    warehouse_id UUID NOT NULL REFERENCES public.warehouses(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    work_name TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::TEXT, now()),
    CONSTRAINT transaction_workflow_manager_assignments_unique
        UNIQUE (doc_type, warehouse_id, user_id, work_name)
);

ALTER TABLE public.transaction_workflow_manager_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.transaction_workflow_manager_assignments
    FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.transaction_workflow_manager_assignments TO service_role;

CREATE OR REPLACE FUNCTION public.manager_has_tug9_work_assignment(
    p_user_id UUID,
    p_warehouse_id UUID,
    p_work_name TEXT
)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.transaction_workflow_manager_assignments AS assignment
        JOIN public.users AS user_account ON user_account.id = assignment.user_id
        JOIN public.roles AS user_role ON user_role.id = user_account.role_id
        WHERE assignment.doc_type = 'TUG9_PEMAKAIAN'
          AND assignment.warehouse_id = p_warehouse_id
          AND assignment.user_id = p_user_id
          AND assignment.is_active
          AND user_account.is_active
          AND user_role.role_key = 'manager'
          AND lower(btrim(assignment.work_name)) = lower(btrim(p_work_name))
    );
$$;

REVOKE ALL ON FUNCTION public.manager_has_tug9_work_assignment(UUID, UUID, TEXT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.manager_has_tug9_work_assignment(UUID, UUID, TEXT)
    TO service_role;

DO $$
DECLARE
    v_upkal2_id UUID;
    v_banjarmasin_id UUID;
    v_manager_role_id INTEGER;
    v_manager_id UUID;
    v_manager_count INTEGER;
    v_officer_id UUID;
    v_officer_user_id UUID;
    v_linked_officer_id UUID;
BEGIN
    SELECT id INTO v_upkal2_id
    FROM public.warehouses
    WHERE code = 'UP_KAL2'
      AND is_active;
    IF v_upkal2_id IS NULL THEN
        RAISE EXCEPTION 'Active UP_KAL2 warehouse was not found';
    END IF;

    SELECT id INTO v_banjarmasin_id
    FROM public.warehouses
    WHERE code = 'UL_BJM'
      AND is_active;
    IF v_banjarmasin_id IS NULL THEN
        RAISE EXCEPTION 'Active UL_BJM warehouse was not found';
    END IF;

    SELECT id INTO v_manager_role_id
    FROM public.roles
    WHERE role_key = 'manager';
    IF v_manager_role_id IS NULL THEN
        RAISE EXCEPTION 'Required application role manager is not configured';
    END IF;

    SELECT count(DISTINCT user_account.id)
    INTO v_manager_count
    FROM public.users AS user_account
    WHERE user_account.is_active
      AND (
          regexp_replace(lower(btrim(user_account.full_name)), '[^a-z0-9]', '', 'g')
              = 'akbarkurniaoctavianto'
          OR EXISTS (
              SELECT 1
              FROM public.warehouse_officers AS officer
              WHERE officer.user_id = user_account.id
                AND officer.is_active
                AND regexp_replace(lower(btrim(officer.officer_name)), '[^a-z0-9]', '', 'g')
                    = 'akbarkurniaoctavianto'
                AND regexp_replace(lower(btrim(coalesce(officer.role_title, ''))), '[^a-z0-9]', '', 'g')
                    LIKE 'managerunit%'
          )
      );

    IF v_manager_count <> 1 THEN
        RAISE NOTICE 'Expected one active manager account for Akbar Kurnia Octavianto; found %. Gardu Induk assignments were not seeded.', v_manager_count;
        RETURN;
    END IF;

    SELECT user_account.id
    INTO v_manager_id
    FROM public.users AS user_account
    WHERE user_account.is_active
      AND (
          regexp_replace(lower(btrim(user_account.full_name)), '[^a-z0-9]', '', 'g')
              = 'akbarkurniaoctavianto'
          OR EXISTS (
              SELECT 1
              FROM public.warehouse_officers AS officer
              WHERE officer.user_id = user_account.id
                AND officer.is_active
                AND regexp_replace(lower(btrim(officer.officer_name)), '[^a-z0-9]', '', 'g')
                    = 'akbarkurniaoctavianto'
                AND regexp_replace(lower(btrim(coalesce(officer.role_title, ''))), '[^a-z0-9]', '', 'g')
                    LIKE 'managerunit%'
          )
      )
    LIMIT 1;

    UPDATE public.users
    SET role_id = v_manager_role_id,
        primary_warehouse_id = v_banjarmasin_id
    WHERE id = v_manager_id
      AND is_active;

    SELECT id, user_id
    INTO v_officer_id, v_officer_user_id
    FROM public.warehouse_officers
    WHERE warehouse_id = v_banjarmasin_id
      AND is_active
      AND regexp_replace(lower(btrim(officer_name)), '[^a-z0-9]', '', 'g')
          = 'akbarkurniaoctavianto'
      AND regexp_replace(lower(btrim(coalesce(role_title, ''))), '[^a-z0-9]', '', 'g')
          LIKE 'managerunit%'
    ORDER BY id
    LIMIT 1
    FOR UPDATE;

    SELECT id
    INTO v_linked_officer_id
    FROM public.warehouse_officers
    WHERE user_id = v_manager_id
      AND is_active
    LIMIT 1
    FOR UPDATE;

    IF v_officer_id IS NOT NULL AND v_officer_user_id = v_manager_id THEN
        UPDATE public.warehouse_officers
        SET position_type = 'MANAGER',
            role_title = 'Manager Unit Layanan Banjarmasin'
        WHERE id = v_officer_id;
    ELSIF v_officer_id IS NOT NULL
          AND v_officer_user_id IS NULL
          AND v_linked_officer_id IS NOT NULL
          AND EXISTS (
              SELECT 1
              FROM public.warehouse_officers AS linked
              WHERE linked.id = v_linked_officer_id
                AND regexp_replace(lower(btrim(linked.officer_name)), '[^a-z0-9]', '', 'g')
                    = 'akbarkurniaoctavianto'
                AND regexp_replace(lower(btrim(coalesce(linked.role_title, ''))), '[^a-z0-9]', '', 'g')
                    LIKE 'managerunit%'
          ) THEN
        UPDATE public.warehouse_officers
        SET user_id = NULL
        WHERE id = v_linked_officer_id;
        UPDATE public.warehouse_officers
        SET user_id = v_manager_id,
            position_type = 'MANAGER',
            role_title = 'Manager Unit Layanan Banjarmasin'
        WHERE id = v_officer_id
          AND user_id IS NULL;
    ELSIF v_linked_officer_id IS NOT NULL
          AND v_officer_id IS NULL
          AND EXISTS (
              SELECT 1
              FROM public.warehouse_officers AS linked
              WHERE linked.id = v_linked_officer_id
                AND regexp_replace(lower(btrim(linked.officer_name)), '[^a-z0-9]', '', 'g')
                    = 'akbarkurniaoctavianto'
                AND regexp_replace(lower(btrim(coalesce(linked.role_title, ''))), '[^a-z0-9]', '', 'g')
                    LIKE 'managerunit%'
          ) THEN
        UPDATE public.warehouse_officers
        SET warehouse_id = v_banjarmasin_id,
            officer_name = 'Akbar Kurnia Octavianto',
            role_title = 'Manager Unit Layanan Banjarmasin',
            position_type = 'MANAGER'
        WHERE id = v_linked_officer_id;
    ELSIF v_officer_id IS NOT NULL
          AND v_officer_user_id IS NULL
          AND v_linked_officer_id IS NULL THEN
        UPDATE public.warehouse_officers
        SET user_id = v_manager_id,
            position_type = 'MANAGER'
        WHERE id = v_officer_id;
    ELSIF v_officer_id IS NULL
          AND v_linked_officer_id IS NULL THEN
        INSERT INTO public.warehouse_officers (
            warehouse_id,
            officer_name,
            role_title,
            position_type,
            user_id,
            is_active
        )
        VALUES (
            v_banjarmasin_id,
            'Akbar Kurnia Octavianto',
            'Manager Unit Layanan Banjarmasin',
            'MANAGER',
            v_manager_id,
            TRUE
        );
    ELSE
        RAISE NOTICE 'Akbar manager officer linkage is ambiguous or already belongs to another account. Approval assignments are seeded, but verify the warehouse_officers user link.';
    END IF;

    INSERT INTO public.transaction_workflow_manager_assignments (
        doc_type, warehouse_id, user_id, work_name, is_active
    )
    SELECT
        'TUG9_PEMAKAIAN'::public.transaction_doc_type,
        v_upkal2_id,
        v_manager_id,
        assignment.work_name,
        TRUE
    FROM (VALUES
        ('Pelayanan Teknik'),
        ('Ground Patrol'),
        ('Gardu Induk 20kV'),
        ('Gardu Induk 150kV'),
        ('Billman'),
        ('Pendataan Aset'),
        ('Beyond kWh')
    ) AS assignment(work_name)
    ON CONFLICT (doc_type, warehouse_id, user_id, work_name)
    DO UPDATE SET is_active = TRUE;

    RAISE NOTICE 'Akbar Kurnia Octavianto was assigned TUG 9 approval for the listed work types at UP_KAL2.';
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

    SELECT user_role.role_key, user_account.primary_warehouse_id
    INTO v_actor_role, v_actor_warehouse_id
    FROM public.users AS user_account
    JOIN public.roles AS user_role ON user_role.id = user_account.role_id
    WHERE user_account.id = v_actor_id
      AND user_account.is_active;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Active signer account was not found' USING ERRCODE = 'P0001';
    END IF;

    IF v_stage = 'approval' AND (
        v_actor_role <> 'manager'
        OR (
            v_actor_warehouse_id IS DISTINCT FROM v_target_warehouse_id
            AND NOT (
                public.manager_has_tug9_work_assignment(
                    v_actor_id,
                    v_target_warehouse_id,
                    v_transaction.work_name
                )
                OR public.manager_has_tug9_work_assignment(
                    v_actor_id,
                    v_transaction.source_warehouse_id,
                    v_transaction.work_name
                )
            )
        )
    ) THEN
        RAISE EXCEPTION 'Manager is not assigned to this target warehouse and work type'
            USING ERRCODE = 'P0001';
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
