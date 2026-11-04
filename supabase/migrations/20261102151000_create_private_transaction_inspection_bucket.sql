INSERT INTO storage.buckets (
    id,
    name,
    public,
    file_size_limit,
    allowed_mime_types
)
VALUES (
    'transaction-inspection',
    'transaction-inspection',
    false,
    10485760,
    ARRAY['image/jpeg', 'image/png', 'image/webp']::TEXT[]
)
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM storage.buckets
        WHERE id = 'transaction-inspection'
          AND name = 'transaction-inspection'
          AND public = false
          AND file_size_limit = 10485760
          AND allowed_mime_types @> ARRAY['image/jpeg', 'image/png', 'image/webp']::TEXT[]
    ) THEN
        RAISE EXCEPTION 'The transaction-inspection bucket exists with incompatible settings.';
    END IF;
END;
$$;
