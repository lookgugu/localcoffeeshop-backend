#!/usr/bin/env node

/**
 * Turn approved community submissions into a directory migration (backend #24).
 *
 * Reads approved submissions and their review records (read-only), checks
 * them against the published directory, geocodes them, and
 * prints a plan. With --write it also writes one forward-only migration to
 * migrations/, to be opened as a normal data PR: CI and review still gate
 * what reaches the live directory. Nothing is published until that PR merges
 * and deploys. See docs/security/community-submissions.md, "Publication".
 *
 * The directory is checked as it will be when deployed: a temporary copy of
 * --directory with every migration in --migrations-dir applied by the real
 * scripts/migrate.js (the tracked file only gets them at boot), so shops added
 * by data migrations, including earlier publications, are visible. The file
 * itself is never written.
 *
 * Usage:
 *   node scripts/publish-approved.js (--postgres | --db <sqlite file>)
 *       [--write] [--offline] [--allow-duplicate <id>]... [--republish <id>]...
 *       [--date YYYY-MM-DD]
 *       [--directory <sqlite file>] [--migrations-dir <dir>]
 *
 *   --postgres         read the production queue as the reviewer login
 *                      (REVIEW_DATABASE_URL, in a read-only session)
 *   --db <file>        read the queue from a local SQLite file (dev, tests)
 *   --write            write the migration (default: print the plan only)
 *   --offline          skip the US Census geocoder; use ZIP centroids only
 *   --allow-duplicate  publish a new shop even though the state already has a
 *                      shop with the same name (repeatable)
 *   --republish        plan again a submission an earlier migration marked
 *                      published but that is not in the directory (listed
 *                      under notApplied; repeatable)
 *   --directory        directory database (default data/coffee_shops.db); never
 *                      written: planning uses an up-to-date temporary copy
 *   --migrations-dir   where migrations live (default migrations/)
 *
 * Exit codes: 0 ok, 1 refused/failed, 2 usage error. Results are JSON on stdout.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { parseArgs } = require('util');
const sqlite3 = require('sqlite3');
const enums = require('../src/enums');
const { makeGeocoder } = require('../src/lib/geocoder');
const {
    SOURCE_PREFIX, findPublishedIds, planPublication, migrationFileName, renderMigration,
} = require('./lib/publication');
const { sameLogin, reviewerLoginProblem } = require('./lib/reviewer-login');

const ROOT = path.join(__dirname, '..');
const ID_PATTERN = /^[1-9][0-9]{0,9}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UNSAFE_OUTPUT_CHARS = /[\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;
const QUEUE_COLUMNS = `s.id, s.kind, s.target_shop_id, s.name, s.address, s.state, s.price_level,
    s.phone_number, s.website, s.description, s.language_code, s.created_at,
    r.new_status, r.reviewer, r.payload_sha256, r.decided_at`;
const QUEUE_SQL = `SELECT ${QUEUE_COLUMNS}
    FROM shop_submissions s LEFT JOIN submission_reviews r ON r.submission_id = s.id
    WHERE s.status = 'approved' ORDER BY s.id`;

class UsageError extends Error {}
class RefusedError extends Error {}

function parseCli(argv) {
    let parsed;
    try {
        parsed = parseArgs({
            args: argv,
            options: {
                db: { type: 'string' },
                postgres: { type: 'boolean' },
                write: { type: 'boolean' },
                offline: { type: 'boolean' },
                'allow-duplicate': { type: 'string', multiple: true },
                republish: { type: 'string', multiple: true },
                date: { type: 'string' },
                directory: { type: 'string' },
                'migrations-dir': { type: 'string' },
            },
            strict: true,
            allowPositionals: false,
        });
    } catch (err) {
        throw new UsageError(err.message);
    }
    const v = parsed.values;
    if ((v.db !== undefined) === Boolean(v.postgres)) {
        throw new UsageError('give exactly one of --postgres or --db <sqlite file>');
    }
    const ids = (flag) => {
        const set = new Set();
        for (const raw of v[flag] || []) {
            if (!ID_PATTERN.test(raw)) throw new UsageError(`--${flag} needs a submission id, got ${JSON.stringify(raw)}`);
            set.add(Number(raw));
        }
        return set;
    };
    const allow = ids('allow-duplicate');
    const republish = ids('republish');
    const date = v.date || new Date().toISOString().slice(0, 10);
    if (!DATE_PATTERN.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
        throw new UsageError('--date must be YYYY-MM-DD');
    }
    return {
        queue: v.postgres ? { postgres: true } : { db: v.db },
        write: Boolean(v.write),
        offline: Boolean(v.offline),
        allowDuplicates: allow,
        republish,
        date,
        directory: path.resolve(v.directory || path.join(ROOT, 'data', 'coffee_shops.db')),
        migrationsDir: path.resolve(v['migrations-dir'] || path.join(ROOT, 'migrations')),
    };
}

// --- Directory: an up-to-date temporary copy -------------------------------------

/**
 * Copy the directory database and apply every pending migration from
 * `migrationsDir` with the real runner. Returns the copy's path, the number
 * of migrations applied, and a cleanup function.
 */
