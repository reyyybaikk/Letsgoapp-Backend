BEGIN;

ALTER TABLE public.transactions
    DROP CONSTRAINT IF EXISTS transactions_tug34_project_category_check;

ALTER TABLE public.transactions
    ADD CONSTRAINT transactions_tug34_project_category_check
    CHECK (
        project_category IS NULL
        OR project_category IN ('KIT_AMC', 'DISTRIBUSI', 'GI', 'GP', 'GI_GP')
    );

COMMIT;
