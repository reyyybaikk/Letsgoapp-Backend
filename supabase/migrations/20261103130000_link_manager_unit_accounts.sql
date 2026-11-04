DO $$
DECLARE
    v_manager_role_id INTEGER;
    v_linked_count INTEGER := 0;
BEGIN
    SELECT id INTO v_manager_role_id
    FROM public.roles
    WHERE role_key = 'manager';

    IF v_manager_role_id IS NULL THEN
        RAISE EXCEPTION 'Required application role manager is not configured';
    END IF;

    UPDATE public.warehouse_officers
    SET position_type = 'MANAGER'
    WHERE is_active
      AND regexp_replace(lower(btrim(coalesce(role_title, ''))), '[^a-z0-9]', '', 'g')
          LIKE 'managerunit%'
      AND upper(btrim(coalesce(position_type, ''))) NOT IN ('MANAGER', 'MANAGER_UNIT');

    WITH manager_officers AS (
        SELECT officer.id, officer.officer_name
        FROM public.warehouse_officers AS officer
        JOIN public.warehouses AS warehouse
          ON warehouse.id = officer.warehouse_id
         AND warehouse.is_active
        WHERE officer.is_active
          AND (
              regexp_replace(lower(btrim(coalesce(officer.role_title, ''))), '[^a-z0-9]', '', 'g') LIKE 'managerunit%'
              OR upper(btrim(coalesce(officer.position_type, ''))) IN ('MANAGER', 'MANAGER_UNIT')
          )
          AND officer.user_id IS NULL
    ),
    manager_users AS (
        SELECT user_account.id, user_account.full_name, user_account.username
        FROM public.users AS user_account
        JOIN public.roles AS role ON role.id = user_account.role_id
        WHERE user_account.is_active
          AND role.role_key = 'manager'
          AND NOT EXISTS (
              SELECT 1
              FROM public.warehouse_officers AS linked
              WHERE linked.user_id = user_account.id
          )
    ),
    candidates AS (
        SELECT officer.id AS officer_id, user_account.id AS user_id
        FROM manager_officers AS officer
        JOIN manager_users AS user_account
          ON regexp_replace(lower(btrim(officer.officer_name)), '[^a-z0-9]', '', 'g')
             = regexp_replace(lower(btrim(user_account.full_name)), '[^a-z0-9]', '', 'g')
          OR regexp_replace(lower(btrim(officer.officer_name)), '[^a-z0-9]', '', 'g')
             = regexp_replace(lower(btrim(user_account.username)), '[^a-z0-9]', '', 'g')
    ),
    unique_candidates AS (
        SELECT officer_id, user_id
        FROM (
            SELECT
                candidate.*,
                count(*) OVER (PARTITION BY candidate.officer_id) AS officer_match_count,
                count(*) OVER (PARTITION BY candidate.user_id) AS user_match_count
            FROM candidates AS candidate
        ) AS matches
        WHERE officer_match_count = 1
          AND user_match_count = 1
    )
    UPDATE public.warehouse_officers AS officer
    SET user_id = candidate_link.user_id
    FROM unique_candidates AS candidate_link
    WHERE officer.id = candidate_link.officer_id
      AND officer.user_id IS NULL;

    UPDATE public.users AS user_account
    SET role_id = v_manager_role_id,
        primary_warehouse_id = officer.warehouse_id
    FROM public.warehouse_officers AS officer
    WHERE officer.user_id = user_account.id
      AND officer.is_active
      AND (
          regexp_replace(lower(btrim(coalesce(officer.role_title, ''))), '[^a-z0-9]', '', 'g') LIKE 'managerunit%'
          OR upper(btrim(coalesce(officer.position_type, ''))) IN ('MANAGER', 'MANAGER_UNIT')
      );

    GET DIAGNOSTICS v_linked_count = ROW_COUNT;
    RAISE NOTICE 'Manager Unit account roles and warehouse assignments synchronized for % linked officers. Ambiguous or unmatched unlinked officers were left unchanged.', v_linked_count;
END;
$$;
