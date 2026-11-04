ALTER TABLE public.transaction_workflow_approvers
    DROP CONSTRAINT IF EXISTS transaction_workflow_approvers_stage_check;
ALTER TABLE public.transaction_workflow_approvers
    ADD CONSTRAINT transaction_workflow_approvers_stage_check
    CHECK (
        doc_type = 'TUG9_PEMAKAIAN'
        AND stage IN ('warehouse_head', 'verification')
    );

INSERT INTO public.transaction_workflow_approvers (
    doc_type, stage, warehouse_id, user_id, is_active
)
SELECT DISTINCT
    'TUG9_PEMAKAIAN'::public.transaction_doc_type,
    'verification',
    wo.warehouse_id,
    u.id,
    TRUE
FROM public.users AS u
JOIN public.roles AS r ON r.id = u.role_id
JOIN public.warehouse_officers AS wo
  ON wo.user_id = u.id
 AND wo.is_active
WHERE (
      lower(btrim(u.username)) = 'sofyan.hartopo'
      OR lower(btrim(u.full_name)) = 'sofyan hartopo'
      OR lower(btrim(wo.officer_name)) = 'sofyan hartopo'
  )
  AND u.is_active
  AND r.role_key = 'pic_gudang'
  AND upper(btrim(wo.position_type)) = 'PIC_GUDANG'
ON CONFLICT (doc_type, stage, warehouse_id, user_id)
DO UPDATE SET is_active = TRUE;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM public.transaction_workflow_approvers AS approver
        JOIN public.users AS u ON u.id = approver.user_id
        WHERE approver.doc_type = 'TUG9_PEMAKAIAN'
          AND approver.stage = 'verification'
          AND approver.is_active
          AND u.is_active
          AND (
              lower(btrim(u.username)) = 'sofyan.hartopo'
              OR lower(btrim(u.full_name)) = 'sofyan hartopo'
          )
    ) THEN
        RAISE NOTICE 'No linked active Sofyan Hartopo PIC_GUDANG account was found. Verify the account and warehouse_officers.user_id link, then insert an explicit verification assignment.';
    END IF;
END;
$$;
