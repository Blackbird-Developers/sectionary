-- Migration 42: the code that confirms deleting an account (docs/ACCOUNT-DELETION.md).
--
-- "Delete my account" asks for a six-digit code emailed to the account's address. Until now that was Supabase's
-- sign-in email, which said "Your sign-in code" and confused people deleting their account. The web app now makes
-- its own code and sends its own email through SES (web/src/server/delete-codes.ts, web/src/server/email.ts).
--
--   account_delete_codes  At most one live code per account. Only a keyed hash of the code is stored (HMAC from
--                         AUTH_ENCRYPTION_KEY, with the user id), so a copy of the table cannot be tried against
--                         the million possible codes. It lasts 15 minutes, works once, and five wrong tries end it.
--                         A new request replaces the old code. The row goes with the account (CASCADE), so a
--                         delete leaves nothing here.
--
-- Hand-written, mirrored in platform/src/schema.ts.

CREATE TABLE account_delete_codes (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Same posture as every table since migration 11: RLS on, nothing for the Data API roles, and the web app's role
-- (migration 12) writes it.
ALTER TABLE account_delete_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON account_delete_codes FROM anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON account_delete_codes TO sectionary_app;
CREATE POLICY "web app" ON account_delete_codes TO sectionary_app USING (true) WITH CHECK (true);
