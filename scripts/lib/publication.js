/**
 * Publication of approved community submissions (backend #24).
 *
 * Pure planning and rendering, used by scripts/publish-approved.js. Nothing
 * here does I/O except findPublishedIds (reads migrations/). The output is a
 * forward-only SQLite migration in the same shape as the hand-written data
 * migrations (20261128_01, 20261204_01): a human opens it as a data PR, so CI
 * and review still gate what reaches the live directory.
 *
 * The repository is the record of what was published: every published
 * submission gets a `-- published-submission: <id>` line in its migration's
 * header, and every new shop row gets source_file 'community_submission:<id>'.
 * A later run skips those ids, and closing an unmerged PR un-publishes.
 * A marker only says a migration was written: a later run checks that the
 * migration really took effect (its guards can skip a row) and reports any
 * that didn't as `notApplied`, to be published again with --republish.
 *
 * Submitted text reaches SQL only as single-quoted literals. Text that would
 * break the migration runner (it splits whole files on "-- migration:up|down")
 * or that holds control characters is held for manual handling, never
 * emitted.
 */

const fs = require('fs');
const path = require('path');
const { payloadDigest } = require('./submission-digest');
const { zipState } = require('../../src/lib/zip-states');

const MARKER_PATTERN = /^-- published-submission: ([1-9][0-9]{0,9})\b/gm;
const SOURCE_PREFIX = 'community_submission:';
// scripts/migrate.js splits the whole file on this, string literals included.
const MIGRATION_MARKER = /--\s*migration:/i;
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;
const REVIEWER_SAFE = /[^A-Za-z0-9._@-]/g;
const FILE_SUFFIX = 'publish_community_submissions.sql';

class UnsafeValueError extends Error {}

/**
 * Submission ids already published by a migration in `dir`, in the order the
 * migrations apply (file name order, as scripts/migrate.js runs them). An id
 * published again (--republish) moves to its latest place.
 */
function findPublishedIds(dir) {
    const ids = new Set();
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
        const text = fs.readFileSync(path.join(dir, file), 'utf8');
        for (const m of text.matchAll(MARKER_PATTERN)) {
            const id = Number(m[1]);
            ids.delete(id);
            ids.add(id);
        }
    }
    return ids;
}

/** Whether text can be emitted as a SQL literal in a migration. */
function isSafeText(value) {
    return typeof value === 'string' && !CONTROL_CHARS.test(value) && !MIGRATION_MARKER.test(value);
}

/** A single-quoted SQLite literal, or NULL. Throws on text that isSafeText refuses. */
function sqlString(value) {
    if (value === null || value === undefined) return 'NULL';
    if (!isSafeText(value)) throw new UnsafeValueError('value cannot be emitted safely');
    return `'${value.replace(/'/g, "''")}'`;
}

function sqlNumber(value) {
    if (!Number.isFinite(value)) throw new UnsafeValueError('not a finite number');
    return String(Number(value.toFixed(6)));
}

/**
 * Bring a submitted address into the directory's form, "street, City, ST
 * 12345, USA". The submit page sends "street, City, Texas 78701". Returns
 * null when the address doesn't end in this state's name or code and a ZIP.
 */
function normalizeAddress(address, state, enums) {
    const text = String(address || '').trim().replace(/,\s*(USA|United States)$/i, '');
    const name = enums.stateName(state);
    const zip = '(\\d{5}(?:-\\d{4})?)';
    const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const label of [state, name].filter(Boolean)) {
        const m = new RegExp(`^(.+),\\s*${escapeRe(label)}\\s+${zip}$`, 'i').exec(text);
        if (m) return `${m[1].trim()}, ${state} ${m[2]}, USA`;
    }
    return null;
}

/**
 * Why a submission marked published is not in the directory as published, or
 * null if it is. A create is in if its row (or a same-name, same-address shop,
 * which its guard defers to) exists; an update is in if the shop has its name
 * and address. Only the latest published update to a shop is checked: a later
 * one replaces what the earlier one set.
 */
async function unappliedReason(row, directory, enums, latestUpdate) {
    const address = normalizeAddress(row.address, row.state, enums);
    if (!address) return null; // never publishable, so never written
    if (row.kind === 'create') {
        if (await directory.findBySource(`${SOURCE_PREFIX}${row.id}`)) return null;
        if (await directory.findExact(row.name, address)) return null;
        return 'marked published, but the directory has no such shop: its migration skipped the row '
            + '(a guard did not match) or a later migration removed it';
    }
    if (latestUpdate.get(row.target_shop_id) !== row.id) return null;
    const target = await directory.getById(row.target_shop_id);
    if (!target) return `marked published, but shop ${row.target_shop_id} is no longer in the directory`;
    if (target.name === row.name && target.address === address) return null;
    return `marked published, but shop ${target.id} is ${JSON.stringify(target.name)} at ${JSON.stringify(target.address)}: `
        + 'its migration\'s guard did not match (the shop changed first), or a later change replaced it';
}

