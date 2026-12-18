BEGIN;

ALTER TABLE public.document_signature_verifications
    DROP CONSTRAINT IF EXISTS document_signature_verifications_stage_check;

ALTER TABLE public.document_signature_verifications
    ADD CONSTRAINT document_signature_verifications_stage_check
    CHECK (stage IN (
        'warehouse_head', 'inspector', 'verification', 'recipient', 'approval',
        'tug4_inspector', 'tug4_recipient', 'tug4_approval',
        'committee_member_1', 'committee_member_3',
        'committee_member_4', 'committee_member_5'
    ));

COMMIT;
