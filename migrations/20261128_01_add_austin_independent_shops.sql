-- Migration: Add six independent Austin coffee shops
-- Created: 2026-11-28
--
-- Adds six independent Austin coffee shops that the directory was missing.
-- They came from the augmentedcraft "find_independent_coffee_shops_and_roasters"
-- tool (Austin, TX, 2026-11-28), and each one was checked by web search on
-- 2026-11-28: a full street address with ZIP, a coffee shop or cafe, and no
-- report of closing.
--
-- Corrections: the tool gave Fleet Coffee's Congress Avenue shop as 802; every
-- listing (Toast, MapQuest) puts it at 804. Wright Bros. Brew & Brew is at
-- Suite 105. Double Trouble is Barrett's Coffee's own second cafe.
--
-- Not added: Revival Coffee (1405 E 7th St) closed in late 2024; Cenote now
-- operates there.
--
-- Price levels are empty, like most seed data, because none was verified.
-- Coordinates are the centroid of each address's ZIP code from
-- data/zip-centroids.csv, the same fallback src/lib/geocoder.js uses, so each
-- shop appears in Find Near Me.
--
-- Each row is skipped if a listing with the same name (any case) and address
-- already exists. Rows are only added to a database that holds the seeded
-- Texas listings (source_file 'state_tx.json'), so fresh and test databases
-- built from the schema stay empty. New rows are added to coffee_shops_fts so
-- search finds them, unless an insert trigger already keeps the index in sync
-- (as in the test schema); the IF NOT EXISTS only matters on a database built
-- from the base schema, which has no index yet.
--
-- Forward-only, like the 20261030 and 20261118 migrations: no down section.

-- migration:up

INSERT INTO coffee_shops (name, address, price_level, language_code, source_file, created_at, state, latitude, longitude)
SELECT v.column1, v.column2, '', 'en', 'austin_independents_2026-11.mcp', '2026-11-28 00:00:00', 'TX', v.column3, v.column4
FROM (VALUES
    ('Flightpath Coffeehouse', '5011 Duval St, Austin, TX 78751, USA', 30.31076, -97.72277),
    ('Fleet Coffee (Congress Ave)', '804 Congress Ave, Austin, TX 78701, USA', 30.27057, -97.74259),
    ('Barrett''s Coffee', '713 W St Johns Ave, Austin, TX 78752, USA', 30.33143, -97.70364),
    ('Gati', '1512 Holly St, Austin, TX 78702, USA', 30.26338, -97.71448),
    ('Wright Bros. Brew & Brew', '500 San Marcos St Ste 105, Austin, TX 78702, USA', 30.26338, -97.71448),
    ('Double Trouble', '103 E North Loop Blvd, Austin, TX 78751, USA', 30.31076, -97.72277)
) AS v
WHERE NOT EXISTS (
    SELECT 1 FROM coffee_shops c WHERE lower(c.name) = lower(v.column1) AND c.address = v.column2
)
AND EXISTS (SELECT 1 FROM coffee_shops WHERE source_file = 'state_tx.json');

CREATE VIRTUAL TABLE IF NOT EXISTS coffee_shops_fts USING fts5(name, address, content='coffee_shops', content_rowid='id');

INSERT INTO coffee_shops_fts (rowid, name, address)
SELECT id, name, address FROM coffee_shops WHERE source_file = 'austin_independents_2026-11.mcp'
AND NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'coffee_shops_ai');