function migratedDirectoryCopy(file, migrationsDir) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        throw new RefusedError(`directory database ${JSON.stringify(file)} is not an existing file`);
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lcs-publish-'));
    const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
    try {
        const copy = path.join(tmp, 'directory.db');
        fs.copyFileSync(file, copy);
        const res = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'migrate.js'), 'up'], {
            cwd: ROOT,
            env: { ...process.env, DB_PATH: copy, MIGRATIONS_DIR: migrationsDir },
            encoding: 'utf8',
        });
        if (res.status !== 0) {
            throw new RefusedError(`bringing the directory copy up to date failed: ${(res.stderr || res.stdout).trim().split('\n').pop()}`);
        }
        const applied = /Successfully applied (\d+) migration/.exec(res.stdout);
        return { file: copy, migrationsApplied: applied ? Number(applied[1]) : 0, cleanup };
    } catch (err) {
        cleanup();
        throw err;
    }
}

// --- SQLite (read-only) -------------------------------------------------------

function openReadOnly(file, label) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        throw new RefusedError(`${label} ${JSON.stringify(file)} is not an existing file`);
    }
    return new Promise((resolve, reject) => {
        const db = new sqlite3.Database(file, sqlite3.OPEN_READONLY, (err) => (err ? reject(err) : resolve(db)));
    });
}

const all = (db, sql, params = []) => new Promise((resolve, reject) => {
    db.all(sql, params, (e, rows) => (e ? reject(e) : resolve(rows)));
});
const close = (db) => new Promise((resolve) => db.close(() => resolve()));

async function directoryReader(file) {
    const db = await openReadOnly(file, 'directory database');
    const one = async (sql, params) => (await all(db, sql, params))[0] || null;
    return {
        getById: (id) => one('SELECT id, name, address, state, price_level, latitude, longitude FROM coffee_shops WHERE id = ?', [id]),
        findBySource: (source) => one('SELECT id FROM coffee_shops WHERE source_file = ? LIMIT 1', [source]),
        findExact: (name, address) => one('SELECT id FROM coffee_shops WHERE lower(name) = lower(?) AND address = ? LIMIT 1', [name, address]),
        findByNameInState: (name, state) => one(
            'SELECT id, address FROM coffee_shops WHERE lower(name) = lower(?) AND state = ? ORDER BY id LIMIT 1', [name, state],
        ),
        hasListingsInState: async (state) => Boolean(await one(
            'SELECT 1 FROM coffee_shops WHERE state = ? AND (source_file IS NULL OR source_file NOT LIKE ?) LIMIT 1', [state, `${SOURCE_PREFIX}%`],
        )),
        close: () => close(db),
    };
}

// --- Queue sources --------------------------------------------------------------

function toInt(value) {
    return value === null || value === undefined ? null : Number(value);
}

function toRow(r) {
    return {
        id: toInt(r.id),
        kind: r.kind,
        target_shop_id: toInt(r.target_shop_id),
        name: r.name,
        address: r.address,
        state: r.state,
        price_level: r.price_level,
        phone_number: r.phone_number,
        website: r.website,
        description: r.description,
        language_code: r.language_code,
        created_at: toInt(r.created_at),
        review: r.new_status ? {
            new_status: r.new_status,
            reviewer: r.reviewer,
            payload_sha256: r.payload_sha256,
            decided_at: toInt(r.decided_at),
        } : null,
    };
}

async function readSqliteQueue(file) {
    const db = await openReadOnly(file, 'queue database');
    try {
        return (await all(db, QUEUE_SQL)).map(toRow);
    } finally {
        await close(db);
    }
}

