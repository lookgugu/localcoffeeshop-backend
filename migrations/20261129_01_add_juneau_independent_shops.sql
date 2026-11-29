-- Migration: Add five independent Juneau coffee shops
-- Created: 2026-11-29
--
-- Adds five independent Juneau, Alaska coffee shops that the directory was
-- missing. The augmentedcraft "find_independent_coffee_shops_and_roasters"
-- tool returned nothing for Juneau, so these came from web research on
-- 2026-11-29 (the My Coffee Explorer Juneau guide, updated 2026-11-07), and
-- each address was confirmed by at least one other listing (Travel Juneau,
-- Toast, MapQuest, City and Borough of Juneau business records, or local
-- press): a full street address with ZIP, a coffee shop or cafe, and no report
-- of closing.
--
-- Heritage Coffee Roasting Co. is a locally owned Juneau roaster (since 1974);
-- its two sit-down cafes are added, each named by its street like other
-- multi-location independents. Its drive-thrus, its IGA counter and its Marine
-- View cafe (230 S Franklin St, one source only) are not.
--
-- Not added: Hot Shot Coffee Co. (5234 Glacier Hwy), because one listing now
-- names a different stand at that address; Grumpy's Deli & My Wife's Juice
-- Bar, a deli rather than a coffee shop.
--
-- Price levels are empty, like most seed data, because none was verified.
-- Coordinates are US Census street matches from src/lib/geocoder.js, not ZIP
-- centroids: the 99801 centroid is about 14 km east of downtown Juneau, on the
-- icefield.
--
-- Each row is skipped if a listing with the same name (any case) and address
-- already exists. Rows are only added to a database that holds the seeded
-- Alaska listings (source_file 'state_ak.json'), so fresh and test databases
-- built from the schema stay empty. New rows are added to coffee_shops_fts so
-- search finds them, unless an insert trigger already keeps the index in sync
-- (as in the test schema); the IF NOT EXISTS only matters on a database built
-- from the base schema, which has no index yet.
--
-- Forward-only, like the 20261030 and 20261118 migrations: no down section.

-- migration:up

INSERT INTO coffee_shops (name, address, price_level, language_code, source_file, created_at, state, latitude, longitude)
SELECT v.column1, v.column2, '', 'en', 'juneau_independents_2026-11.web', '2026-11-29 00:00:00', 'AK', v.column3, v.column4
FROM (VALUES
    ('Coppa', '917 Glacier Ave Ste 102, Juneau, AK 99801, USA', 58.30154, -134.42136),
    ('Heritage Coffee Roasting Co. (Front St)', '130 Front St, Juneau, AK 99801, USA', 58.30051, -134.40796),
    ('Heritage Coffee Roasting Co. (Mendenhall Mall Rd)', '9112 Mendenhall Mall Rd, Juneau, AK 99801, USA', 58.37220, -134.58600),
    ('Flying Squirrel Espresso', '8745 Glacier Hwy, Juneau, AK 99801, USA', 58.36342, -134.57788),
    ('The Grind Coffee Co.', '489 S Franklin St, Juneau, AK 99801, USA', 58.29678, -134.40048)
) AS v
WHERE NOT EXISTS (
    SELECT 1 FROM coffee_shops c WHERE lower(c.name) = lower(v.column1) AND c.address = v.column2
)
AND EXISTS (SELECT 1 FROM coffee_shops WHERE source_file = 'state_ak.json');

CREATE VIRTUAL TABLE IF NOT EXISTS coffee_shops_fts USING fts5(name, address, content='coffee_shops', content_rowid='id');

INSERT INTO coffee_shops_fts (rowid, name, address)
SELECT id, name, address FROM coffee_shops WHERE source_file = 'juneau_independents_2026-11.web'
AND NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'coffee_shops_ai');