const isoDate = (epochSeconds) => new Date(Number(epochSeconds) * 1000).toISOString().slice(0, 10);

/**
 * Decide what to publish.
 *
 * @param {Object} input
 * @param {Object[]} input.rows Approved submissions, each with `review`
 *   ({ new_status, reviewer, payload_sha256, decided_at } or null)
 * @param {Set<number>} input.published Ids already published, in migration order (findPublishedIds)
 * @param {Object} input.directory { getById, findExact, findBySource, findByNameInState, hasListingsInState } over coffee_shops
 * @param {(address: string) => Promise<{latitude, longitude, source}|null>} input.geocode
 * @param {Object} input.enums src/enums.js
 * @param {Set<number>} [input.allowDuplicates] Ids to publish despite a same-name shop in the state
 * @param {Set<number>} [input.republish] Ids marked published but not applied, to plan again
 * @returns {Promise<{ publish: Object[], held: Object[], skipped: Object[], notApplied: Object[] }>}
 */
async function planPublication({
    rows, published, directory, geocode, enums, allowDuplicates = new Set(), republish = new Set(),
}) {
    const publish = [];
    const held = [];
    const skipped = [];
    const notApplied = [];
    // shop id -> the update submission whose migration applies last. That is
    // migration order, not id order: an older submission can be approved later.
    const latestUpdate = new Map();
    const rowsById = new Map(rows.map((row) => [row.id, row]));
    for (const id of published) {
        const row = rowsById.get(id);
        if (row && row.kind === 'update') latestUpdate.set(row.target_shop_id, row.id);
    }
    const hold = (row, reason) => held.push({ id: row.id, kind: row.kind, name: row.name, reason });
    // Within one run the directory doesn't show what this run will add or
    // change, so track it: same-name creates per state, updates per shop.
    const plannedNames = new Map(); // "ST|lower name" -> submission id
    const plannedTargets = new Map(); // shop id -> submission id

    for (const row of rows) {
        if (published.has(row.id)) {
            // A marker alone isn't proof: a migration's guard can skip the row (backend #36).
            const reason = await unappliedReason(row, directory, enums, latestUpdate);
            if (!reason) {
                skipped.push({ id: row.id, reason: 'already published by a migration in this repository' });
                continue;
            }
            if (!republish.has(row.id)) {
                notApplied.push({ id: row.id, kind: row.kind, name: row.name,
                    reason: `${reason}; check it, then publish it again with --republish ${row.id}` });
                continue;
            }
            // --republish: plan it again like a new approval, against the directory as it is now.
        }
        const review = row.review;
        if (!review || review.new_status !== 'approved') {
            hold(row, 'no approval record in submission_reviews');
            continue;
        }
        if (payloadDigest(row) !== review.payload_sha256) {
            hold(row, 'content differs from what the reviewer approved (payload digest mismatch)');
            continue;
        }
        if (!enums.isStateCode(row.state)) {
            hold(row, `unknown state ${JSON.stringify(row.state)}`);
            continue;
        }
        if (!isSafeText(row.name) || !isSafeText(row.address)) {
            hold(row, 'name or address contains text that cannot go into a migration; publish it by hand');
            continue;
        }
        const address = normalizeAddress(row.address, row.state, enums);
        if (!address) {
            hold(row, `address does not end in "${row.state} <ZIP>" or the state's name and a ZIP; fix it by hand`);
            continue;
        }
        // A ZIP from another state would put the shop at that state's ZIP
        // centroid whenever there is no street match (backend #36).
        const zip = /(\d{5})(?:-\d{4})?, USA$/.exec(address)[1];
        const zipIn = zipState(zip);
        if (zipIn !== row.state) {
            hold(row, zipIn
                ? `ZIP ${zip} is in ${zipIn}, not ${row.state}; check the address and fix it by hand`
                : `ZIP ${zip} is not a ${row.state} ZIP; check the address and fix it by hand`);
            continue;
        }

        const base = {
            id: row.id,
            kind: row.kind,
            reviewer: String(review.reviewer || '').replace(REVIEWER_SAFE, '?') || '?',
            approvedOn: isoDate(review.decided_at),
            name: row.name,
            address,
            state: row.state,
            languageCode: row.language_code || 'en',
        };

        if (row.kind === 'create') {
            const exact = await directory.findExact(row.name, address);
            if (exact) {
                skipped.push({ id: row.id, reason: `already listed as shop ${exact.id}` });
                continue;
            }
            const nameKey = `${row.state}|${row.name.toLowerCase()}`;
            if (!allowDuplicates.has(row.id)) {
                const similar = await directory.findByNameInState(row.name, row.state);
                if (similar) {
                    hold(row, `possible duplicate of shop ${similar.id} (${similar.address}); `
                        + `publish anyway with --allow-duplicate ${row.id}`);
                    continue;
                }
                if (plannedNames.has(nameKey)) {
                    hold(row, `possible duplicate of submission ${plannedNames.get(nameKey)} in this run; `
                        + `publish anyway with --allow-duplicate ${row.id}`);
                    continue;
                }
            }
            // The migration only inserts into a state the directory already
            // lists; hold here rather than report a create it would drop.
            if (!(await directory.hasListingsInState(row.state))) {
                hold(row, `the directory lists no shops in ${row.state} yet, so the migration would not add it; publish it by hand`);
                continue;
            }
            const point = await geocode(address);
            if (!point) {
                hold(row, 'could not geocode the address (no street match and no known ZIP)');
                continue;
            }
            plannedNames.set(nameKey, row.id);
            publish.push({ ...base, priceLevel: row.price_level || '', point });
            continue;
        }

        // kind === 'update'
        if (plannedTargets.has(row.target_shop_id)) {
            // Its guard would be written against the shop as it is now, and
            // fail after the earlier update applies. Leave it for the next run.
            hold(row, `submission ${plannedTargets.get(row.target_shop_id)} already updates shop ${row.target_shop_id} `
                + 'in this run; re-run after that migration merges');
            continue;
        }
        const target = await directory.getById(row.target_shop_id);
        if (!target) {
            hold(row, `target shop ${row.target_shop_id} is not in the directory`);
            continue;
        }
        if (!isSafeText(target.name) || !isSafeText(target.address)) {
            hold(row, `target shop ${target.id}'s current text cannot be used in a guard; update it by hand`);
            continue;
        }
        const priceLevel = row.price_level || target.price_level || '';
        if (target.name === row.name && target.address === address && target.state === row.state
            && (target.price_level || '') === priceLevel) {
            skipped.push({ id: row.id, reason: `shop ${target.id} already matches the proposal` });
            continue;
        }
        let point = null;
        if (target.address !== address || target.latitude === null || target.longitude === null) {
            point = await geocode(address);
            if (!point) {
                hold(row, 'could not geocode the new address (no street match and no known ZIP)');
                continue;
            }
        } else {
            point = { latitude: target.latitude, longitude: target.longitude, source: 'unchanged' };
        }
        plannedTargets.set(row.target_shop_id, row.id);
        publish.push({ ...base, priceLevel, point, target });
    }
    return { publish, held, skipped, notApplied };
}

