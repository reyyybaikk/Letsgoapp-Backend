CREATE OR REPLACE FUNCTION public.provision_warehouse_officer_accounts(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_entry JSONB;
    v_officer public.warehouse_officers%ROWTYPE;
    v_role_id INTEGER;
    v_user_id UUID;
    v_accounts JSONB := '[]'::JSONB;
    v_username TEXT;
    v_role_key TEXT;
    v_expected_role_key TEXT;
    v_password_hash TEXT;
BEGIN
    IF jsonb_typeof(payload) IS DISTINCT FROM 'array'
       OR jsonb_array_length(payload) NOT BETWEEN 1 AND 100
    THEN
        RAISE EXCEPTION 'Provisioning payload must contain between 1 and 100 officers';
    END IF;

    FOR v_entry IN SELECT value FROM jsonb_array_elements(payload)
    LOOP
        v_username := NULLIF(btrim(v_entry->>'username'), '');
        v_password_hash := NULLIF(v_entry->>'password_hash', '');
        v_role_key := NULLIF(v_entry->>'role_key', '');

        IF v_username IS NULL OR length(v_username) > 100
           OR v_password_hash IS NULL OR v_password_hash !~ '^scrypt\$'
        THEN
            RAISE EXCEPTION 'Username or password hash is invalid';
        END IF;
        IF v_role_key NOT IN ('manager', 'pemeriksa', 'pic_gudang') THEN
            RAISE EXCEPTION 'Officer account role is not supported';
        END IF;

        SELECT * INTO v_officer
        FROM public.warehouse_officers
        WHERE id = NULLIF(v_entry->>'officer_id', '')::UUID
        FOR UPDATE;
        IF NOT FOUND OR NOT v_officer.is_active OR v_officer.user_id IS NOT NULL THEN
            RAISE EXCEPTION 'Officer is inactive, missing, or already linked';
        END IF;

        v_expected_role_key := CASE
            WHEN upper(btrim(coalesce(v_officer.role_title, ''))) = 'MANAGER UNIT'
                 OR upper(btrim(coalesce(v_officer.position_type, ''))) IN ('MANAGER', 'MANAGER_UNIT')
                THEN 'manager'
            WHEN upper(btrim(coalesce(v_officer.position_type, ''))) = 'PEMERIKSA'
                THEN 'pemeriksa'
            WHEN upper(btrim(coalesce(v_officer.position_type, ''))) = 'PIC_GUDANG'
                THEN 'pic_gudang'
            ELSE NULL
        END;
        IF v_expected_role_key IS DISTINCT FROM v_role_key THEN
            RAISE EXCEPTION 'Role does not match the officer position';
        END IF;
        IF NOT EXISTS (
            SELECT 1
            FROM public.warehouses
            WHERE id = v_officer.warehouse_id
              AND is_active = TRUE
        ) THEN
            RAISE EXCEPTION 'Officer warehouse is inactive or missing';
        END IF;

        SELECT id INTO v_role_id
        FROM public.roles
        WHERE role_key = v_role_key;
        IF v_role_id IS NULL THEN
            RAISE EXCEPTION 'Required application role is not configured';
        END IF;

        INSERT INTO public.users (
            username,
            password_hash,
            full_name,
            phone_number,
            role_id,
            primary_warehouse_id,
            is_active,
            must_change_password
        )
        VALUES (
            v_username,
            v_password_hash,
            v_officer.officer_name,
            v_officer.phone_number,
            v_role_id,
            v_officer.warehouse_id,
            TRUE,
            TRUE
        )
        RETURNING id INTO v_user_id;

        UPDATE public.warehouse_officers
        SET user_id = v_user_id
        WHERE id = v_officer.id;

        v_accounts := v_accounts || jsonb_build_array(jsonb_build_object(
            'officer_id', v_officer.id,
            'user_id', v_user_id,
            'username', v_username,
            'full_name', v_officer.officer_name,
            'role_key', v_role_key,
            'warehouse_id', v_officer.warehouse_id
        ));
    END LOOP;

    RETURN jsonb_build_object('accounts', v_accounts);
END;
$$;

CREATE OR REPLACE FUNCTION public.reset_pending_warehouse_officer_passwords(payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_entry JSONB;
    v_officer public.warehouse_officers%ROWTYPE;
    v_user public.users%ROWTYPE;
    v_position_role TEXT;
    v_expected_role TEXT;
    v_password_hash TEXT;
    v_processed_count INTEGER := 0;
BEGIN
    IF jsonb_typeof(payload) IS DISTINCT FROM 'array'
       OR jsonb_array_length(payload) NOT BETWEEN 1 AND 100
    THEN
        RAISE EXCEPTION 'Reset payload must contain between 1 and 100 officers';
    END IF;

    FOR v_entry IN SELECT value FROM jsonb_array_elements(payload)
    LOOP
        v_password_hash := NULLIF(v_entry->>'password_hash', '');
        IF v_password_hash IS NULL OR v_password_hash !~ '^scrypt\$' THEN
            RAISE EXCEPTION 'Password hash is invalid';
        END IF;

        SELECT * INTO v_officer
        FROM public.warehouse_officers
        WHERE id = NULLIF(v_entry->>'officer_id', '')::UUID
        FOR UPDATE;
        IF NOT FOUND OR NOT v_officer.is_active OR v_officer.user_id IS NULL THEN
            RAISE EXCEPTION 'Officer is inactive, missing, or not linked to an account';
        END IF;

        SELECT * INTO v_user
        FROM public.users
        WHERE id = v_officer.user_id
        FOR UPDATE;
        IF NOT FOUND OR NOT v_user.is_active OR NOT v_user.must_change_password THEN
            RAISE EXCEPTION 'Account is inactive or password was already changed';
        END IF;

        SELECT role_key INTO v_position_role
        FROM public.roles
        WHERE id = v_user.role_id;
        v_expected_role := CASE
            WHEN upper(btrim(coalesce(v_officer.role_title, ''))) = 'MANAGER UNIT'
                 OR upper(btrim(coalesce(v_officer.position_type, ''))) IN ('MANAGER', 'MANAGER_UNIT')
                THEN 'manager'
            WHEN upper(btrim(coalesce(v_officer.position_type, ''))) = 'PEMERIKSA'
                THEN 'pemeriksa'
            WHEN upper(btrim(coalesce(v_officer.position_type, ''))) = 'PIC_GUDANG'
                THEN 'pic_gudang'
            ELSE NULL
        END;
        IF v_expected_role IS NULL OR v_position_role IS DISTINCT FROM v_expected_role THEN
            RAISE EXCEPTION 'Account role does not match the officer position';
        END IF;

        UPDATE public.users
        SET password_hash = v_password_hash,
            must_change_password = TRUE
        WHERE id = v_user.id;
        v_processed_count := v_processed_count + 1;
    END LOOP;

    RETURN jsonb_build_object('reset_count', v_processed_count);
END;
$$;

REVOKE ALL ON FUNCTION public.provision_warehouse_officer_accounts(JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_warehouse_officer_accounts(JSONB)
    TO service_role;

REVOKE ALL ON FUNCTION public.reset_pending_warehouse_officer_passwords(JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_pending_warehouse_officer_passwords(JSONB)
    TO service_role;
