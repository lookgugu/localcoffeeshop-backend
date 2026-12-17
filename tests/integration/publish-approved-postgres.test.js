/**
 * Integration Tests — npm run publish:approved --postgres
 *
 * Reads approved submissions from a real Postgres queue as a real LOGIN in
 * the lcs_reviewer role (through REVIEW_DATABASE_URL, as in production), in a
 * read-only session, and plans them against a SQLite directory.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { Pool } = require('pg');
const sqlite3 = require('sqlite3');

const { describePg, createPgTestDatabase, PG_URL } = require('../helpers/pgTestDb');
const { migratePostgres } = require('../../src/queue/postgres-migrate');
const { payloadDigest } = require('../../scripts/lib/submission-digest');

const ROOT = path.join(__dirname, '..', '..');
const CLI = path.join(ROOT, 'scripts', 'publish-approved.js');

function envFor(url, extra = {}) {
    const env = { ...process.env };
    for (const k of ['DATABASE_URL', 'DATABASE_CA_CERT', 'REVIEW_DATABASE_CA_CERT', 'REVIEW_DATABASE_URL']) delete env[k];
    if (url !== undefined) env.REVIEW_DATABASE_URL = url;
    return { ...env, ...extra };
}

function cli(args, env) {
    const res = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8', env });
    return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

function buildDirectory(file) {
    return new Promise((resolve, reject) => {
        const db = new sqlite3.Database(file, (err) => {
            if (err) return reject(err);
            return db.exec(`
                CREATE TABLE coffee_shops (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, address TEXT NOT NULL,
                    price_level TEXT, language_code TEXT DEFAULT 'en', source_file TEXT, created_at TIMESTAMP, state TEXT,
                    latitude REAL, longitude REAL);
                INSERT INTO coffee_shops (name, address, price_level, state, source_file, latitude, longitude)
                    VALUES ('Maine Seed', '1 Fore St, Portland, ME 04101, USA', '', 'ME', 'state_me.json', 43.65, -70.26);`,
            (e) => db.close(() => (e ? reject(e) : resolve())));
        });
    });
}

describePg('scripts/publish-approved.js --postgres', () => {
    const suffix = `${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
    const reviewer = `lcs_pubrev_${suffix}`;
    const password = crypto.randomBytes(12).toString('hex');
    let admin;
    let pg;
    let tmp;
    let directory;
    let migrations;

    const loginUrl = (dbUrl) => {
        const url = new URL(dbUrl);
        url.username = reviewer;
        url.password = password;
        return url.toString();
    };

    beforeAll(async () => {
        admin = new Pool({ connectionString: PG_URL, max: 1 });
        await admin.query(`DO $$ BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lcs_reviewer') THEN CREATE ROLE lcs_reviewer NOLOGIN; END IF;
        END $$`);
        await admin.query(`CREATE ROLE ${reviewer} LOGIN PASSWORD '${password}' IN ROLE lcs_reviewer`);
    });

    afterAll(async () => {
        await admin.query(`DROP ROLE IF EXISTS ${reviewer}`);
        await admin.end();
    });

    beforeEach(async () => {
        pg = await createPgTestDatabase();
        await migratePostgres(pg.pool);
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lcs-pub-pg-'));
        directory = path.join(tmp, 'directory.db');
        await buildDirectory(directory);
        migrations = path.join(tmp, 'migrations');
        fs.mkdirSync(migrations);

        // One approved (with its audit row), one pending.
        const { rows } = await pg.pool.query(`INSERT INTO shop_submissions
            (kind, target_shop_id, name, address, state, price_level, phone_number, website, description, language_code, created_at)
            VALUES ('create', NULL, 'Harbor Light Coffee', '12 Commercial St, Portland, Maine 04101', 'ME', NULL, NULL, NULL, NULL, 'en', 1700000000),
                   ('create', NULL, 'Not Yet', '13 Commercial St, Portland, Maine 04101', 'ME', NULL, NULL, NULL, NULL, 'en', 1700000001)
            RETURNING *`);
        const approved = { ...rows[0], id: Number(rows[0].id), target_shop_id: null, created_at: Number(rows[0].created_at) };
        await pg.pool.query(`INSERT INTO submission_reviews (submission_id, old_status, new_status, reviewer, reason, payload_sha256, decided_at)
            VALUES ($1, 'pending', 'approved', 'owner', 'checked on Maps', $2, 1767225600)`, [approved.id, payloadDigest(approved)]);
        await pg.pool.query("UPDATE shop_submissions SET status = 'approved' WHERE id = $1", [approved.id]);
    });

    afterEach(async () => {
        await pg.drop();
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    const args = (extra = []) => ['--postgres', '--directory', directory, '--migrations-dir', migrations, '--offline',
        '--date', '2099-01-01', ...extra];

    it('plans and writes approved submissions read as the reviewer login', () => {
        const res = cli(args(['--write']), envFor(loginUrl(pg.url)));
        expect(res.stderr).toBe('');
        expect(res.status).toBe(0);
        const out = JSON.parse(res.stdout);
        expect(out.approved).toBe(1);
        expect(out.publish).toEqual([expect.objectContaining({
            id: 1, kind: 'create', name: 'Harbor Light Coffee', address: '12 Commercial St, Portland, ME 04101, USA', coordinates: 'zip',
        })]);
        const sql = fs.readFileSync(path.join(migrations, '20990101_01_publish_community_submissions.sql'), 'utf8');
        expect(sql).toMatch(/^-- published-submission: 1 create, approved 2026-01-01 by owner$/m);
    });

    it('leaves the queue untouched (read-only session)', async () => {
        const before = (await pg.pool.query('SELECT id, status FROM shop_submissions ORDER BY id')).rows;
        cli(args(['--write']), envFor(loginUrl(pg.url)));
        expect((await pg.pool.query('SELECT id, status FROM shop_submissions ORDER BY id')).rows).toEqual(before);
        expect((await pg.pool.query('SELECT COUNT(*)::int AS n FROM submission_reviews')).rows[0].n).toBe(1);
    });

    it('needs REVIEW_DATABASE_URL and refuses the app\'s DATABASE_URL', () => {
        const none = cli(args(), envFor(undefined));
        expect(none.status).toBe(2);
        expect(none.stderr).toMatch(/--postgres needs REVIEW_DATABASE_URL/);
        const same = cli(args(), envFor(loginUrl(pg.url), { DATABASE_URL: loginUrl(pg.url) }));
        expect(same.status).toBe(1);
        expect(same.stderr).toMatch(/same login as DATABASE_URL/);
        // The same login spelled differently (backend #36).
        const variant = cli(args(), envFor(`${loginUrl(pg.url)}${loginUrl(pg.url).includes('?') ? '&' : '?'}sslmode=disable`,
            { DATABASE_URL: loginUrl(pg.url) }));
        expect(variant.status).toBe(1);
        expect(variant.stderr).toMatch(/same login as DATABASE_URL/);
    });

    it('refuses a login with more than reviewer privileges, such as the owner (backend #36)', () => {
        const res = cli(args(), envFor(pg.url));
        expect(res.status).toBe(1);
        expect(res.stderr).toMatch(/has more than lcs_reviewer privileges/);
        expect(res.stdout).toBe('');
    });
});
