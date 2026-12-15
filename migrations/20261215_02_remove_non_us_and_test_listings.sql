-- Migration: Remove Quebec listings and a test listing
-- Created: 2026-12-15
--
-- The directory lists US shops only, but the seed data held two shops in
-- Quebec, which the import filed under Louisiana because their towns start
-- with "La". It also held "Test Coffee Shop" at a made-up San Francisco
-- address, which showed in live search. This removes all three, each matched
-- on id AND name AND address so it can never remove a different shop. Runs
-- after 20261030_01, so each id is the copy it kept. See issue #40.
--
-- coffee_shops_fts is not touched: see 20261030_01.
--
-- Forward-only, like the 20261030 and 20261118 migrations: no down section.

-- migration:up

DELETE FROM coffee_shops
WHERE (id, name, address) IN (VALUES
    (4767, 'Brûlerie Charlevoix Microtorréfacteur', '1112 Chem. du Golf, La Malbaie, QC G5A 2W5, Canada'), -- Quebec, filed as LA
    (17466, 'Quartier Général Du Vieux La Prairie', '206 Rue Sainte-Marie, La Prairie, QC J5R 1G2, Canada'), -- Quebec, filed as LA
    (9862, 'Test Coffee Shop', '789 Final St, San Francisco, CA 94105') -- test data
);
