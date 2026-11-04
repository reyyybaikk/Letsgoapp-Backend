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
        IF (v_officer.position_type = 'PEMERIKSA' AND v_position_role <> 'pemeriksa')
           OR (v_officer.position_type = 'PIC_GUDANG' AND v_position_role <> 'pic_gudang')
           OR v_officer.position_type NOT IN ('PEMERIKSA', 'PIC_GUDANG')
        THEN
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

REVOKE ALL ON FUNCTION public.reset_pending_warehouse_officer_passwords(JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_pending_warehouse_officer_passwords(JSONB)
    TO service_role;