async function readPostgresQueue(env) {
    const databaseUrl = env.REVIEW_DATABASE_URL;
    if (!databaseUrl) {
        throw new UsageError('--postgres needs REVIEW_DATABASE_URL (the reviewer login; never the app\'s DATABASE_URL)');
    }
    if (env.DATABASE_URL && sameLogin(databaseUrl, env.DATABASE_URL)) {
        throw new RefusedError('REVIEW_DATABASE_URL is the same login as DATABASE_URL (the API\'s login); use the reviewer login');
    }
    const { Client } = require('pg');
    const { connectionOptions } = require('../src/queue/postgres-pool');
    const client = new Client({
        ...connectionOptions(databaseUrl, env.REVIEW_DATABASE_CA_CERT || env.DATABASE_CA_CERT || undefined),
        connectionTimeoutMillis: 5000,
        application_name: 'lcs-publish-approved',
    });
    client.on('error', () => {});
    try {
        await client.connect();
    } catch (err) {
        throw new RefusedError(`could not connect to REVIEW_DATABASE_URL: ${err.message}`);
    }
    try {
        // Read-only by construction, whatever the login may do.
        await client.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY');
        await client.query('SET statement_timeout = 15000');
        // The URL check above misses a host alias for the same server; the
        // login's privileges don't (backend #36).
        const problem = await reviewerLoginProblem(async (sql) => (await client.query(sql)).rows);
        if (problem) throw new RefusedError(problem);
        const { rows } = await client.query(QUEUE_SQL);
        return rows.map(toRow);
    } catch (err) {
        if (err instanceof RefusedError) throw err;
        throw new RefusedError(`reading the queue failed: ${err.message}`);
    } finally {
        await client.end().catch(() => {});
    }
}

// --- Main -----------------------------------------------------------------------

function print(result) {
    const json = JSON.stringify(result, null, 2)
        .replace(UNSAFE_OUTPUT_CHARS, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
    process.stdout.write(`${json}\n`);
}

function summarize(entry) {
    return {
        id: entry.id,
        kind: entry.kind,
        ...(entry.kind === 'update' ? { targetShopId: entry.target.id } : {}),
        name: entry.name,
        address: entry.address,
        state: entry.state,
        priceLevel: entry.priceLevel || null,
        coordinates: entry.point.source,
    };
}

async function main(argv, env) {
    const opts = parseCli(argv);
    if (!fs.existsSync(opts.migrationsDir) || !fs.statSync(opts.migrationsDir).isDirectory()) {
        throw new RefusedError(`migrations directory ${JSON.stringify(opts.migrationsDir)} does not exist`);
    }
    const rows = opts.queue.postgres ? await readPostgresQueue(env) : await readSqliteQueue(path.resolve(opts.queue.db));
    const snapshot = migratedDirectoryCopy(opts.directory, opts.migrationsDir);
    let directory;
    try {
        directory = await directoryReader(snapshot.file);
    } catch (err) {
        snapshot.cleanup();
        throw err;
    }
    const geocode = makeGeocoder(opts.offline
        ? { fetchImpl: () => Promise.reject(new Error('offline')) }
        : {});

    let plan;
    try {
        plan = await planPublication({
            rows,
            published: findPublishedIds(opts.migrationsDir),
            directory,
            geocode,
            enums,
            allowDuplicates: opts.allowDuplicates,
            republish: opts.republish,
        });
    } finally {
        await directory.close();
        snapshot.cleanup();
    }

    const result = {
        dryRun: !opts.write,
        approved: rows.length,
        directoryMigrationsApplied: snapshot.migrationsApplied,
        publish: plan.publish.map(summarize),
        held: plan.held,
        skipped: plan.skipped,
        notApplied: plan.notApplied,
    };

    if (plan.publish.length && opts.write) {
        const name = migrationFileName(fs.readdirSync(opts.migrationsDir), opts.date);
        const file = path.join(opts.migrationsDir, name);
        fs.writeFileSync(file, renderMigration(plan.publish, opts.date), { flag: 'wx' });
        result.migration = path.relative(process.cwd(), file);
        result.next = 'Review the file, then open it as a data PR. Nothing is live until that PR merges and deploys.';
    } else if (plan.publish.length) {
        result.next = 'Dry run. Re-run with --write to create the migration.';
    } else {
        result.next = 'Nothing to publish.';
    }
    print(result);
    if (plan.notApplied.length) {
        process.stderr.write(`warning: ${plan.notApplied.length} submission(s) marked published are not in the directory `
            + `(${plan.notApplied.map((n) => n.id).join(', ')}); see notApplied\n`);
    }
}

main(process.argv.slice(2), process.env).then(
    () => { process.exitCode = 0; },
    (err) => {
        process.stderr.write(`error: ${err.message.replace(UNSAFE_OUTPUT_CHARS, '?').replace(/[\u0000-\u001F]/g, '?')}\n`);
        process.exitCode = err instanceof UsageError ? 2 : 1;
    },
);
