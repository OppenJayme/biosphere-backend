-- Invitation approval recovery and a one-time bootstrap (PR review, 2026-11-30).
--
-- PROVISIONING: an approver has claimed the request and the account is being
-- created, or creating it ended without a confirmed outcome (the final link
-- write failed, or cleanup after a failure could not be confirmed). Such a
-- request is never reported as safely retryable; POST .../reconcile checks
-- Supabase Auth and either links the account or returns it to PENDING.
--
-- bootstrap: the single first-curator invitation a Developer may send while
-- the system has never had a curator. The partial unique index allows at most
-- one bootstrap row that is not CANCELLED, so concurrent or repeated attempts
-- cannot send more than one invitation without review.
--
-- The new enum value is added on its own, outside the transaction below, and
-- nothing in this file uses it: PostgreSQL does not allow a value added in the
-- same transaction to be used yet. The open-request index is written with the
-- three closed statuses instead.
ALTER TYPE public.invitation_request_status ADD VALUE IF NOT EXISTS 'PROVISIONING';

BEGIN;
ALTER TABLE public.account_invitation_request
  ADD COLUMN provisioning_started_at TIMESTAMPTZ(6),
  ADD COLUMN bootstrap BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN last_error VARCHAR(500);

-- One open request per address, now counting PROVISIONING as open too.
DROP INDEX public.account_invitation_request_one_pending_email;
CREATE UNIQUE INDEX account_invitation_request_one_open_email
  ON public.account_invitation_request(email)
  WHERE status NOT IN ('APPROVED', 'REJECTED', 'CANCELLED');

-- At most one bootstrap invitation that was not withdrawn as unsent.
CREATE UNIQUE INDEX account_invitation_request_single_bootstrap
  ON public.account_invitation_request(bootstrap)
  WHERE bootstrap AND status <> 'CANCELLED';

-- A bootstrap row is the Developer's own first-curator invitation.
ALTER TABLE public.account_invitation_request
  ADD CONSTRAINT account_invitation_request_bootstrap_shape
  CHECK (NOT bootstrap OR (role = 'CURATOR' AND approver_role = 'CURATOR'));

-- Server-side filters page through these.
CREATE INDEX idx_account_invitation_request_approver
  ON public.account_invitation_request(approver_role, status, created_at DESC);
COMMIT;
