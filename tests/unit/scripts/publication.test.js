/**
 * Unit Tests — scripts/lib/publication.js (pure parts)
 *
 * The end-to-end behaviour (plan → migration → applied to a real SQLite
 * directory) is in tests/integration/publish-approved.test.js.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const enums = require('../../../src/enums');
const {
    sqlString, isSafeText, normalizeAddress, migrationFileName, findPublishedIds, renderMigration, UnsafeValueError,
} = require('../../../scripts/lib/publication');

describe('sqlString', () => {
    it('quotes and doubles single quotes', () => {
        expect(sqlString("O'Brien's")).toBe("'O''Brien''s'");
        expect(sqlString("x'); DROP TABLE coffee_shops; --")).toBe("'x''); DROP TABLE coffee_shops; --'");
        expect(sqlString(null)).toBe('NULL');
    });

    it.each([
        ['a migration marker (splits the file in scripts/migrate.js)', 'Cafe -- migration:down'],
        ['a marker without the space', 'Cafe --migration:up'],
        ['a newline', 'Line\nbreak'],
        ['a C1 control', 'Cafe\u009b31m'],
        ['a line separator', 'Cafe x'],
    ])('refuses %s', (_label, value) => {
        expect(isSafeText(value)).toBe(false);
        expect(() => sqlString(value)).toThrow(UnsafeValueError);
    });
});

describe('normalizeAddress', () => {
    it.each([
        ['9 Elm St, Portland, Maine 04101', 'ME', '9 Elm St, Portland, ME 04101, USA'],
        ['5 Congress Ave, Austin, texas 78701', 'TX', '5 Congress Ave, Austin, TX 78701, USA'],
        ['804 Congress Ave, Austin, TX 78701, USA', 'TX', '804 Congress Ave, Austin, TX 78701, USA'],
        ['804 Congress Ave, Austin, TX 78701-1234', 'TX', '804 Congress Ave, Austin, TX 78701-1234, USA'],
        ['1 Main St, Washington, Washington D.C. 20001', 'DC', '1 Main St, Washington, DC 20001, USA'],
    ])('%s (%s) → %s', (input, state, expected) => {
        expect(normalizeAddress(input, state, enums)).toBe(expected);
    });

    it.each([
        ['no ZIP', '9 Elm St, Portland, Maine', 'ME'],
        ['another state', '9 Elm St, Portland, OR 97201', 'ME'],
        ['no comma before the state', '9 Elm St Portland ME 04101', 'ME'],
    ])('returns null for %s', (_label, input, state) => {
        expect(normalizeAddress(input, state, enums)).toBeNull();
    });
});

describe('migrationFileName', () => {
    const existing = ['20261128_01_add_austin_independent_shops.sql', '20261204_01_add_greater_boston_roasters.sql', 'README.md', 'postgres'];

    it('uses the date and the next sequence number for that day', () => {
        expect(migrationFileName(existing, '2026-12-12')).toBe('20261212_01_publish_community_submissions.sql');
        expect(migrationFileName([...existing, '20261212_01_publish_community_submissions.sql'], '2026-12-12'))
            .toBe('20261212_02_publish_community_submissions.sql');
    });

    it('refuses a name that would not sort last (migrate.js treats the last name as latest)', () => {
        expect(() => migrationFileName(existing, '2026-12-01')).toThrow(/would not sort after existing migration/);
    });
});

describe('findPublishedIds', () => {
    it('collects ids from published-submission header lines only', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pub-ids-'));
        try {
            fs.writeFileSync(path.join(dir, 'a.sql'), [
                '-- published-submission: 12 create, approved 2026-12-01 by owner',
                '-- published-submission: 15 update of shop 3, approved 2026-12-01 by owner',
                "SELECT '-- published-submission: 99';",
            ].join('\n'));
            fs.writeFileSync(path.join(dir, 'notes.txt'), '-- published-submission: 7');
            expect([...findPublishedIds(dir)].sort((a, b) => a - b)).toEqual([12, 15]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('lists ids in migration order, a republished id at its latest place', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pub-ids-'));
        try {
            fs.writeFileSync(path.join(dir, '20990102_01_b.sql'), '-- published-submission: 10 update of shop 2\n-- published-submission: 20 create');
            fs.writeFileSync(path.join(dir, '20990101_01_a.sql'), '-- published-submission: 30 update of shop 2');
            fs.writeFileSync(path.join(dir, '20990103_01_c.sql'), '-- published-submission: 10 update of shop 2');
            expect([...findPublishedIds(dir)]).toEqual([30, 20, 10]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('renderMigration', () => {
    it('refuses to render an empty migration', () => {
        expect(() => renderMigration([], '2026-12-12')).toThrow(/nothing to publish/);
    });

    it('keeps submitted text out of comments and the up/down split', () => {
        const sql = renderMigration([{
            id: 3, kind: 'create', reviewer: 'owner', approvedOn: '2026-12-01', name: "Joe's", address: '1 A St, Austin, TX 78701, USA',
            state: 'TX', languageCode: 'en', priceLevel: '', point: { latitude: 30.1, longitude: -97.7, source: 'zip' },
        }], '2026-12-12');
        expect(sql.split(/-- migration:(up|down)/i)).toHaveLength(3);
        const comments = sql.split('\n').filter((l) => l.startsWith('--')).join('\n');
        expect(comments).not.toMatch(/Joe/);
        expect(sql).toMatch(/^-- published-submission: 3 create, approved 2026-12-01 by owner$/m);
        expect(sql).toMatch(/'Joe''s'/);
    });
});
