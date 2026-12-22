-- Migration: Add independent coffee shops in Los Angeles and Seattle
-- Created: 2026-12-22
--
-- Backend #34: Los Angeles and Seattle are under-covered. This adds 28
-- independent shops the directory was missing: 11 in Los Angeles (central and
-- northeast LA, Hollywood, Leimert Park and Studio City) and 17 in Seattle.
--
-- They came from the augmentedcraft "find_independent_coffee_shops_and_roasters"
-- tool on 2026-12-22: Seattle, WA, and two Los Angeles searches ("Silver Lake,
-- Los Angeles, CA" and "Downtown Los Angeles, CA"; a search for the whole city
-- and one for Santa Monica timed out). Each one was checked by web search on
-- 2026-12-22: a full street address that the US Census geocoder matches, a
-- coffee shop or cafe, and no report of closing. Each was also checked against
-- the directory with every migration applied.
--
-- Names: a shop that has other branches already listed gets its location in
-- the name, as the directory already does ("Uptown Espresso - Belltown").
-- Corrections: the tool gave Alki Coffee Co. without its suite (Ste 100, per
-- its ordering page and UW Alumni listing) and Caffe Fiore as "Fiore Sunset
-- Hill". Harun Coffee closed and reopened in January 2026.
--
-- Three shops the tool returned without a street address were found by web
-- search: Ora at 4331 Degnan Blvd (its Toast ordering page; the tool placed it
-- in Silver Lake, but it is in Leimert Park, formerly Hot and Cool Cafe),
-- Solar de Cahuenga at 1847 N Cahuenga Blvd (Hollywood Partnership, LAist)
-- and Turtle Coffee at 813 5th Ave N (the listing with recent reviews; others
-- give 9000 Holman Rd NW, marked permanently closed, 8102 Greenwood Ave N and
-- 14313 Aurora Ave).
--
-- Not added:
--   already listed: Ondo Coffee (as Ondo Coffee Co.), Lula Coffee (as Lula
--     Coffee Co at 4451 California Ave SW), Herkimer Coffee Phinney Ridge,
--     Lighthouse Roasters;
--   no street address from the tool, and not confirmed by search: Cycleway
--     Coffee (possibly a pick-up counter at 735 S Figueroa St, FIGat7th);
--   status not confirmed: Ten Forward Coffee and Tea Lounge (1635 Vine St is
--     now listed as Float Hollywood), Janta (announced, not confirmed open),
--     E.T.G. Coffee (temporarily closed in 2021, nothing since), Van Gogh
--     Coffeehouse (listings report it closing);
--   bakeries and doughnut shops, which 20261030_02 treats as ambiguous: Top Pot
--     Doughnuts, Grateful Bread Baking Co;
--   chains: The Coffee Bean, Urth Caffe;
--   outside Los Angeles and Seattle (left for a later batch): the Pasadena,
--     South Pasadena and Burbank results.
--
-- Price levels are empty, like most seed data, because none was verified.
-- Coordinates are US Census street matches, like the Juneau and Greater Boston
-- migrations, so shops that share a ZIP code get their own map points.
--
-- Each row is skipped if a listing with the same name (any case) and address
-- already exists. Rows are only added to a database that holds the seeded
-- listings for their state (source_file 'state_ca.json' or 'state_wa.json'),
-- so fresh and test databases built from the schema stay empty. New rows are
-- added to coffee_shops_fts so search finds them, unless an insert trigger
-- already keeps the index in sync (as in the test schema); the IF NOT EXISTS
-- only matters on a database built from the base schema, which has no index
-- yet.
--
-- Forward-only, like the 20261030 and 20261118 migrations: no down section.

-- migration:up

