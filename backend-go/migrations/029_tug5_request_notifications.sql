BEGIN;

CREATE TABLE IF NOT EXISTS public.tug5_notification_dispatches (
    transaction_id uuid PRIMARY KEY
        REFERENCES public.transactions(id) ON DELETE CASCADE,
    dispatched_at timestamptz NOT NULL DEFAULT now()
);

-- Existing requests are history, not new events to announce during deployment.
INSERT INTO public.tug5_notification_dispatches (transaction_id, dispatched_at)
SELECT id, created_at
FROM public.transactions
WHERE doc_type::text = 'TUG5_PERMINTAAN'
ON CONFLICT (transaction_id) DO NOTHING;

COMMIT;
