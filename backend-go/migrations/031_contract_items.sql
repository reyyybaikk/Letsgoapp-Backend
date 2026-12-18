BEGIN;

CREATE TABLE IF NOT EXISTS public.contract_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    contract_id uuid NOT NULL
        REFERENCES public.contracts(id) ON DELETE RESTRICT,
    item_id uuid
        REFERENCES public.items(id) ON DELETE SET NULL,
    source_item_code text NOT NULL,
    item_name_snapshot text NOT NULL,
    unit_of_measure_snapshot text NOT NULL DEFAULT '',
    contract_quantity numeric(18, 3) NOT NULL CHECK (contract_quantity > 0),
    unit_price numeric(18, 2) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
    total_amount numeric(18, 2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
    source_system text NOT NULL,
    source_row_number integer NOT NULL CHECK (source_row_number > 1),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (source_system, source_row_number)
);

CREATE INDEX IF NOT EXISTS idx_contract_items_contract_order
    ON public.contract_items (contract_id, source_row_number);

CREATE INDEX IF NOT EXISTS idx_contract_items_source_code
    ON public.contract_items (source_item_code);

COMMIT;
