-- Migration 36: the web app's database sessions end when one transaction runs past three minutes.
--
-- On 8 Dec 2026 web connections were seen wedged in Supabase's transaction pooler: a query from the
-- app (sectionary_app) sat "active", waiting for the app's next message, for minutes, while the app
-- waited for the database's answer. Each wedged query held one of the web server's five connections
-- until its pool was dropped, and everything else queued behind the rest: the lag when moving
-- between tabs. A cancel cannot reach it, since the database is running nothing.
--
-- transaction_timeout (Postgres 17) ends any session whose transaction, or single statement, has run
-- this long, including while it waits for the client, so a wedged session frees its connection by
-- itself. Three minutes is well past anything the app does on purpose: every statement already stops
-- at the database's statement_timeout of two minutes, and the longest transaction (the benchmarks
-- rebuild, about 3,000 inserts) takes well under one.
--
-- Only sectionary_app: migrations and the capture pipeline sign in as the owner role and are not
-- touched. It applies to sessions that start after this; the pooler's existing ones keep the old
-- setting until they are replaced. To undo: ALTER ROLE sectionary_app RESET transaction_timeout;

ALTER ROLE sectionary_app SET transaction_timeout = '3min';
