BEGIN;

ALTER TABLE public.users
    ADD COLUMN IF NOT EXISTS global_warehouse_visibility boolean NOT NULL DEFAULT false;

DO $block$
DECLARE
    matching_users integer;
BEGIN
    SELECT count(*)
    INTO matching_users
    FROM public.users
    WHERE is_active
      AND lower(btrim(username)) = 'sofyan.hartopo';

    IF matching_users <> 1 THEN
        RAISE EXCEPTION
            'Expected exactly one active Sofyan Hartopo account; found %',
            matching_users;
    END IF;
END
$block$;

UPDATE public.users
SET global_warehouse_visibility = true,
    updated_at = timezone('utc'::TEXT, now())
WHERE is_active
  AND lower(btrim(username)) = 'sofyan.hartopo';

COMMIT;