/**
 * The next migration file name for `date` (YYYY-MM-DD). It must sort after
 * every existing migration, because scripts/migrate.js treats the name-sorted
 * last file as the latest.
 */
function migrationFileName(existingNames, date) {
    const day = date.replace(/-/g, '');
    const sameDay = existingNames
        .map((n) => new RegExp(`^${day}_(\\d{2})_`).exec(n))
        .filter(Boolean)
        .map((m) => Number(m[1]));
    const seq = String((sameDay.length ? Math.max(...sameDay) : 0) + 1).padStart(2, '0');
    const name = `${day}_${seq}_${FILE_SUFFIX}`;
    const later = existingNames.filter((n) => n.endsWith('.sql') && n >= name);
    if (later.length) {
        throw new Error(`${name} would not sort after existing migration(s) ${later.join(', ')}; pass a later --date`);
    }
    return name;
}

const NO_TRIGGER = (name) => `NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = '${name}')`;
const FTS_TABLE = "CREATE VIRTUAL TABLE IF NOT EXISTS coffee_shops_fts USING fts5(name, address, content='coffee_shops', content_rowid='id');";

function renderCreate(e, createdAt) {
    const name = sqlString(e.name);
    const address = sqlString(e.address);
    const source = sqlString(`${SOURCE_PREFIX}${e.id}`);
    const state = sqlString(e.state);
    return [
        `-- Submission ${e.id}: new shop (${e.point.source} coordinates)`,
        'INSERT INTO coffee_shops (name, address, price_level, language_code, source_file, created_at, state, latitude, longitude)',
        `SELECT ${name}, ${address}, ${sqlString(e.priceLevel)}, ${sqlString(e.languageCode)}, ${source}, `
            + `${sqlString(createdAt)}, ${sqlString(e.state)}, ${sqlNumber(e.point.latitude)}, ${sqlNumber(e.point.longitude)}`,
        `WHERE NOT EXISTS (SELECT 1 FROM coffee_shops WHERE source_file = ${source})`,
        `AND NOT EXISTS (SELECT 1 FROM coffee_shops WHERE lower(name) = lower(${name}) AND address = ${address})`,
        // Any listing in the state that isn't itself a community submission. Not
        // the seed file name: DC and PR were seeded from FIPS-numbered and city
        // files, so a 'state_dc.json' check dropped every new shop there.
        `AND EXISTS (SELECT 1 FROM coffee_shops WHERE state = ${state} AND (source_file IS NULL OR source_file NOT LIKE '${SOURCE_PREFIX}%'));`,
    ].join('\n');
}

