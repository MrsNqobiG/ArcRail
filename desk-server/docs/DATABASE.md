# Database (Neon Postgres)

ArcRail keeps merchant books, the engine journal and (from the next steps) API keys, idempotency keys and webhooks in Postgres. **Testnet only.** With no `DATABASE_URL` the desk keeps using the JSON files in `.data/`, so nothing changes until you opt in.

## Set up Neon (about 5 minutes)

1. Sign up at <https://neon.tech> (free plan is enough for the testnet).
2. **Create a project.** Pick the region nearest you (for South Africa: an EU region such as Frankfurt `eu-central-1`). Keep the default Postgres version and database name.
3. On the project dashboard press **Connect**. Tick **Connection pooling** so the string contains `-pooler` in the host, and copy it. It looks like `postgresql://user:pass@ep-xxx-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require`.
4. Put it in the repo's `.env` (git-ignored) as one line: `DATABASE_URL=<the string>`.
5. Start the desk. It creates the tables itself (versioned SQL in `migrations/`). Or run `npm run db:migrate` first.
6. **Move today's data across once:** `npm run db:import`. It copies `.data/poc-books.json` and `.data/journal.jsonl`. It refuses to overwrite books already in the database unless you add `-- --force`; the journal is only ever appended to.

From then on the database is the source of truth for the books. The engine still writes its sealed journal to `.data/journal.jsonl` first (so nothing is signed unless the line is on disk) and the desk copies each new line into the append-only `journal` table. On a new machine the desk rebuilds the file from the database before it signs anything. If the file and the database disagree, the desk refuses rather than guess.

## Never losing access

| What | How |
| --- | --- |
| Manual backup | `npm run db:backup` writes `.data/backups/arcrail-backup-<time>.json` (git-ignored): books, journal and every platform table. |
| Automatic backup | The server writes one per UTC day to the same folder and keeps the newest 30. |
| Restore | `npm run db:restore -- .data/backups/arcrail-backup-<time>.json`. Books are replaced by the backup's; the journal is only appended to and the restore is refused if the journal disagrees. A backup of the current state is written first. |
| Works without a database | With no `DATABASE_URL` the same commands back up and restore the JSON files. A backup from one restores onto the other. |

Copy the backup folder somewhere off this machine now and then (cloud drive, USB). The automatic backups live on the same disk as the desk, so they protect against mistakes, not against losing the disk. The database itself is your off-machine copy; Neon's own recovery below covers the rest.

## Neon's own recovery

- **Point-in-time restore.** Neon keeps change history (6 hours on the free plan; up to 30 days on paid plans). In the console open your project, **Branches**, pick the branch, **Restore**, and choose a time (or an LSN). Neon can restore in place (the old state is kept as a backup branch it creates for you) or into a new branch.
- **Branching.** A branch is an instant copy-on-write copy of the database. Make one before risky work (`Branches` → `Create branch`, from now or a past time), point a second `.env` at the branch's connection string to try changes, and delete it when done. It never touches the main branch.
- Do both: Neon restore for "undo the last hour", `db:backup` for "I want a file I control".

## Notes

- The pooled string is required for production use; it works because the desk takes its write lock as a short row lease, not a session lock. See `src/lib/poc/storepg.server.ts`.
- Several desk instances can run against one database: a change claims the merchant's row under `SELECT ... FOR UPDATE`, and saves are fenced on the lease so a stalled instance cannot overwrite newer books.
- Migrations run in order from the `migrations/` folder, relative to the folder the server starts in (override with `ARC_MIGRATIONS_DIR`).
