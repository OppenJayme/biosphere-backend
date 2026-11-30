-- Invitation approval (panel recommendation after the capstone defense,
-- 2026-11-29). An invite is first stored as a request and only emailed once
-- a person in the other role approves it: a curator's request needs a
-- Developer, a Developer's request needs a curator. Nobody can approve their
-- own request. Access mirrors push_subscription: forced RLS, no client roles,
-- backend role only.
BEGIN;
CREATE TYPE public.invitation_request_status AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

CREATE TABLE public.account_invitation_request (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  full_name VARCHAR(255) NOT NULL,
  role public.user_role NOT NULL,
  status public.invitation_request_status NOT NULL DEFAULT 'PENDING',
  requested_by UUID NOT NULL REFERENCES public.user_account(id),
  approver_role public.user_role NOT NULL,
  reviewed_by UUID REFERENCES public.user_account(id),
  reviewed_at TIMESTAMPTZ(6),
  review_note VARCHAR(500),
  created_account_id UUID REFERENCES public.user_account(id),
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT account_invitation_request_email_lowercase CHECK (email = lower(btrim(email))),
  CONSTRAINT account_invitation_request_not_self_reviewed
    CHECK (reviewed_by IS NULL OR reviewed_by <> requested_by),
  -- A rejection always says why.
  CONSTRAINT account_invitation_request_rejection_reason
    CHECK (status <> 'REJECTED' OR (review_note IS NOT NULL AND btrim(review_note) <> ''))
);

-- One open request per address at a time.
CREATE UNIQUE INDEX account_invitation_request_one_pending_email
  ON public.account_invitation_request(email)
  WHERE status = 'PENDING';
CREATE INDEX idx_account_invitation_request_status
  ON public.account_invitation_request(status, created_at DESC);

ALTER TABLE public.account_invitation_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_invitation_request FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_invitation_request FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public.account_invitation_request FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public.account_invitation_request FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.account_invitation_request TO service_role;
  END IF;
END $$;
-- No client policies: authenticated HTTP enforces role and requester rules.
COMMIT;
