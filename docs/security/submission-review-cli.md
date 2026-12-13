# Private submission review CLI (operator tooling)

> **2026-11-22 (backend #20):** the tool now also works on the production queue in Postgres (`--postgres`, as an `lcs_reviewer` login). See [Postgres: the production queue](#postgres-the-production-queue). Everything below about SQLite still applies to `--db`.

Originally written 2026-10-17 (branch `feat/submission-review-local-20261017`, base `a41e136`) for SQLite copies only.

`scripts/review-submissions.js` lets an operator **list, inspect and record a moderation decision** on rows in the `shop_submissions` queue (see [community-submissions.md](community-submissions.md)). It is a command-line tool run from an operator's machine. Nothing in `src/` imports it, it has no HTTP surface, and a test enforces this (`scope guard` in `tests/integration/review-submissions.test.js`).

It does **not** publish anything. Submissions stay closed in production (`SUBMISSIONS_ENABLED` unset) until the release gate in [community-submissions.md](community-submissions.md#release-gate-before-submissions_enabledtrue) is met.

## What a decision means

| Command | Stored status | Meaning |
|---|---|---|
| `approve` | `approved` | A moderator judged the proposal acceptable. **It is NOT published.** |
| `reject` | `rejected` | A moderator declined the proposal. |

The tool never reads or writes `coffee_shops`. Every `show`, dry-run and apply output carries `"published": false` plus a notice saying so. Publication is a separate step: `npm run publish:approved` turns approved submissions into a migration for a reviewed data PR (see [Publication](community-submissions.md#publication)).

*Naming decision.* The commands keep the existing schema vocabulary (`approved`/`rejected`, already enforced by the `shop_submissions` CHECK constraint) rather than introducing `accept-for-export`. Adding a new status would mean rebuilding a forward-only table. Using a command name that differs from the stored status would make the audit harder to read. Publication (`npm run publish:approved`) treats `approved` as "eligible for a separate, human-reviewed publication change", not as "live".

## Usage

```bash
DB=/path/outside/repo/copy.db          # required; there is no default
node scripts/review-submissions.js --db "$DB" list [--status pending|approved|rejected|all] [--limit 1-500]
node scripts/review-submissions.js --db "$DB" show <id>
# copy payloadSha256 from `show`, then:
node scripts/review-submissions.js --db "$DB" approve <id> --expect-sha256 <hex> --reviewer <id> --reason "<text>"          # dry run
node scripts/review-submissions.js --db "$DB" approve <id> --expect-sha256 <hex> --reviewer <id> --reason "<text>" --apply  # writes
```

`reject` takes the same options. Every command needs exactly one of `--db <path>` or `--postgres`. Output is JSON on stdout. Errors go to stderr. Exit codes: `0` ok, `1` refused/failed, `2` usage error.

## Safety properties with `--db` (each covered by a subprocess test against a real SQLite file)

- **Database selection.** `--db` is mandatory. `:memory:`, `file:` URIs and empty values are rejected. The path must already exist as a regular file and is opened without `OPEN_CREATE`, so a typo never creates a database. The tracked `data/coffee_shops.db` is refused by canonical path and by inode, so absolute, relative, `..`, file-symlink and directory-symlink spellings are all refused. All arguments are validated **before** the database is touched.
- **No automatic migrations.** If `shop_submissions` or `submission_reviews` is missing, the tool refuses and tells the operator to run `npm run migrate -- up` explicitly against that file.
- **Read-only by default.** `list`, `show` and decision dry runs open the file `OPEN_READONLY`. Tests prove the file and its directory are byte-identical afterwards (no journal). Only `--apply` opens read-write.
- **Minimal output.** Columns come from an explicit allowlist (never `SELECT *`), so request metadata such as an IP, user agent or token would not be printed even if a future schema added it. Output escapes C0/C1 controls, DEL, line separators and bidi overrides. Echoed error text is sanitized.
- **Explicit mutation gates.** A decision requires a strict submission id (`^[1-9][0-9]{0,9}$`), `--expect-sha256`, `--reviewer` (1–64 of `A-Za-z0-9._@-`), `--reason` (1–500 chars after trimming, single line) and `--apply`. Duplicate, unknown or misplaced options are usage errors.
- **Stale-review protection.** `payloadSha256` is SHA-256 over `JSON.stringify(["lcs-shop-submission-v1", id, kind, target_shop_id, name, address, state, price_level, phone_number, website, description, language_code, created_at])`. If the row's content changed after `show`, or the digest belongs to another submission, both dry run and apply refuse it as `stale review`. Status is not part of the digest; it is guarded separately.
- **Pending-only, final, atomic.** Apply runs in `BEGIN IMMEDIATE`. It re-reads the row, checks the digest and `status = 'pending'`, inserts the audit row, then runs `UPDATE … WHERE id = ? AND status = 'pending'` (exactly one row), then commits. Any failure rolls back both writes; this is tested by injecting a trigger failure after the audit insert. Replays and contradicting decisions fail with "not pending". Concurrent processes wait on an explicit 5 s busy timeout, and exactly one decision lands (tested with 8 racing processes).
- **Audit table** (`migrations/20261017_03_create_submission_reviews.sql`, additive and forward-only): `submission_id` (UNIQUE), `old_status` (= `pending`), `new_status`, `reviewer`, `reason`, `payload_sha256`, `decided_at` (epoch seconds). CHECK constraints bound every field. Triggers reject `UPDATE`/`DELETE`, so rows are append-only. `migrate down` refuses the file (no down section), and the ledger and audit rows are retained.

## Postgres: the production queue

```bash
export REVIEW_DATABASE_URL='postgresql://lcs_review:…@<cluster-host>:25060/defaultdb?sslmode=require'
export REVIEW_DATABASE_CA_CERT="$(cat ca-certificate.crt)"   # the cluster's CA; falls back to DATABASE_CA_CERT
node scripts/review-submissions.js --postgres list
node scripts/review-submissions.js --postgres show <id>
node scripts/review-submissions.js --postgres approve <id> --expect-sha256 <hex> --reviewer <id> --reason "<text>" [--apply]
```

`npm run review -- <args>` is the same as `node scripts/review-submissions.js <args>`. Each queued submission is also emailed to the reviewer with these commands filled in (see [community-submissions.md](community-submissions.md#review-process)).

Same commands, gates, output and exit codes as SQLite. What differs:

- **Which login.** The URL is read only from `REVIEW_DATABASE_URL`, never from argv (so the password stays out of shell history and `ps`) and never from `DATABASE_URL` (the API's `lcs_app` login). A `REVIEW_DATABASE_URL` equal to `DATABASE_URL` is refused. TLS follows `src/queue/postgres-pool.js`: certificate verification is never turned off.
- **Least privilege, checked.** Before any command, the tool checks the login's effective privileges. It must be able to read submissions, update `status` and read/append the audit. It must **not** be able to insert or delete submissions, update any content column, update or delete the audit, or read `idempotency_keys`. So the table owner (`doadmin`, which ran the migrations), a superuser and an `lcs_app` login are all refused, even though some of them could do the job. Use a dedicated login granted `lcs_reviewer`.
- **Read-only by default.** Without `--apply` the session is set to `READ ONLY`, so Postgres itself refuses any write.
- **Atomic decision.** One transaction: `SELECT … FOR UPDATE` on the row, digest and `pending` checks, `INSERT` into `submission_reviews`, `UPDATE … SET status WHERE id = $1 AND status = 'pending'` (exactly one row), `COMMIT`. Any failure rolls back both writes. A concurrent decision waits on the row lock (`lock_timeout` 5 s), then re-reads the committed row and is refused as not pending; the audit's `UNIQUE (submission_id)` backs this up. Statements are bounded by a 15 s `statement_timeout`.
- **Schema refusals are reported, not crashes.** The migration's triggers (content immutable, status only `pending → approved|rejected`, audit append-only) and grants are the last line of defence. Their errors come back as `database refused the decision: …; nothing recorded` or `permission denied …`, exit 1.
- **Same digest.** `BIGINT` columns come back from node-postgres as strings; they are converted to numbers before printing or hashing, so a submission's `payloadSha256` is identical on both backends.
- **No migrations.** If the tables are missing it refuses and points to `npm run migrate:pg -- up`.
- **Network.** The reviewer's machine must be in the cluster's trusted sources.

Covered by `tests/integration/review-submissions-postgres.test.js`, which runs the CLI as a subprocess with real login roles against a throwaway Postgres database (CI's `postgres:16` service).

## Identity and authority

`--reviewer` is **audit attribution, not authentication.** Anyone who can run the script can type any reviewer id. The actual authority is whoever has OS-level and file-level write access to the database file. Restrict that with normal filesystem permissions for SQLite copies. On Postgres the authority is the `lcs_reviewer` login: whoever holds its password can decide, so it should be one login per reviewer (rotate or drop it when someone stops reviewing). **The owner of the review process is still unconfirmed.** Recording a reviewer id does not establish who that owner is.

## Known limitations

- The path check and the open are not one atomic operation. Someone with write access to the directories involved could swap a symlink in between. The tracked-DB refusal guards against operator mistakes, not against an adversary who already has that access.
- Free-text `reason` is stored indefinitely in an append-only table. Reviewers should not put personal data in it. Retention and redaction policy is undecided.
- A decision is final in this tool. Reopening a submission needs a separate, audited design.

## Release gates (history)

When this tool was first written, production served an ephemeral SQLite file and none of these gates were met. Durable storage (1) and review tooling on it are now done in code (backend #17, #20); the current status of every gate lives in [community-submissions.md](community-submissions.md#release-gate-before-submissions_enabledtrue). The original list, before `SUBMISSIONS_ENABLED=true`:

1. **Durable storage** chosen by the owner. Proposals, idempotency reservations/outcomes and this review audit must move together, with transactional enqueue, idempotency and capacity enforcement. Re-run the fresh/existing migration, rollback, concurrency and retention tests on that storage, plus a restore drill.
2. **Idempotency** edge cases closed on the new storage: the expired-key 409 (B-01) and fail-open on storage error (B-02b).
3. **Confirmed reviewer/owner** with a documented cadence, retention and privacy policy, plus least-privilege identities. The public app must not be able to decide or publish. Reviewer access must be separate and authenticated by the storage/OS layer.
4. **Proxy verification**: the real DigitalOcean App Platform `X-Forwarded-For` hop behaviour must be verified against `trust proxy = 1` before relying on per-IP write limits.
5. **Publication** stays a separate, explicitly reviewed change: `npm run publish:approved` writes a migration that goes through a data PR (#24).
