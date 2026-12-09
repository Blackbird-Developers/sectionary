-- Migration 38: close the database's functions to Supabase's anon and authenticated roles, as migration 11 did
-- for tables and sequences.
--
-- Supabase's default privileges let both roles run every function made in public, so through the Data API
-- (PostgREST, /rest/v1/rpc/...) anyone holding the publishable key could call them. The app never does: the
-- server talks to Postgres directly as sectionary_app. Migrations 18 and 26 revoked their functions from both
-- roles; migration 35's queue_retake and queue_retake_job were revoked only from PUBLIC. Here every function in
-- public is revoked from both, and functions made later by this role (the one running migrations) are not
-- granted to them either. sectionary_app keeps what it was granted (queue_retake, migration 35). The Data API
-- should be switched off as well (docs/OPS.md, Security).

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
