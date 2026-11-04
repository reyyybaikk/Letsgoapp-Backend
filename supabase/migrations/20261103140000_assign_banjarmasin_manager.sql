DO $$
DECLARE
    v_warehouse_id UUID;
    v_manager_role_id INTEGER;
    v_officer_id UUID;
    v_officer_user_id UUID;
    v_user_id UUID;
    v_user_count INTEGER;
    v_linked_officer_id UUID;
BEGIN
    SELECT id INTO v_warehouse_id
    FROM public.warehouses
    WHERE code = 'UL_BJM'
      AND is_active;
    IF v_warehouse_id IS NULL THEN
        RAISE EXCEPTION 'Active Unit Layanan Banjarmasin warehouse (UL_BJM) was not found';
    END IF;

    SELECT id INTO v_manager_role_id
    FROM public.roles
    WHERE role_key = 'manager';
    IF v_manager_role_id IS NULL THEN
        RAISE EXCEPTION 'Required application role manager is not configured';
    END IF;

    SELECT id, user_id
    INTO v_officer_id, v_officer_user_id
    FROM public.warehouse_officers
    WHERE is_active
      AND warehouse_id = v_warehouse_id
      AND regexp_replace(lower(btrim(officer_name)), '[^a-z0-9]', '', 'g')
          = 'akbarkurniaoctavianto'
      AND regexp_replace(lower(btrim(coalesce(role_title, ''))), '[^a-z0-9]', '', 'g')
          LIKE 'managerunit%'
    ORDER BY id
    LIMIT 1
    FOR UPDATE;

    SELECT count(*)
    INTO v_user_count
    FROM public.users AS user_account
    WHERE user_account.is_active
      AND (
          regexp_replace(lower(btrim(user_account.full_name)), '[^a-z0-9]', '', 'g')
              = 'akbarkurniaoctavianto'
          OR regexp_replace(lower(btrim(user_account.username)), '[^a-z0-9]', '', 'g')
              = 'akbarkurniaoctavianto'
      );

    IF v_user_count > 1 THEN
        RAISE NOTICE 'Multiple active accounts match Akbar Kurnia Octavianto. The manager officer was not linked automatically.';
        v_user_id := NULL;
    ELSIF v_user_count = 1 THEN
        SELECT user_account.id
        INTO v_user_id
        FROM public.users AS user_account
        WHERE user_account.is_active
          AND (
              regexp_replace(lower(btrim(user_account.full_name)), '[^a-z0-9]', '', 'g')
                  = 'akbarkurniaoctavianto'
              OR regexp_replace(lower(btrim(user_account.username)), '[^a-z0-9]', '', 'g')
                  = 'akbarkurniaoctavianto'
          )
        LIMIT 1;
    ELSE
        v_user_id := NULL;
    END IF;

    IF v_officer_id IS NULL AND v_user_id IS NOT NULL THEN
        SELECT officer.id
        INTO v_officer_id
        FROM public.warehouse_officers AS officer
        WHERE officer.user_id = v_user_id
          AND officer.is_active
          AND regexp_replace(lower(btrim(coalesce(officer.role_title, ''))), '[^a-z0-9]', '', 'g')
              LIKE 'managerunit%'
        LIMIT 1
        FOR UPDATE;

        IF v_officer_id IS NOT NULL THEN
            UPDATE public.warehouse_officers
            SET warehouse_id = v_warehouse_id,
                officer_name = 'Akbar Kurnia Octavianto',
                role_title = 'Manager Unit Layanan Banjarmasin',
                position_type = 'MANAGER'
            WHERE id = v_officer_id;
            v_officer_user_id := v_user_id;
        END IF;
    END IF;

    IF v_officer_id IS NULL THEN
        INSERT INTO public.warehouse_officers (
            warehouse_id,
            officer_name,
            role_title,
            position_type,
            user_id,
            is_active
        )
        VALUES (
            v_warehouse_id,
            'Akbar Kurnia Octavianto',
            'Manager Unit Layanan Banjarmasin',
            'MANAGER',
            NULL,
            TRUE
        )
        RETURNING id INTO v_officer_id;
        v_officer_user_id := NULL;
    END IF;

    IF v_user_id IS NOT NULL AND v_officer_user_id IS NULL THEN
        SELECT officer.id
        INTO v_linked_officer_id
        FROM public.warehouse_officers AS officer
        WHERE officer.user_id = v_user_id
          AND officer.id <> v_officer_id
        LIMIT 1;

        IF v_linked_officer_id IS NULL THEN
            UPDATE public.warehouse_officers
            SET user_id = v_user_id
            WHERE id = v_officer_id
              AND user_id IS NULL;
            v_officer_user_id := v_user_id;
        ELSE
            RAISE NOTICE 'Akbar account is already linked to another warehouse officer row (%). No account link was changed.', v_linked_officer_id;
        END IF;
    END IF;

    IF v_user_id IS NOT NULL AND v_officer_user_id = v_user_id THEN
        UPDATE public.users
        SET role_id = v_manager_role_id,
            primary_warehouse_id = v_warehouse_id
        WHERE id = v_officer_user_id
          AND is_active;
        RAISE NOTICE 'Akbar Kurnia Octavianto is linked as the Unit Layanan Banjarmasin Manager; the account is scoped to UL_BJM.';
    ELSE
        RAISE NOTICE 'Manager officer assignment for Akbar Kurnia Octavianto was recorded for UL_BJM, but no unique active account was linked. Provision or link the Manager Unit account in the Admin screen.';
    END IF;
END;
$$;
