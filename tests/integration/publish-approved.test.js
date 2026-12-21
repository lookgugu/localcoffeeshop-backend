/**
 * Integration Tests — npm run publish:approved (scripts/publish-approved.js)
 *
 * Builds a directory database from the real migration chain, seeds published
 * shops plus approved/pending submissions in the SQLite queue, runs the CLI as
 * a subprocess, then applies the generated migration exactly as
 * scripts/migrate.js does (split on "-- migration:up|down", exec the up part)
 * and checks the result: rows, coordinates, search index, guards, re-runs.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const sqlite3 = require('sqlite3');
const { payloadDigest } = require('../../scripts/lib/submission-digest');

const ROOT = path.join(__dirname, '..', '..');
const CLI = path.join(ROOT, 'scripts', 'publish-approved.js');
const REPO_MIGRATIONS = path.join(ROOT, 'migrations');
const DATE = '2099-01-01';

function open(file) {
    return new Promise((resolve, reject) => {
        const db = new sqlite3.Database(file, (err) => (err ? reject(err) : resolve(db)));
    });
}
const all = (db, sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (e, r) => (e ? reject(e) : resolve(r))));
const exec = (db, sql) => new Promise((resolve, reject) => db.exec(sql, (e) => (e ? reject(e) : resolve())));
const close = (db) => new Promise((resolve) => db.close(() => resolve()));

async function withDb(file, fn) {
    const db = await open(file);
    try {
        return await fn(db);
    } finally {
        await close(db);
    }
}

/** The up section, parsed the way scripts/migrate.js parses it. */
function upSection(sql) {
    const parts = sql.split(/-- migration:(up|down)/i);
    const i = parts.findIndex((p) => p.trim().toLowerCase() === 'up');
    return parts[i + 1];
}

function run(args) {
    const res = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, DATABASE_URL: '' } });
    return { status: res.status, stdout: res.stdout, stderr: res.stderr, json: res.status === 0 ? JSON.parse(res.stdout) : null };
}

const SHOPS = [
    // id, name, address, state, source, lat, lon
    [1, 'Fleet Coffee', '804 Congress Ave, Austin, TX 78701, USA', 'TX', 'state_tx.json', 30.27, -97.74],
    [2, 'Old Name Cafe', '1 Main St, Austin, TX 78701, USA', 'TX', 'state_tx.json', 30.26, -97.73],
    [3, 'Maine Seed', '1 Fore St, Portland, ME 04101, USA', 'ME', 'state_me.json', 43.65, -70.26],
];

function submission(id, kind, fields) {
    return {
        id, kind, target_shop_id: null, price_level: null, phone_number: '+1 555 0100', website: 'https://example.com',
        description: 'Submitter text', language_code: 'en', created_at: 1000 + id, ...fields,
    };
}

const SUBMISSIONS = [
    { row: submission(1, 'create', { name: 'Restart Proof Roasters', address: '9 Elm St, Portland, Maine 04101', state: 'ME', price_level: 'PRICE_LEVEL_MODERATE' }), status: 'approved' },
    { row: submission(2, 'create', { name: "O'Brien's'); DROP TABLE coffee_shops; --", address: '5 Congress Ave, Austin, Texas 78701', state: 'TX' }), status: 'approved' },
    { row: submission(3, 'create', { name: 'Sneaky -- migration:down', address: '6 Congress Ave, Austin, Texas 78701', state: 'TX' }), status: 'approved' },
    { row: submission(4, 'create', { name: 'Fleet Coffee', address: '200 Lamar Blvd, Austin, Texas 78704', state: 'TX' }), status: 'approved' },
    { row: submission(5, 'create', { name: 'fleet coffee', address: '804 Congress Ave, Austin, TX 78701, USA', state: 'TX' }), status: 'approved' },
    { row: submission(6, 'update', { target_shop_id: 2, name: 'New Name Cafe', address: '1 Main St, Austin, Texas 78701', state: 'TX', price_level: 'PRICE_LEVEL_INEXPENSIVE' }), status: 'approved' },
    { row: submission(7, 'update', { target_shop_id: 999999, name: 'Ghost', address: '1 Main St, Austin, Texas 78701', state: 'TX' }), status: 'approved' },
    { row: submission(8, 'create', { name: 'Tampered', address: '7 Congress Ave, Austin, Texas 78701', state: 'TX' }), status: 'approved', badDigest: true },
    { row: submission(9, 'create', { name: 'Still Pending', address: '8 Congress Ave, Austin, Texas 78701', state: 'TX' }), status: 'pending' },
    { row: submission(10, 'create', { name: 'No Zip Cafe', address: '10 Congress Ave, Austin, Texas', state: 'TX' }), status: 'approved' },
];

