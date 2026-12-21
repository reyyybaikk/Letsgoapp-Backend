CREATE OR REPLACE FUNCTION public.letsgo_current_user_is_global()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.users AS u
        JOIN public.roles AS r ON r.id = u.role_id
        WHERE u.id = auth.uid()
          AND u.is_active
          AND (
              u.global_warehouse_access
              OR u.global_warehouse_visibility
              OR lower(r.role_key) = 'admin'
              OR (lower(r.role_key) = 'manager' AND u.primary_warehouse_id IS NULL)
          )
    );
$$;

CREATE OR REPLACE FUNCTION public.letsgo_can_access_warehouse(target_warehouse_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.users AS u
        JOIN public.roles AS r ON r.id = u.role_id
        WHERE u.id = auth.uid()
          AND u.is_active
          AND (
              u.global_warehouse_access
              OR u.global_warehouse_visibility
              OR lower(r.role_key) = 'admin'
              OR (lower(r.role_key) = 'manager' AND u.primary_warehouse_id IS NULL)
              OR u.primary_warehouse_id = target_warehouse_id
          )
    );
$$;

REVOKE ALL ON FUNCTION public.letsgo_current_user_is_global() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.letsgo_can_access_warehouse(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.letsgo_current_user_is_global() TO authenticated;
GRANT EXECUTE ON FUNCTION public.letsgo_can_access_warehouse(uuid) TO authenticated;

ALTER TABLE public.inventories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transaction_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operational_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendors ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow authenticated read inventories" ON public.inventories;
DROP POLICY IF EXISTS "Allow authenticated read items" ON public.items;
DROP POLICY IF EXISTS "Allow authenticated read transactions" ON public.transactions;
DROP POLICY IF EXISTS "Allow authenticated read transaction_items" ON public.transaction_items;
DROP POLICY IF EXISTS "Allow authenticated read master" ON public.warehouses;

DROP POLICY IF EXISTS "LetsGo mobile inventory warehouse read" ON public.inventories;
CREATE POLICY "LetsGo mobile inventory warehouse read"
    ON public.inventories
    FOR SELECT
    TO authenticated
    USING (public.letsgo_can_access_warehouse(warehouse_id));

DROP POLICY IF EXISTS "LetsGo mobile item catalog read" ON public.items;
CREATE POLICY "LetsGo mobile item catalog read"
    ON public.items
    FOR SELECT
    TO authenticated
    USING (
        public.letsgo_current_user_is_global()
        OR EXISTS (
            SELECT 1
            FROM public.inventories AS i
            WHERE i.item_id = items.id
              AND public.letsgo_can_access_warehouse(i.warehouse_id)
        )
    );

DROP POLICY IF EXISTS "LetsGo mobile transaction warehouse read" ON public.transactions;
CREATE POLICY "LetsGo mobile transaction warehouse read"
    ON public.transactions
    FOR SELECT
    TO authenticated
    USING (
        public.letsgo_current_user_is_global()
        OR public.letsgo_can_access_warehouse(source_warehouse_id)
        OR public.letsgo_can_access_warehouse(target_warehouse_id)
    );

DROP POLICY IF EXISTS "LetsGo mobile transaction item warehouse read" ON public.transaction_items;
CREATE POLICY "LetsGo mobile transaction item warehouse read"
    ON public.transaction_items
    FOR SELECT
    TO authenticated
    USING (
        EXISTS (
            SELECT 1
            FROM public.transactions AS t
            WHERE t.id = transaction_items.transaction_id
        )
    );

DROP POLICY IF EXISTS "LetsGo mobile unit warehouse read" ON public.operational_units;
CREATE POLICY "LetsGo mobile unit warehouse read"
    ON public.operational_units
    FOR SELECT
    TO authenticated
    USING (
        is_active
        AND (
            public.letsgo_current_user_is_global()
            OR public.letsgo_can_access_warehouse(warehouse_id)
        )
    );

DROP POLICY IF EXISTS "LetsGo mobile warehouse read" ON public.warehouses;
CREATE POLICY "LetsGo mobile warehouse read"
    ON public.warehouses
    FOR SELECT
    TO authenticated
    USING (
        is_active
        AND (
            public.letsgo_current_user_is_global()
            OR public.letsgo_can_access_warehouse(id)
        )
    );

DROP POLICY IF EXISTS "LetsGo mobile vendor names read" ON public.vendors;
CREATE POLICY "LetsGo mobile vendor names read"
    ON public.vendors
    FOR SELECT
    TO authenticated
    USING (is_active);

REVOKE ALL ON TABLE public.users, public.roles FROM anon, authenticated;
REVOKE ALL ON TABLE public.inventories, public.items, public.transactions,
    public.transaction_items, public.operational_units, public.warehouses, public.vendors
    FROM anon, authenticated;

DO $$
DECLARE
    target_table text;
    column_list text;
BEGIN
    FOREACH target_table IN ARRAY ARRAY[
        'users', 'roles', 'inventories', 'items', 'transactions',
        'transaction_items', 'operational_units', 'warehouses', 'vendors'
    ] LOOP
        SELECT string_agg(format('%I', column_name), ', ')
        INTO column_list
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = target_table;

        IF column_list IS NOT NULL THEN
            EXECUTE format(
                'REVOKE ALL PRIVILEGES (%s) ON TABLE public.%I FROM anon, authenticated',
                column_list,
                target_table
            );
        END IF;
    END LOOP;
END;
$$;

GRANT SELECT (id, warehouse_id, item_id, current_stock, safety_stock)
    ON public.inventories TO authenticated;
GRANT SELECT (id, item_code, name, category_id, unit_of_measure, standard_price,
    last_eval_price, barcode, qr_code_url, photo_url, is_active)
    ON public.items TO authenticated;
GRANT SELECT (id, code, name, type, is_active)
    ON public.warehouses TO authenticated;
GRANT SELECT (id, warehouse_id, unit_name, job_type, function_name, is_active)
    ON public.operational_units TO authenticated;
GRANT SELECT (id, doc_number, doc_type, transaction_date, status, recipient_name,
    inspector_name, work_name, wa_notification_status, wa_last_sent_at,
    source_warehouse_id, target_warehouse_id, vendor_id, created_at)
    ON public.transactions TO authenticated;
GRANT SELECT (id, name, is_active)
    ON public.vendors TO authenticated;

CREATE OR REPLACE FUNCTION public.mobile_monitoring_inventory_page(
    p_warehouse_id uuid DEFAULT NULL,
    p_search text DEFAULT NULL,
    p_limit integer DEFAULT 50,
    p_offset integer DEFAULT 0
)
RETURNS TABLE (
    id uuid,
    warehouse_id uuid,
    current_stock numeric,
    safety_stock numeric,
    warehouses jsonb,
    items jsonb,
    total_count bigint
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
    WITH filtered AS (
        SELECT
            i.id,
            i.warehouse_id,
            i.current_stock,
            i.safety_stock,
            jsonb_build_object('id', w.id, 'name', w.name) AS warehouses,
            jsonb_build_object(
                'id', item.id,
                'item_code', item.item_code,
                'name', item.name,
                'unit_of_measure', item.unit_of_measure,
                'standard_price', item.standard_price,
                'last_eval_price', item.last_eval_price,
                'barcode', item.barcode,
                'qr_code_url', item.qr_code_url,
                'photo_url', item.photo_url
            ) AS items,
            count(*) OVER () AS total_count
        FROM public.inventories AS i
        JOIN public.items AS item ON item.id = i.item_id
        JOIN public.warehouses AS w ON w.id = i.warehouse_id
        WHERE (p_warehouse_id IS NULL OR i.warehouse_id = p_warehouse_id)
          AND (
              nullif(btrim(p_search), '') IS NULL
              OR item.name ILIKE '%' || btrim(p_search) || '%'
              OR item.item_code ILIKE '%' || btrim(p_search) || '%'
          )
    )
    SELECT *
    FROM filtered
    ORDER BY current_stock DESC, id
    LIMIT least(greatest(coalesce(p_limit, 50), 1), 100)
    OFFSET greatest(coalesce(p_offset, 0), 0);
$$;

CREATE OR REPLACE FUNCTION public.mobile_monitoring_transaction_page(
    p_warehouse_id uuid DEFAULT NULL,
    p_doc_type text DEFAULT NULL,
    p_start_date date DEFAULT NULL,
    p_end_date date DEFAULT NULL,
    p_search text DEFAULT NULL,
    p_limit integer DEFAULT 50,
    p_offset integer DEFAULT 0
)
RETURNS TABLE (
    id uuid,
    doc_number character varying,
    doc_type transaction_doc_type,
    transaction_date date,
    status transaction_status,
    recipient_name character varying,
    inspector_name character varying,
    work_name character varying,
    wa_notification_status character varying,
    wa_last_sent_at timestamp with time zone,
    vendors jsonb,
    source_warehouse jsonb,
    target_warehouse jsonb,
    total_count bigint
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
    WITH filtered AS (
        SELECT
            t.id,
            t.doc_number,
            t.doc_type,
            t.transaction_date,
            t.status,
            t.recipient_name,
            t.inspector_name,
            t.work_name,
            t.wa_notification_status,
            t.wa_last_sent_at,
            CASE WHEN v.id IS NULL THEN NULL ELSE jsonb_build_object('name', v.name) END AS vendors,
            CASE WHEN source_wh.id IS NULL THEN NULL
                ELSE jsonb_build_object('id', source_wh.id, 'name', source_wh.name)
            END AS source_warehouse,
            CASE WHEN target_wh.id IS NULL THEN NULL
                ELSE jsonb_build_object('id', target_wh.id, 'name', target_wh.name)
            END AS target_warehouse,
            t.created_at,
            count(*) OVER () AS total_count
        FROM public.transactions AS t
        LEFT JOIN public.vendors AS v ON v.id = t.vendor_id
        LEFT JOIN public.warehouses AS source_wh ON source_wh.id = t.source_warehouse_id
        LEFT JOIN public.warehouses AS target_wh ON target_wh.id = t.target_warehouse_id
        WHERE (p_warehouse_id IS NULL
               OR t.source_warehouse_id = p_warehouse_id
               OR t.target_warehouse_id = p_warehouse_id)
          AND (nullif(btrim(p_doc_type), '') IS NULL OR t.doc_type::text = btrim(p_doc_type))
          AND (p_start_date IS NULL OR t.transaction_date >= p_start_date)
          AND (p_end_date IS NULL OR t.transaction_date <= p_end_date)
          AND (
              nullif(btrim(p_search), '') IS NULL
              OR (
                  coalesce(t.doc_number, '') || ' ' ||
                  coalesce(t.recipient_name, '') || ' ' ||
                  coalesce(t.work_name, '') || ' ' ||
                  coalesce(t.inspector_name, '')
              ) ILIKE '%' || btrim(p_search) || '%'
          )
    )
    SELECT
        id, doc_number, doc_type, transaction_date, status, recipient_name, inspector_name,
        work_name, wa_notification_status, wa_last_sent_at, vendors, source_warehouse,
        target_warehouse, total_count
    FROM filtered
    ORDER BY created_at DESC, id
    LIMIT least(greatest(coalesce(p_limit, 50), 1), 100)
    OFFSET greatest(coalesce(p_offset, 0), 0);
$$;

CREATE OR REPLACE FUNCTION public.mobile_item_catalog_page(
    p_search text DEFAULT NULL,
    p_category_id integer DEFAULT NULL,
    p_limit integer DEFAULT 50,
    p_offset integer DEFAULT 0
)
RETURNS TABLE (
    id uuid,
    item_code character varying,
    name character varying,
    unit_of_measure character varying,
    standard_price numeric,
    last_eval_price numeric,
    barcode character varying,
    qr_code_url text,
    photo_url text,
    total_count bigint
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
    WITH filtered AS (
        SELECT
            item.id,
            item.item_code,
            item.name,
            item.unit_of_measure,
            item.standard_price,
            item.last_eval_price,
            item.barcode,
            item.qr_code_url,
            item.photo_url,
            count(*) OVER () AS total_count
        FROM public.items AS item
        WHERE item.is_active
          AND (p_category_id IS NULL OR item.category_id = p_category_id)
          AND (
              nullif(btrim(p_search), '') IS NULL
              OR item.name ILIKE '%' || btrim(p_search) || '%'
              OR item.item_code ILIKE '%' || btrim(p_search) || '%'
          )
    )
    SELECT *
    FROM filtered
    ORDER BY name, id
    LIMIT least(greatest(coalesce(p_limit, 50), 1), 100)
    OFFSET greatest(coalesce(p_offset, 0), 0);
$$;

REVOKE ALL ON FUNCTION public.mobile_monitoring_inventory_page(uuid, text, integer, integer)
    FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mobile_monitoring_transaction_page(uuid, text, date, date, text, integer, integer)
    FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mobile_item_catalog_page(text, integer, integer, integer)
    FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mobile_monitoring_inventory_page(uuid, text, integer, integer)
    TO authenticated;
GRANT EXECUTE ON FUNCTION public.mobile_monitoring_transaction_page(uuid, text, date, date, text, integer, integer)
    TO authenticated;
GRANT EXECUTE ON FUNCTION public.mobile_item_catalog_page(text, integer, integer, integer)
    TO authenticated;

CREATE INDEX IF NOT EXISTS idx_items_active_name_id
    ON public.items (name, id)
    WHERE is_active;

CREATE INDEX IF NOT EXISTS idx_transactions_source_created_at
    ON public.transactions (source_warehouse_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_target_created_at
    ON public.transactions (target_warehouse_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_monitoring_search_trgm
    ON public.transactions
    USING gin ((
        coalesce(doc_number, '') || ' ' ||
        coalesce(recipient_name, '') || ' ' ||
        coalesce(work_name, '') || ' ' ||
        coalesce(inspector_name, '')
    ) gin_trgm_ops);