function renderUpdate(e) {
    const guard = `id = ${Number(e.target.id)} AND name = ${sqlString(e.target.name)} AND address = ${sqlString(e.target.address)}`;
    return [
        `-- Submission ${e.id}: update shop ${Number(e.target.id)} (${e.point.source} coordinates).`,
        '-- Applies only if the shop still has the name and address it had when this file was generated.',
        'INSERT INTO coffee_shops_fts (coffee_shops_fts, rowid, name, address)',
        `SELECT 'delete', id, name, address FROM coffee_shops WHERE ${guard}`,
        `AND ${NO_TRIGGER('coffee_shops_au')};`,
        `UPDATE coffee_shops SET name = ${sqlString(e.name)}, address = ${sqlString(e.address)}, `
            + `state = ${sqlString(e.state)}, price_level = ${sqlString(e.priceLevel)}, `
            + `latitude = ${sqlNumber(e.point.latitude)}, longitude = ${sqlNumber(e.point.longitude)}`,
        `WHERE ${guard};`,
        // changes() is the row count of the UPDATE just above: re-index only if it applied.
        'INSERT INTO coffee_shops_fts (rowid, name, address)',
        `SELECT id, name, address FROM coffee_shops WHERE id = ${Number(e.target.id)} AND changes() = 1`,
        `AND ${NO_TRIGGER('coffee_shops_au')};`,
    ].join('\n');
}

/**
 * Render the migration file.
 *
 * @param {Object[]} entries planPublication().publish
 * @param {string} date YYYY-MM-DD
 * @returns {string}
 */
function renderMigration(entries, date) {
    if (!entries.length) throw new Error('nothing to publish');
    const createdAt = `${date} 00:00:00`;
    const creates = entries.filter((e) => e.kind === 'create');
    const updates = entries.filter((e) => e.kind === 'update');
    const markers = entries.map((e) => (e.kind === 'create'
        ? `-- published-submission: ${e.id} create, approved ${e.approvedOn} by ${e.reviewer}`
        : `-- published-submission: ${e.id} update of shop ${Number(e.target.id)}, approved ${e.approvedOn} by ${e.reviewer}`));

    const body = [];
    if (creates.length) {
        body.push(...creates.map((e) => renderCreate(e, createdAt)));
        const sources = creates.map((e) => sqlString(`${SOURCE_PREFIX}${e.id}`)).join(', ');
        body.push([
            '-- Index the new shops for search, unless an insert trigger already does (as in the test schema).',
            FTS_TABLE,
            'INSERT INTO coffee_shops_fts (rowid, name, address)',
            `SELECT id, name, address FROM coffee_shops WHERE source_file IN (${sources})`,
            `AND ${NO_TRIGGER('coffee_shops_ai')};`,
        ].join('\n'));
    }
    if (updates.length) {
        if (!creates.length) body.push(FTS_TABLE);
        body.push(...updates.map(renderUpdate));
    }

    return `${[
        `-- Migration: Publish ${entries.length} approved community submission${entries.length === 1 ? '' : 's'}`,
        `-- Created: ${date}`,
        '--',
        '-- Generated by `npm run publish:approved` from submissions a reviewer approved',
        '-- with the review CLI (docs/security/community-submissions.md, "Publication").',
        '-- Check each row against the reviewer email or `npm run review -- show <id>`',
        '-- before merging: the text is the submitter\'s.',
        '--',
        '-- Only the directory\'s own columns are published (name, address, state, price',
        '-- level, coordinates). A submission\'s phone number, website and description',
        '-- have no column in coffee_shops and are not published.',
        '--',
        '-- New shops are skipped if a listing with the same name (any case) and address',
        '-- already exists, and are only added to a database that already lists shops',
        '-- in their state (other than community submissions), so fresh and test',
        `-- databases stay empty. Their source_file is '${SOURCE_PREFIX}<id>'.`,
        '-- Coordinates are a US Census street match where one exists, otherwise the',
        '-- ZIP centroid from data/zip-centroids.csv (src/lib/geocoder.js).',
        '--',
        '-- Forward-only, like the other data migrations: no down section.',
        '--',
        ...markers,
        '',
        '-- migration:up',
        '',
        body.join('\n\n'),
    ].join('\n')}\n`;
}

module.exports = {
    SOURCE_PREFIX,
    UnsafeValueError,
    findPublishedIds,
    isSafeText,
    sqlString,
    normalizeAddress,
    planPublication,
    migrationFileName,
    renderMigration,
};
