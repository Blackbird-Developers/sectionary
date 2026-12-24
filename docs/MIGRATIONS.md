# Migrations: order, checks, release and going back

Only Lane B writes migrations (CONTRIBUTING.md). This page is how a branch with
migrations gets from a laptop to the live database without surprising anyone.

## How they run

`npm run db:migrate` (in `platform/`) runs every `.sql` file in
`platform/drizzle/`, in name order, each once, each in its own transaction. The
table `sectionary_migrations` records the names that ran. A file's name is its
only identity:

- A file that has run anywhere is never renamed or edited. Renamed, it would run
  a second time. Edited, the databases that already ran it would never get the
  change.
- Two files may share a number only when both have already run (0002 and 0045
  are such pairs). They are history, and both names stay.
- There is no down migration. Going back is a new migration that undoes the
  change, or a restore (below).

## Before a branch with migrations merges

1. **Ask the ledger.** `npm run db:ledger` compares the files with what the
   database in `platform/.env` has run. It reads only: one `SELECT` in a
   read-only transaction. Add the other branches that carry migrations, so
   their numbers are counted too:

   ```
   npm run db:ledger -- --ref origin/<other-branch> --ref origin/<draft>
   ```

   It lists each file as run or not run, the free numbers, and any problem: a
   file not yet run that sorts before one already run, a name the database ran
   that no branch has, a number two unrun files both took. `--files-only` checks
   the numbering without a database.

2. **Renumber only what has run nowhere.** If the ledger shows your file as run
   in any database, its name is fixed; move the other one. If neither has run,
   the branch that merges second takes the next free number.

3. **Run the real-Postgres tests.** `npm run test:pg` (needs Docker) starts a
   throwaway Postgres 17, and removes it afterwards. It checks that:

   - every file applies to an empty database;
   - a database that already has main's migrations, and then gets this
     branch's, ends as the same database as an empty one (columns, constraints,
     indexes, functions, triggers, policies and grants are compared);
   - no migration main already has was edited or removed;
   - the Data API roles hold nothing and the web app's role reads but does not own;
   - the queues hold when several sessions act at the same moment.

   `npm test` runs the same files and skips them, saying why, when
   `TEST_DATABASE_URL` is not set. The tests refuse a database that is not on
   this machine.

4. **Tests that need two sessions go in `src/*.pg.test.ts`.** PGlite, which the
   other tests use, serves every connection from one session, so a lock is
   never contended there. `race()` in `platform/src/pg-db.ts` starts every
   attempt on its own connection at the same moment.

## Release order

The web app checks the ledger when a new server starts
(`web/src/server/migrations.ts`). Its build carries the names of the migrations
it was built with, and `/api/health` answers 503 while the database is missing
any of them, so the new servers never take traffic and the deploy rolls back.
This holds even when the feature the migration serves is switched off.

So, for every change that carries a migration:

1. Merge order is settled and the ledger shows no problem.
2. A fresh backup exists, and someone has restored one like it before.
3. The migration is applied to the live database (`npm run db:migrate`, by the
   person who has the owner connection), with everyone told.
4. `npm run db:ledger` shows it as run.
5. Then the code merges and deploys.

A migration must therefore work with the code that is live **before** it: add
columns and tables, do not drop or rename what the live code still reads. A
removal comes in a later migration, after the code that stopped using it is live.

## Stopping and going back

| What went wrong | What to do |
|---|---|
| The migration fails while applying | Nothing was changed: each file runs in one transaction and its name is recorded in the same one. Fix the file (it has run nowhere) and apply again. |
| It applied, the code is not merged yet | Stop here. The live code does not know the new tables and columns, and added ones do not disturb it. Decide calmly: fix forward with a new migration, or leave it. |
| It applied, the code deployed, the feature misbehaves | Turn the feature's switch off (new features ship behind one, off by default). Then revert the code if needed. The database stays as it is; a build without the migration's file does not ask for it. |
| The data itself is wrong | Write a migration that puts it right. If that is not possible, restore: Supabase's daily backup, or point-in-time recovery, into a new project first, and copy back only what is needed. A full restore loses everything written since the backup, so it is the last resort and the lead's decision. |

Do not delete a row from `sectionary_migrations` to make a file run again, and
do not edit a file that has run. Both leave databases that disagree with the
repository in a way no check here can see.