const q = (v) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

/** Directory + queue in one SQLite file, as in development. */
async function buildDatabase(file) {
    await withDb(file, (db) => exec(db, `CREATE TABLE coffee_shops (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, address TEXT NOT NULL, price_level TEXT,
        language_code TEXT DEFAULT 'en', source_file TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, state TEXT);`));
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'migrate.js'), 'up'], {
        cwd: ROOT, env: { ...process.env, DB_PATH: file }, encoding: 'utf8',
    });
    await withDb(file, async (db) => {
        // The real chain creates the search index only from a data migration
        // that found its state's seed rows; make sure it exists, unindexed.
        await exec(db, "CREATE VIRTUAL TABLE IF NOT EXISTS coffee_shops_fts USING fts5(name, address, content='coffee_shops', content_rowid='id');");
        for (const [id, name, address, state, source, lat, lon] of SHOPS) {
            await exec(db, `INSERT INTO coffee_shops (id, name, address, price_level, state, source_file, latitude, longitude)
                VALUES (${id}, ${q(name)}, ${q(address)}, '', ${q(state)}, ${q(source)}, ${lat}, ${lon});`);
        }
        await exec(db, "INSERT INTO coffee_shops_fts (rowid, name, address) SELECT id, name, address FROM coffee_shops;");
        for (const { row, status, badDigest } of SUBMISSIONS) {
            await exec(db, `INSERT INTO shop_submissions (id, kind, target_shop_id, name, address, state, price_level,
                    phone_number, website, description, language_code, status, created_at)
                VALUES (${row.id}, ${q(row.kind)}, ${q(row.target_shop_id)}, ${q(row.name)}, ${q(row.address)}, ${q(row.state)},
                    ${q(row.price_level)}, ${q(row.phone_number)}, ${q(row.website)}, ${q(row.description)}, 'en', 'pending', ${row.created_at});`);
            if (status === 'approved') {
                const sha = badDigest ? 'f'.repeat(64) : payloadDigest(row);
                await exec(db, `INSERT INTO submission_reviews (submission_id, old_status, new_status, reviewer, reason, payload_sha256, decided_at)
                    VALUES (${row.id}, 'pending', 'approved', 'owner', 'checked', '${sha}', 1767225600);
                    UPDATE shop_submissions SET status = 'approved' WHERE id = ${row.id};`);
            }
        }
    });
}

function copyMigrations(dest) {
    fs.mkdirSync(dest);
    for (const f of fs.readdirSync(REPO_MIGRATIONS).filter((n) => n.endsWith('.sql'))) {
        fs.copyFileSync(path.join(REPO_MIGRATIONS, f), path.join(dest, f));
    }
}

const ftsIds = (db, term) => all(db, 'SELECT rowid AS id FROM coffee_shops_fts WHERE coffee_shops_fts MATCH ? ORDER BY rowid', [term])
    .then((rows) => rows.map((r) => r.id));