INSERT INTO coffee_shops (name, address, price_level, language_code, source_file, created_at, state, latitude, longitude)
SELECT v.column1, v.column2, '', 'en', 'la_seattle_independents_2026-12.mcp', '2026-12-22 00:00:00', 'CA', v.column3, v.column4
FROM (VALUES
    ('Marie''s Coffee & Deli', '731 W 7th St, Los Angeles, CA 90017, USA', 34.04826, -118.25799),
    ('Cafe de Leche', '5000 York Blvd, Los Angeles, CA 90042, USA', 34.12141, -118.20683),
    ('Unincorporated Coffee Roasters (Eagle Rock)', '2160 Colorado Blvd, Los Angeles, CA 90041, USA', 34.13899, -118.2135),
    ('Cafe Los Feliz', '2118 Hillhurst Ave, Los Angeles, CA 90027, USA', 34.11051, -118.28736),
    ('Coffee Memes', '1523 Griffith Park Blvd, Los Angeles, CA 90026, USA', 34.09052, -118.27723),
    ('Harun Coffee', '4336 Degnan Blvd, Los Angeles, CA 90008, USA', 34.00532, -118.33139),
    ('Handles Coffee', '4459 W Sunset Blvd, Los Angeles, CA 90027, USA', 34.09782, -118.28646),
    ('Bru Coffeebar', '1866 N Vermont Ave, Los Angeles, CA 90027, USA', 34.10482, -118.29171),
    ('Aroma Coffee & Tea', '4360 Tujunga Ave, Studio City, CA 91604, USA', 34.14936, -118.37891),
    ('Ora', '4331 Degnan Blvd, Los Angeles, CA 90008, USA', 34.00542, -118.33152),
    ('Solar de Cahuenga', '1847 N Cahuenga Blvd, Los Angeles, CA 90028, USA', 34.10478, -118.3302)
) AS v
WHERE NOT EXISTS (
    SELECT 1 FROM coffee_shops c WHERE lower(c.name) = lower(v.column1) AND c.address = v.column2
)
AND EXISTS (SELECT 1 FROM coffee_shops WHERE source_file = 'state_ca.json');

INSERT INTO coffee_shops (name, address, price_level, language_code, source_file, created_at, state, latitude, longitude)
SELECT v.column1, v.column2, '', 'en', 'la_seattle_independents_2026-12.mcp', '2026-12-22 00:00:00', 'WA', v.column3, v.column4
FROM (VALUES
    ('Alki Coffee Co.', '2742 Alki Ave SW Ste 100, Seattle, WA 98116, USA', 47.57898, -122.41086),
    ('Zeitgeist Coffee', '171 S Jackson St, Seattle, WA 98104, USA', 47.59914, -122.33242),
    ('Valentina''s Café', '5405 Leary Ave NW, Seattle, WA 98107, USA', 47.66694, -122.38256),
    ('Caffe Vita (Fremont)', '4301 Fremont Ave N, Seattle, WA 98103, USA', 47.65901, -122.3501),
    ('Mas Café', '1906 N 34th St, Seattle, WA 98103, USA', 47.64809, -122.33504),
    ('Cafe Solstice', '4116 University Way NE, Seattle, WA 98105, USA', 47.65711, -122.31316),
    ('Cafe Javasti', '8617 35th Ave NE, Seattle, WA 98115, USA', 47.69108, -122.29078),
    ('QED Coffee', '1418 31st Ave S, Seattle, WA 98144, USA', 47.58987, -122.29233),
    ('Eastlake Coffee & Cafe', '2245 Eastlake Ave E, Seattle, WA 98102, USA', 47.63892, -122.32598),
    ('The Birdhouse', '3507 SW Henderson St, Seattle, WA 98126, USA', 47.5228, -122.37686),
    ('Caffe Fiore Sunset Hill', '3125 NW 85th St, Seattle, WA 98117, USA', 47.69051, -122.39735),
    ('Uptown Espresso - Junction', '4301 SW Edmunds St, Seattle, WA 98116, USA', 47.55927, -122.38692),
    ('Herkimer Coffee - Ravenna', '5611 University Way NE, Seattle, WA 98105, USA', 47.66964, -122.31311),
    ('Bulldog News & Cafe', '4208 University Way NE, Seattle, WA 98105, USA', 47.65848, -122.31312),
    ('Victrola Coffee Roasters - 15th Ave', '411 15th Ave E, Seattle, WA 98112, USA', 47.62222, -122.31273),
    ('Diva Espresso - Broadview', '10555 Greenwood Ave N, Seattle, WA 98133, USA', 47.7056, -122.35554),
    ('Turtle Coffee', '813 5th Ave N, Seattle, WA 98109, USA', 47.62643, -122.34764)
) AS v
WHERE NOT EXISTS (
    SELECT 1 FROM coffee_shops c WHERE lower(c.name) = lower(v.column1) AND c.address = v.column2
)
AND EXISTS (SELECT 1 FROM coffee_shops WHERE source_file = 'state_wa.json');

CREATE VIRTUAL TABLE IF NOT EXISTS coffee_shops_fts USING fts5(name, address, content='coffee_shops', content_rowid='id');

INSERT INTO coffee_shops_fts (rowid, name, address)
SELECT id, name, address FROM coffee_shops WHERE source_file = 'la_seattle_independents_2026-12.mcp'
AND NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'coffee_shops_ai');
