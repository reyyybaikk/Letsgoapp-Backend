BEGIN;

CREATE TABLE IF NOT EXISTS public.notification_devices (
    token text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    platform text NOT NULL DEFAULT 'android',
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS notification_devices_user_id_idx
    ON public.notification_devices(user_id);

CREATE TABLE IF NOT EXISTS public.app_notifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    transaction_id uuid NOT NULL REFERENCES public.transactions(id) ON DELETE CASCADE,
    stage text NOT NULL,
    notification_type text NOT NULL DEFAULT 'signature_required',
    title text NOT NULL,
    body text NOT NULL,
    activation_count integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    read_at timestamptz,
    resolved_at timestamptz,
    next_reminder_at timestamptz,
    CONSTRAINT app_notifications_task_unique
        UNIQUE (user_id, transaction_id, stage, notification_type)
);

CREATE INDEX IF NOT EXISTS app_notifications_user_created_idx
    ON public.app_notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS app_notifications_reminder_idx
    ON public.app_notifications(next_reminder_at)
    WHERE resolved_at IS NULL AND next_reminder_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.notification_outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    notification_id uuid NOT NULL REFERENCES public.app_notifications(id) ON DELETE CASCADE,
    dedupe_key text NOT NULL UNIQUE,
    title text NOT NULL,
    body text NOT NULL,
    transaction_id uuid NOT NULL REFERENCES public.transactions(id) ON DELETE CASCADE,
    stage text NOT NULL,
    status text NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'sending', 'sent', 'cancelled')),
    attempts integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    locked_until timestamptz,
    sent_at timestamptz,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS notification_outbox_queue_idx
    ON public.notification_outbox(next_attempt_at, created_at)
    WHERE status IN ('queued', 'sending');

COMMIT;