describe('publish:approved', () => {
    let tmp;
    let template;

    beforeAll(async () => {
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lcs-publish-'));
        template = path.join(tmp, 'template.db');
        await buildDatabase(template);
    }, 60000);

    afterAll(() => {
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    function caseDir() {
        const dir = fs.mkdtempSync(path.join(tmp, 'case-'));
        const db = path.join(dir, 'lcs.db');
        fs.copyFileSync(template, db);
        const migrations = path.join(dir, 'migrations');
        copyMigrations(migrations);
        return { db, migrations };
    }

    const args = ({ db, migrations }, extra = []) => [
        '--db', db, '--directory', db, '--migrations-dir', migrations, '--offline', '--date', DATE, ...extra,
    ];

    it('dry run: plans creates and updates, holds what is unsafe or doubtful, and writes nothing', () => {
        const c = caseDir();
        const before = fs.readdirSync(c.migrations).sort();
        const res = run(args(c));
        expect(res.stderr).toBe('');
        expect(res.status).toBe(0);
        const out = res.json;

        expect(out.dryRun).toBe(true);
        expect(out.approved).toBe(9); // #9 is still pending
        expect(out.publish.map((p) => p.id)).toEqual([1, 2, 6]);
        expect(out.publish[0]).toEqual({
            id: 1, kind: 'create', name: 'Restart Proof Roasters', address: '9 Elm St, Portland, ME 04101, USA',
            state: 'ME', priceLevel: 'PRICE_LEVEL_MODERATE', coordinates: 'zip',
        });
        expect(out.publish[2]).toMatchObject({ id: 6, kind: 'update', targetShopId: 2, coordinates: 'unchanged' });

        const held = Object.fromEntries(out.held.map((h) => [h.id, h.reason]));
        expect(Object.keys(held).map(Number).sort((a, b) => a - b)).toEqual([3, 4, 7, 8, 10]);
        expect(held[3]).toMatch(/cannot go into a migration/);
        expect(held[4]).toMatch(/possible duplicate of shop 1 .*--allow-duplicate 4/);
        expect(held[7]).toMatch(/target shop 999999 is not in the directory/);
        expect(held[8]).toMatch(/digest mismatch/);
        expect(held[10]).toMatch(/does not end in/);
        expect(out.skipped).toEqual([{ id: 5, reason: 'already listed as shop 1' }]);

        expect(fs.readdirSync(c.migrations).sort()).toEqual(before);
    });

    it('--write: the migration applies cleanly, publishes literally, indexes search, and only touches what it lists', async () => {
        const c = caseDir();
        const res = run(args(c, ['--write']));
        expect(res.status).toBe(0);
        const file = path.join(c.migrations, '20990101_01_publish_community_submissions.sql');
        expect(res.json.migration).toBe(path.relative(ROOT, file));
        const sql = fs.readFileSync(file, 'utf8');

        // Header markers, and the runner's split yields exactly one up section.
        expect(sql.match(/^-- published-submission: \d+/gm)).toEqual([
            '-- published-submission: 1', '-- published-submission: 2', '-- published-submission: 6',
        ]);
        expect(sql.split(/-- migration:(up|down)/i)).toHaveLength(3);
        expect(sql).not.toMatch(/Submitter text|example\.com|555 0100/); // not directory columns

        await withDb(c.db, async (db) => {
            const before = await all(db, 'SELECT id, name, address FROM coffee_shops ORDER BY id');
            await exec(db, upSection(sql));

            const added = await all(db, "SELECT name, address, state, price_level, source_file, latitude, longitude, created_at FROM coffee_shops WHERE source_file LIKE 'community_submission:%' ORDER BY source_file");
            expect(added).toEqual([
                expect.objectContaining({ name: 'Restart Proof Roasters', address: '9 Elm St, Portland, ME 04101, USA', state: 'ME',
                    price_level: 'PRICE_LEVEL_MODERATE', source_file: 'community_submission:1', created_at: `${DATE} 00:00:00` }),
                expect.objectContaining({ name: "O'Brien's'); DROP TABLE coffee_shops; --", address: '5 Congress Ave, Austin, TX 78701, USA',
                    state: 'TX', price_level: '', source_file: 'community_submission:2' }),
            ]);
            for (const row of added) {
                expect(Number.isFinite(row.latitude)).toBe(true);
                expect(Number.isFinite(row.longitude)).toBe(true);
            }

            const [shop2] = await all(db, 'SELECT name, address, price_level, latitude, longitude FROM coffee_shops WHERE id = 2');
            expect(shop2).toEqual({ name: 'New Name Cafe', address: '1 Main St, Austin, TX 78701, USA',
                price_level: 'PRICE_LEVEL_INEXPENSIVE', latitude: 30.26, longitude: -97.73 });

            // Nothing else changed.
            const after = await all(db, "SELECT id, name, address FROM coffee_shops WHERE id <> 2 AND (source_file IS NULL OR source_file NOT LIKE 'community_submission:%') ORDER BY id");
            expect(after).toEqual(before.filter((r) => r.id !== 2));

            // Search: new shops found, the renamed shop found by its new name only, once.
            const [restart] = await all(db, "SELECT id FROM coffee_shops WHERE source_file = 'community_submission:1'");
            expect(await ftsIds(db, 'Restart')).toEqual([restart.id]);
            expect(await ftsIds(db, '"New Name"')).toEqual([2]);
            expect(await ftsIds(db, '"Old Name"')).toEqual([]);
            await exec(db, "INSERT INTO coffee_shops_fts(coffee_shops_fts) VALUES('integrity-check');");
        });

        // A second run skips everything this migration published.
        const again = run(args(c));
        expect(again.json.publish).toEqual([]);
        expect(again.json.skipped.filter((s) => /already published/.test(s.reason)).map((s) => s.id)).toEqual([1, 2, 6]);
    });

    // Backend #36 finding 2: two runs before the first data PR merges each write a
    // migration for the same submission. If both merge, the second must not index
    // the shop for search again.
    it('a second migration for the same new shop does not add a second search entry', async () => {
        const c = caseDir();
        run(args(c, ['--write']));
        const sql = fs.readFileSync(path.join(c.migrations, '20990101_01_publish_community_submissions.sql'), 'utf8');
        await withDb(c.db, async (db) => {
            await exec(db, upSection(sql));
            await exec(db, upSection(sql)); // the duplicate migration
            const [restart] = await all(db, "SELECT id FROM coffee_shops WHERE source_file = 'community_submission:1'");
            expect(await all(db, "SELECT count(*) AS n FROM coffee_shops WHERE source_file = 'community_submission:1'")).toEqual([{ n: 1 }]);
            expect(await ftsIds(db, 'Restart')).toEqual([restart.id]);
            expect(await all(db, 'SELECT count(*) AS n FROM coffee_shops_fts_docsize WHERE id = ?', [restart.id])).toEqual([{ n: 1 }]);
            await exec(db, "INSERT INTO coffee_shops_fts(coffee_shops_fts) VALUES('integrity-check');");
        });
    });

    it('an update does not overwrite a shop edited after the file was generated', async () => {
        const c = caseDir();
        run(args(c, ['--write']));
        const sql = fs.readFileSync(path.join(c.migrations, '20990101_01_publish_community_submissions.sql'), 'utf8');
        await withDb(c.db, async (db) => {
            await exec(db, `INSERT INTO coffee_shops_fts (coffee_shops_fts, rowid, name, address) VALUES ('delete', 2, 'Old Name Cafe', '1 Main St, Austin, TX 78701, USA');
                UPDATE coffee_shops SET name = 'Edited Since' WHERE id = 2;
                INSERT INTO coffee_shops_fts (rowid, name, address) VALUES (2, 'Edited Since', '1 Main St, Austin, TX 78701, USA');`);
            await exec(db, upSection(sql));
            const [shop2] = await all(db, 'SELECT name, price_level FROM coffee_shops WHERE id = 2');
            expect(shop2).toEqual({ name: 'Edited Since', price_level: '' });
            expect(await ftsIds(db, '"Edited Since"')).toEqual([2]);
            expect(await ftsIds(db, '"New Name"')).toEqual([]);
            await exec(db, "INSERT INTO coffee_shops_fts(coffee_shops_fts) VALUES('integrity-check');");
        });
    });

    it('with the test schema\'s sync triggers, search stays consistent (no double indexing)', async () => {
        const c = caseDir();
        run(args(c, ['--write']));
        const sql = fs.readFileSync(path.join(c.migrations, '20990101_01_publish_community_submissions.sql'), 'utf8');
        await withDb(c.db, async (db) => {
            await exec(db, `
                CREATE TRIGGER coffee_shops_ai AFTER INSERT ON coffee_shops BEGIN
                    INSERT INTO coffee_shops_fts(rowid, name, address) VALUES (new.id, new.name, new.address);
                END;
                CREATE TRIGGER coffee_shops_au AFTER UPDATE ON coffee_shops BEGIN
                    INSERT INTO coffee_shops_fts(coffee_shops_fts, rowid, name, address) VALUES ('delete', old.id, old.name, old.address);
                    INSERT INTO coffee_shops_fts(rowid, name, address) VALUES (new.id, new.name, new.address);
                END;`);
            await exec(db, upSection(sql));
            const [restart] = await all(db, "SELECT id FROM coffee_shops WHERE source_file = 'community_submission:1'");
            expect(await ftsIds(db, 'Restart')).toEqual([restart.id]);
            expect(await ftsIds(db, '"New Name"')).toEqual([2]);
            await exec(db, "INSERT INTO coffee_shops_fts(coffee_shops_fts) VALUES('integrity-check');");
        });
    });

    it('adds nothing to a database that lists no shops in that state (fresh or test databases)', async () => {
        const c = caseDir();
        run(args(c, ['--write']));
        const sql = fs.readFileSync(path.join(c.migrations, '20990101_01_publish_community_submissions.sql'), 'utf8');
        await withDb(c.db, async (db) => {
            // Only an earlier community submission is left in TX, which doesn't count.
            await exec(db, `DELETE FROM coffee_shops WHERE state IN ('TX', 'ME');
                INSERT INTO coffee_shops (name, address, state, source_file) VALUES ('Earlier Submission', '1 Elm St, Austin, TX 78701, USA', 'TX', 'community_submission:999');`);
            await exec(db, upSection(sql));
            expect(await all(db, "SELECT source_file FROM coffee_shops WHERE source_file LIKE 'community_submission:%'"))
                .toEqual([{ source_file: 'community_submission:999' }]);
        });
    });

    // Backend #36: DC and PR were seeded from FIPS-numbered and city files, not
    // state_dc.json / state_pr.json, and the old guard dropped every new shop there.
    it('publishes a new shop in a state seeded without a state_<code>.json file (DC)', async () => {
        const c = caseDir();
        await withDb(c.db, async (db) => {
            await exec(db, `INSERT INTO coffee_shops (id, name, address, price_level, state, source_file, latitude, longitude)
                VALUES (60, 'Capitol Seed', '1 First St SE, Washington, DC 20003, USA', '', 'DC', 'state_11.json', 38.88, -77.0);
                INSERT INTO shop_submissions (id, kind, name, address, state, language_code, status, created_at)
                VALUES (60, 'create', 'Navy Yard Roasters', '60 M St SE, Washington, DC 20003', 'DC', 'en', 'pending', 1060);`);
            const row = (await all(db, 'SELECT * FROM shop_submissions WHERE id = 60'))[0];
            await exec(db, `INSERT INTO submission_reviews (submission_id, old_status, new_status, reviewer, reason, payload_sha256, decided_at)
                VALUES (60, 'pending', 'approved', 'owner', 'checked', '${payloadDigest(row)}', 1767225600);
                UPDATE shop_submissions SET status = 'approved' WHERE id = 60;`);
        });
        const res = run(args(c, ['--write']));
        expect(res.status).toBe(0);
        expect(res.json.publish.map((p) => p.id)).toContain(60);
        const sql = fs.readFileSync(path.join(c.migrations, '20990101_01_publish_community_submissions.sql'), 'utf8');
        expect(sql).not.toMatch(/state_dc\.json/);
        await withDb(c.db, async (db) => {
            await exec(db, upSection(sql));
            expect(await all(db, "SELECT name, state FROM coffee_shops WHERE source_file = 'community_submission:60'"))
                .toEqual([{ name: 'Navy Yard Roasters', state: 'DC' }]);
        });
    });

    it('holds a new shop in a state the directory lists no shops in, rather than report it published', async () => {
        const c = caseDir();
        await withDb(c.db, async (db) => {
            await exec(db, `INSERT INTO shop_submissions (id, kind, name, address, state, language_code, status, created_at)
                VALUES (61, 'create', 'Prairie Roasters', '61 Main St, Cheyenne, WY 82001', 'WY', 'en', 'pending', 1061);`);
            const row = (await all(db, 'SELECT * FROM shop_submissions WHERE id = 61'))[0];
            await exec(db, `INSERT INTO submission_reviews (submission_id, old_status, new_status, reviewer, reason, payload_sha256, decided_at)
                VALUES (61, 'pending', 'approved', 'owner', 'checked', '${payloadDigest(row)}', 1767225600);
                UPDATE shop_submissions SET status = 'approved' WHERE id = 61;`);
        });
        const out = run(args(c)).json;
        expect(out.publish.map((p) => p.id)).not.toContain(61);
        expect(out.held.find((h) => h.id === 61).reason).toMatch(/lists no shops in WY/);
    });

    // Backend #36 finding 3: a ZIP from another state put the shop at that
    // state's ZIP centroid (always with --offline, as here).
    it('holds an address whose ZIP belongs to another state', async () => {
        const c = caseDir();
        await withDb(c.db, async (db) => {
            for (const [id, address] of [[62, '62 Main St, Austin, Texas 02139'], [63, '63 Main St, Austin, Texas 00100']]) {
                await exec(db, `INSERT INTO shop_submissions (id, kind, name, address, state, language_code, status, created_at)
                    VALUES (${id}, 'create', 'Wrong Zip Cafe ${id}', '${address}', 'TX', 'en', 'pending', ${1000 + id});`);
                const row = (await all(db, `SELECT * FROM shop_submissions WHERE id = ${id}`))[0];
                await exec(db, `INSERT INTO submission_reviews (submission_id, old_status, new_status, reviewer, reason, payload_sha256, decided_at)
                    VALUES (${id}, 'pending', 'approved', 'owner', 'checked', '${payloadDigest(row)}', 1767225600);
                    UPDATE shop_submissions SET status = 'approved' WHERE id = ${id};`);
            }
        });
        const out = run(args(c)).json;
        expect(out.publish.map((p) => p.id)).toEqual([1, 2, 6]);
        expect(out.held.find((h) => h.id === 62).reason).toBe('ZIP 02139 is in MA, not TX; check the address and fix it by hand');
        expect(out.held.find((h) => h.id === 63).reason).toBe('ZIP 00100 is not a TX ZIP; check the address and fix it by hand');
    });

    it('--allow-duplicate publishes a held same-name shop', () => {
        const c = caseDir();
        const out = run(args(c, ['--allow-duplicate', '4'])).json;
        expect(out.publish.map((p) => p.id)).toEqual([1, 2, 4, 6]);
    });

    // Review findings on #35.
    describe('plans against an up-to-date directory and within one run', () => {
        async function addApproved(file, rows) {
            await withDb(file, async (db) => {
                for (const row of rows) {
                    await exec(db, `INSERT INTO shop_submissions (id, kind, target_shop_id, name, address, state, price_level,
                            phone_number, website, description, language_code, status, created_at)
                        VALUES (${row.id}, ${q(row.kind)}, ${q(row.target_shop_id)}, ${q(row.name)}, ${q(row.address)}, ${q(row.state)},
                            ${q(row.price_level)}, ${q(row.phone_number)}, ${q(row.website)}, ${q(row.description)}, 'en', 'pending', ${row.created_at});
                        INSERT INTO submission_reviews (submission_id, old_status, new_status, reviewer, reason, payload_sha256, decided_at)
                        VALUES (${row.id}, 'pending', 'approved', 'owner', 'checked', '${payloadDigest(row)}', 1767225600);
                        UPDATE shop_submissions SET status = 'approved' WHERE id = ${row.id};`);
                }
            });
        }

        it('sees shops added by repository migrations the directory file has not had applied yet', async () => {
            const c = caseDir();
            // A data migration in the repo that the tracked file has not run (as on main today).
            fs.writeFileSync(path.join(c.migrations, '20980101_01_add_late_shop.sql'), `-- migration:up
INSERT INTO coffee_shops (id, name, address, price_level, state, source_file, latitude, longitude)
VALUES (5000, 'Late Added', '50 Late St, Austin, TX 78702, USA', '', 'TX', 'late.mcp', 30.26, -97.71);`);
            await addApproved(c.db, [
                submission(20, 'update', { target_shop_id: 5000, name: 'Late Added Renamed', address: '50 Late St, Austin, Texas 78702', state: 'TX' }),
                submission(21, 'create', { name: 'late added', address: '99 Other St, Austin, Texas 78702', state: 'TX' }),
            ]);
            const out = run(args(c)).json;
            expect(out.publish.map((p) => p.id)).toContain(20);
            expect(out.held.find((h) => h.id === 21).reason).toMatch(/possible duplicate of shop 5000/);
            expect(out.held.find((h) => h.id === 20)).toBeUndefined();
        });

        it('guards a later update with the name its earlier publication gave the shop', async () => {
            const c = caseDir();
            expect(run(args(c, ['--write'])).status).toBe(0); // publishes #6: shop 2 → "New Name Cafe"
            await addApproved(c.db, [
                submission(30, 'update', { target_shop_id: 2, name: 'Newest Name', address: '1 Main St, Austin, Texas 78701', state: 'TX' }),
            ]);
            const res = run(['--db', c.db, '--directory', c.db, '--migrations-dir', c.migrations, '--offline', '--date', '2099-01-02', '--write']);
            expect(res.status).toBe(0);
            expect(res.json.publish.map((p) => p.id)).toEqual([30]);
            const sql = fs.readFileSync(path.join(c.migrations, '20990102_01_publish_community_submissions.sql'), 'utf8');
            expect(sql).toMatch(/WHERE id = 2 AND name = 'New Name Cafe'/);
            expect(sql).not.toMatch(/Old Name Cafe/);
        });

        it('holds a second same-name create in one run unless allowed', async () => {
            const c = caseDir();
            await addApproved(c.db, [
                submission(40, 'create', { name: 'Twin Roasters', address: '40 Twin St, Austin, Texas 78701', state: 'TX' }),
                submission(41, 'create', { name: 'twin roasters', address: '41 Twin St, Austin, Texas 78701', state: 'TX' }),
            ]);
            const out = run(args(c)).json;
            expect(out.publish.map((p) => p.id)).toContain(40);
            expect(out.held.find((h) => h.id === 41).reason).toMatch(/possible duplicate of submission 40 .*--allow-duplicate 41/);
            expect(run(args(c, ['--allow-duplicate', '41'])).json.publish.map((p) => p.id)).toEqual(expect.arrayContaining([40, 41]));
        });

        it('holds a second update to the same shop in one run for the next run', async () => {
            const c = caseDir();
            await addApproved(c.db, [
                submission(50, 'update', { target_shop_id: 1, name: 'Fleet Coffee One', address: '804 Congress Ave, Austin, Texas 78701', state: 'TX' }),
                submission(51, 'update', { target_shop_id: 1, name: 'Fleet Coffee Two', address: '804 Congress Ave, Austin, Texas 78701', state: 'TX' }),
            ]);
            const out = run(args(c)).json;
            expect(out.publish.map((p) => p.id)).toContain(50);
            expect(out.publish.map((p) => p.id)).not.toContain(51);
            expect(out.held.find((h) => h.id === 51).reason).toMatch(/submission 50 already updates shop 1 in this run/);
        });

        // Backend #36 finding 4: a migration's guard can skip a row it was written for.
        // The marker alone must not make that submission count as published.
        it('reports an update whose guard skipped it, and --republish plans it against the shop as it is now', async () => {
            const c = caseDir();
            expect(run(args(c, ['--write'])).status).toBe(0); // #6: shop 2 "Old Name Cafe" → "New Name Cafe"
            // Applies first (sorts earlier): the shop changes before #6's migration, so its guard misses.
            fs.writeFileSync(path.join(c.migrations, '20990100_01_rename_shop_2.sql'), `-- migration:up
UPDATE coffee_shops SET name = 'Renamed First' WHERE id = 2;`);
            const res = run(['--db', c.db, '--directory', c.db, '--migrations-dir', c.migrations, '--offline', '--date', '2099-01-02']);
            expect(res.status).toBe(0);
            expect(res.json.notApplied).toEqual([{ id: 6, kind: 'update', name: 'New Name Cafe',
                reason: expect.stringMatching(/shop 2 is "Renamed First".*guard did not match.*--republish 6$/) }]);
            expect(res.json.skipped.map((s) => s.id)).not.toContain(6);
            expect(res.json.publish).toEqual([]);
            expect(res.stderr).toMatch(/warning: 1 submission\(s\) marked published are not in the directory \(6\)/);

            const again = run(['--db', c.db, '--directory', c.db, '--migrations-dir', c.migrations, '--offline', '--date', '2099-01-02',
                '--republish', '6', '--write']);
            expect(again.status).toBe(0);
            expect(again.json.notApplied).toEqual([]);
            expect(again.json.publish.map((p) => p.id)).toEqual([6]);
            const sql = fs.readFileSync(path.join(c.migrations, '20990102_01_publish_community_submissions.sql'), 'utf8');
            expect(sql).toMatch(/WHERE id = 2 AND name = 'Renamed First'/);

            // Once that applies, #6 counts as published again.
            const after = run(['--db', c.db, '--directory', c.db, '--migrations-dir', c.migrations, '--offline', '--date', '2099-01-03']);
            expect(after.json.notApplied).toEqual([]);
            expect(after.json.skipped).toContainEqual({ id: 6, reason: 'already published by a migration in this repository' });
            expect(after.stderr).toBe('');
        });

        it('reports a new shop whose migration added nothing', async () => {
            const c = caseDir();
            expect(run(args(c, ['--write'])).status).toBe(0); // #1: new shop in ME
            // Applies first: ME has no listings left, so #1's state guard drops the insert.
            fs.writeFileSync(path.join(c.migrations, '20990100_01_remove_maine.sql'), `-- migration:up
DELETE FROM coffee_shops WHERE state = 'ME';`);
            const out = run(['--db', c.db, '--directory', c.db, '--migrations-dir', c.migrations, '--offline', '--date', '2099-01-02']).json;
            expect(out.notApplied).toEqual([{ id: 1, kind: 'create', name: 'Restart Proof Roasters',
                reason: expect.stringMatching(/no such shop: its migration skipped the row.*--republish 1$/) }]);
            expect(out.skipped.filter((s) => /already published/.test(s.reason)).map((s) => s.id)).toEqual([2, 6]);
        });

        it('checks only the latest published update to a shop', async () => {
            const c = caseDir();
            expect(run(args(c, ['--write'])).status).toBe(0); // #6: shop 2 → "New Name Cafe"
            await addApproved(c.db, [
                submission(31, 'update', { target_shop_id: 2, name: 'Newest Name', address: '1 Main St, Austin, Texas 78701', state: 'TX' }),
            ]);
            expect(run(['--db', c.db, '--directory', c.db, '--migrations-dir', c.migrations, '--offline', '--date', '2099-01-02', '--write']).status).toBe(0);
            const out = run(['--db', c.db, '--directory', c.db, '--migrations-dir', c.migrations, '--offline', '--date', '2099-01-03']).json;
            expect(out.notApplied).toEqual([]);
            expect(out.skipped.filter((s) => /already published/.test(s.reason)).map((s) => s.id)).toEqual([1, 2, 6, 31]);
        });

        it('checks the update published last, even when it has the lower id', async () => {
            const c = caseDir();
            expect(run(args(c, ['--write'])).status).toBe(0); // #6: shop 2 → "New Name Cafe"
            await addApproved(c.db, [
                submission(31, 'update', { target_shop_id: 2, name: 'Newest Name', address: '1 Main St, Austin, Texas 78701', state: 'TX' }),
            ]);
            expect(run(['--db', c.db, '--directory', c.db, '--migrations-dir', c.migrations, '--offline', '--date', '2099-01-02', '--write']).status).toBe(0);
            // An older submission, approved after #31 was published, renames the shop again.
            await addApproved(c.db, [
                submission(25, 'update', { target_shop_id: 2, name: 'Later Name', address: '1 Main St, Austin, Texas 78701', state: 'TX' }),
            ]);
            const res = run(['--db', c.db, '--directory', c.db, '--migrations-dir', c.migrations, '--offline', '--date', '2099-01-03', '--write']);
            expect(res.status).toBe(0);
            expect(res.json.publish.map((p) => p.id)).toEqual([25]);
            const out = run(['--db', c.db, '--directory', c.db, '--migrations-dir', c.migrations, '--offline', '--date', '2099-01-04']).json;
            expect(out.notApplied).toEqual([]);
            expect(out.skipped.filter((s) => /already published/.test(s.reason)).map((s) => s.id)).toEqual([1, 2, 6, 25, 31]);
        });

        it('leaves the directory file and its directory untouched (works on a temporary copy)', () => {
            const c = caseDir();
            const dir = path.dirname(c.db);
            const snapshot = () => fs.readdirSync(dir).filter((f) => f !== 'migrations').sort()
                .map((f) => [f, require('crypto').createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex')]);
            const before = snapshot();
            fs.writeFileSync(path.join(c.migrations, '20980101_01_add_late_shop.sql'), "-- migration:up\nSELECT 1;");
            run(args(c));
            expect(snapshot()).toEqual(before);
        });
    });

    it('rejects bad arguments before touching any database', () => {
        const c = caseDir();
        expect(run(['--db', c.db, '--postgres']).status).toBe(2);
        expect(run([...args(c), '--allow-duplicate', 'abc']).status).toBe(2);
        expect(run([...args(c), '--republish', '0']).status).toBe(2);
        expect(run([...args(c).filter((a) => a !== DATE && a !== '--date'), '--date', '12/12/2026']).status).toBe(2);
        const res = run(['--db', c.db, '--directory', c.db, '--migrations-dir', c.migrations, '--offline', '--date', '2026-01-01', '--write']);
        expect(res.status).toBe(1);
        expect(res.stderr).toMatch(/would not sort after existing migration/);
    });

    it('never writes to the directory or queue databases', () => {
        const c = caseDir();
        const hash = (f) => require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex');
        const before = hash(c.db);
        run(args(c, ['--write']));
        expect(hash(c.db)).toBe(before);
    });
});
