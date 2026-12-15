-- Migration: Fix states misread from town and road names
-- Created: 2026-12-15
--
-- The seed import took the first two-letter word after the street as the
-- state, so a town starting with "Mt", "La" or "De" was filed under Montana,
-- Louisiana or Delaware ("Mt Pleasant, WI" as MT), and a "Co Rd" in the
-- street as Colorado. Those shops showed on the wrong state page and were
-- missing from their own. This sets each one's state to the code written in
-- its address, which agrees with its ZIP (src/lib/zip-states.js) in every
-- case. Each row is matched on id AND address AND the old state, so it can
-- never change a different shop. Runs after 20261030_01, so each id is the
-- copy it kept. See issue #40.
--
-- It also corrects the ZIP of "Espresso Yourself" in Fossil, OR (id 6570)
-- from 84057 (Orem, UT) to 97830, Fossil's ZIP; its state and coordinates
-- were already Fossil's. The address is in the search index, so the old
-- entry is removed and the new one added, unless an update trigger already
-- keeps the index in sync (as in the test schema).
--
-- coffee_shops_fts holds only name and address, so the state changes do not
-- touch it.
--
-- Forward-only, like the 20261030 and 20261118 migrations: no down section.

-- migration:up

UPDATE coffee_shops
SET state = fix.column4
FROM (VALUES
    (1700, '307 Simmons St, Mt Pleasant, SC 29464, USA', 'MT', 'SC'), -- Mt Pleasant
    (1773, '1303 Ben Sawyer Blvd #5, Mt Pleasant, SC 29464, USA', 'MT', 'SC'), -- Mt Pleasant
    (1936, '1518 N Hwy 17, Mt Pleasant, SC 29464, USA', 'MT', 'SC'), -- Mt Pleasant
    (1974, '354 W Coleman Blvd, Mt Pleasant, SC 29464, USA', 'MT', 'SC'), -- Mt Pleasant
    (2039, '71 Harry M. Hallman Jr Blvd, Mt Pleasant, SC 29464, USA', 'MT', 'SC'), -- Mt Pleasant
    (2048, '1960 Long Grove Dr, Mt Pleasant, SC 29464, USA', 'MT', 'SC'), -- Mt Pleasant
    (2065, '2170 Snyder Cir #117, Mt Pleasant, SC 29466, USA', 'MT', 'SC'), -- Mt Pleasant
    (2131, '565 Belle Station Blvd, Mt Pleasant, SC 29464, USA', 'MT', 'SC'), -- Mt Pleasant
    (2173, '3510 Park Ave Blvd, Mt Pleasant, SC 29466, USA', 'MT', 'SC'), -- Mt Pleasant
    (2207, '1039 SC-41 #200, Mt Pleasant, SC 29466, USA', 'MT', 'SC'), -- Mt Pleasant
    (2221, '219 Simmons St, Mt Pleasant, SC 29464, USA', 'MT', 'SC'), -- Mt Pleasant
    (2708, '6700 Crain Hwy, La Plata, MD 20646, USA', 'LA', 'MD'), -- La Plata
    (2782, 'College of Southern Maryland, La Plata Campus 8730 Mitchell Rd BK Builing, La Plata, MD 20646, USA', 'LA', 'MD'), -- La Plata
    (3082, '5695 Washington Ave, La Plata, MD 20646, USA', 'LA', 'MD'), -- La Plata
    (3131, '6580 Crain Hwy, La Plata, MD 20646, USA', 'LA', 'MD'), -- La Plata
    (3230, '6200 OH-95 #300, Mt Gilead, OH 43338, USA', 'MT', 'OH'), -- Mt Gilead
    (3777, '1 W High St, Mt Vernon, OH 43050, USA', 'MT', 'OH'), -- Mt Vernon
    (3781, '221 S Main St, Mt Vernon, OH 43050, USA', 'MT', 'OH'), -- Mt Vernon
    (4040, '108 N Main St, Mt Vernon, OH 43050, USA', 'MT', 'OH'), -- Mt Vernon
    (4217, '33 S Main St, Mt Gilead, OH 43338, USA', 'MT', 'OH'), -- Mt Gilead
    (4287, '7420 Hamilton Ave, Mt Healthy, OH 45231, USA', 'MT', 'OH'), -- Mt Healthy
    (4475, '309 N High St Suite C, Mt Orab, OH 45154, USA', 'MT', 'OH'), -- Mt Orab
    (4580, '48 W Columbus St, Mt Sterling, OH 43143, USA', 'MT', 'OH'), -- Mt Sterling
    (6009, '717 W Independence Blvd, Mt Airy, NC 27030, USA', 'MT', 'NC'), -- Mt Airy
    (6010, '144 W Oak St, Mt Airy, NC 27030, USA', 'MT', 'NC'), -- Mt Airy
    (6011, '526 W Lebanon St #150, Mt Airy, NC 27030, USA', 'MT', 'NC'), -- Mt Airy
    (6012, '752 S Andy Griffith Pkwy, Mt Airy, NC 27030, USA', 'MT', 'NC'), -- Mt Airy
    (6013, '162 A W Pine St, Mt Airy, NC 27030, USA', 'MT', 'NC'), -- Mt Airy
    (6015, '104 N Main St, Mt Gilead, NC 27306, USA', 'MT', 'NC'), -- Mt Gilead
    (6016, '104 N Main St, Mt Gilead, NC 27306, USA', 'MT', 'NC'), -- Mt Gilead
    (6017, '104 W Charlotte Ave, Mt Holly, NC 28120, USA', 'MT', 'NC'), -- Mt Holly
    (6018, '613 S Main St A, Mt Holly, NC 28120, USA', 'MT', 'NC'), -- Mt Holly
    (6019, '1610 NC-16, Mt Holly, NC 28120, USA', 'MT', 'NC'), -- Mt Holly
    (6020, '302 NC-55 Suite 300, Mt Olive, NC 28365, USA', 'MT', 'NC'), -- Mt Olive
    (6021, '1037a N Breazeale Ave, Mt Olive, NC 28365, USA', 'MT', 'NC'), -- Mt Olive
    (6022, '1462 N Main St, Mt Pleasant, NC 28124, USA', 'MT', 'NC'), -- Mt Pleasant
    (6631, '168 Ontario St, De Tour Village, MI 49725, USA', 'DE', 'MI'), -- De Tour Village
    (7101, '13535 Dunlap Rd, La Salle, MI 48145, USA', 'LA', 'MI'), -- La Salle
    (7959, '178 N Sandbranch Rd, Mt Hope, WV 25880, USA', 'MT', 'WV'), -- Mt Hope
    (7966, '32 Bounds Ln, Mt Nebo, WV 26679, USA', 'MT', 'WV'), -- Mt Nebo
    (10184, '28 N Walnut St, La Crescent, MN 55947, USA', 'LA', 'MN'), -- La Crescent
    (12439, '4955 US-43, Mt Pleasant, TN 38474, USA', 'MT', 'TN'), -- Mt Pleasant
    (12838, '213 Calumet Ave SE, De Smet, SD 57231, USA', 'DE', 'SD'), -- De Smet
    (13012, '127 Calumet Ave SE, De Smet, SD 57231, USA', 'DE', 'SD'), -- De Smet
    (13758, '12520 Westport Pkwy, La Vista, NE 68128, USA', 'LA', 'NE'), -- La Vista
    (13780, '10748 Virginia Plaza, La Vista, NE 68128, USA', 'LA', 'NE'), -- La Vista
    (13912, '8064 S 84th St, La Vista, NE 68128, USA', 'LA', 'NE'), -- La Vista
    (13997, '8102 S 84th St, La Vista, NE 68128, USA', 'LA', 'NE'), -- La Vista
    (14053, '12010 Giles Rd, La Vista, NE 68128, USA', 'LA', 'NE'), -- La Vista
    (14166, '6031 Regency W Dr, Mt Pleasant, WI 53406, USA', 'MT', 'WI'), -- Mt Pleasant
    (14214, '515 Springdale St, Mt Horeb, WI 53572, USA', 'MT', 'WI'), -- Mt Horeb
    (14281, '3429 Spring St, Mt Pleasant, WI 53405, USA', 'MT', 'WI'), -- Mt Pleasant
    (14379, '803 Main Ave, De Pere, WI 54115, USA', 'DE', 'WI'), -- De Pere
    (14517, '143 N Wisconsin St, De Pere, WI 54115, USA', 'DE', 'WI'), -- De Pere
    (14626, '215 3rd St N, La Crosse, WI 54601, USA', 'LA', 'WI'), -- La Crosse
    (14689, '308 Main St, La Crosse, WI 54601, USA', 'LA', 'WI'), -- La Crosse
    (14732, '1225 Springdale St, Mt Horeb, WI 53572, USA', 'MT', 'WI'), -- Mt Horeb
    (14757, '2311 State Rd, La Crosse, WI 54601, USA', 'LA', 'WI'), -- La Crosse
    (14776, '327 Pearl St, La Crosse, WI 54601, USA', 'LA', 'WI'), -- La Crosse
    (14884, '330 Main Ave, De Pere, WI 54115, USA', 'DE', 'WI'), -- De Pere
    (14901, '3718 Riverside Dr, De Pere, WI 54115, USA', 'DE', 'WI'), -- De Pere
    (14940, '2766 Brandywein Trail, Mt Horeb, WI 53572, USA', 'MT', 'WI'), -- Mt Horeb
    (14982, '926 Oak St, De Pere, WI 54115, USA', 'DE', 'WI'), -- De Pere
    (15137, '219 E Main St, Mt Horeb, WI 53572, USA', 'MT', 'WI'), -- Mt Horeb
    (15210, '201 E Main St, Mt Horeb, WI 53572, USA', 'MT', 'WI'), -- Mt Horeb
    (15233, '108 E Main St, Mt Horeb, WI 53572, USA', 'MT', 'WI'), -- Mt Horeb
    (15358, '115 4th St S, La Crosse, WI 54601, USA', 'LA', 'WI'), -- La Crosse
    (15396, '2200 Dickinson Rd # 5, De Pere, WI 54115, USA', 'DE', 'WI'), -- De Pere
    (15409, '201 N 9th St, De Pere, WI 54115, USA', 'DE', 'WI'), -- De Pere
    (16823, '917 S Halleck St, De Motte, IN 46310, USA', 'DE', 'IN'), -- De Motte
    (17676, '426 S Main St, De Soto, MO 63020, USA', 'DE', 'MO'), -- De Soto
    (17954, '317 State St, La Belle, MO 63447, USA', 'LA', 'MO'), -- La Belle
    (17955, '121 S Gex St, La Plata, MO 63549, USA', 'LA', 'MO'), -- La Plata
    (18629, '1584 S Delaware Dr, Mt Bethel, PA 18343, USA', 'MT', 'PA'), -- Mt Bethel
    (19043, '8 E 4th St, Mt Carmel, PA 17851, USA', 'MT', 'PA'), -- Mt Carmel
    (19192, '8448 PA-104, Mt Pleasant Mills, PA 17853, USA', 'MT', 'PA'), -- Mt Pleasant Mills
    (19193, '101 Watts St, Mt Holly Springs, PA 17065, USA', 'MT', 'PA'), -- Mt Holly Springs
    (19282, '300 W 4th St, Mt Carmel, PA 17851, USA', 'MT', 'PA'), -- Mt Carmel
    (19498, '16 Fork St, Mt Pocono, PA 18344, USA', 'MT', 'PA'), -- Mt Pocono
    (19560, '109 N Oak St, Mt Carmel, PA 17851, USA', 'MT', 'PA'), -- Mt Carmel
    (19640, '347 E Water St, Mt Carmel, PA 17851, USA', 'MT', 'PA'), -- Mt Carmel
    (19795, '2 W Main St, Mt Pleasant, PA 15666, USA', 'MT', 'PA'), -- Mt Pleasant
    (19807, '3 W Main St, Mt Jewett, PA 16740, USA', 'MT', 'PA'), -- Mt Jewett
    (19965, '537 PA-31, Mt Pleasant, PA 15666, USA', 'MT', 'PA'), -- Mt Pleasant
    (20071, '211 S Oak St, Mt Carmel, PA 17851, USA', 'MT', 'PA'), -- Mt Carmel
    (20109, '352 E Main St, Mt Pleasant, PA 15666, USA', 'MT', 'PA'), -- Mt Pleasant
    (20242, '200 N Oak St, Mt Carmel, PA 17851, USA', 'MT', 'PA'), -- Mt Carmel
    (20252, '1428 Pocono Blvd, Mt Pocono, PA 18344, USA', 'MT', 'PA'), -- Mt Pocono
    (20774, '5 Center St, Mt Wolf, PA 17347, USA', 'MT', 'PA'), -- Mt Wolf
    (20824, '36 W Main St, Mt Pleasant, PA 15666, USA', 'MT', 'PA'), -- Mt Pleasant
    (20864, '11 Knob Rd, Mt Pocono, PA 18344, USA', 'MT', 'PA'), -- Mt Pocono
    (20893, '181 US-22, Mt Union, PA 17066, USA', 'MT', 'PA'), -- Mt Union
    (21043, '723 Washington Rd, Mt Lebanon Township, PA 15228, USA', 'MT', 'PA'), -- Mt Lebanon Township
    (21925, '14 White St, Mt Holly, NJ 08060, USA', 'MT', 'NJ'), -- Mt Holly
    (22088, '118 Creek Rd, Mt Laurel Township, NJ 08054, USA', 'MT', 'NJ'), -- Mt Laurel Township
    (22674, '3131 NJ-38, Mt Laurel Township, NJ 08054, USA', 'MT', 'NJ'), -- Mt Laurel Township
    (23044, '3 Ellefson Dr, De Soto, IA 50069, USA', 'DE', 'IA'), -- De Soto
    (23191, '198-100, Co Rd C66, Kingsley, IA 51028, USA', 'CO', 'IA'), -- Kingsley
    (24614, '5946 Main St, Mt Jackson, VA 22842, USA', 'MT', 'VA'), -- Mt Jackson
    (25842, '123 N Runnels St, De Kalb, TX 75559, USA', 'DE', 'TX'), -- De Kalb
    (25843, '432 W Navarro St, De Leon, TX 76444, USA', 'DE', 'TX'), -- De Leon
    (25844, '424 N Texas St, De Leon, TX 76444, USA', 'DE', 'TX'), -- De Leon
    (25845, '109 N Texas St, De Leon, TX 76444, USA', 'DE', 'TX'), -- De Leon
    (26570, '289.4 mi 13806 E Business 83,, La Feria, TX 78559, USA', 'LA', 'TX'), -- La Feria
    (26571, '121 W Commercial Ave, La Feria, TX 78559, USA', 'LA', 'TX'), -- La Feria
    (26572, '124 W Oleander Ave, La Feria, TX 78559, USA', 'LA', 'TX'), -- La Feria
    (26573, '219 W Travis St, La Grange, TX 78945, USA', 'LA', 'TX'), -- La Grange
    (26574, '215 W Expy 83, La Joya, TX 78560, USA', 'LA', 'TX'), -- La Joya
    (26575, '708 Park Dr, La Porte, TX 77571, USA', 'LA', 'TX'), -- La Porte
    (26576, '1105 S Broadway St, La Porte, TX 77571, USA', 'LA', 'TX'), -- La Porte
    (26577, '223 W Main St, La Porte, TX 77571, USA', 'LA', 'TX'), -- La Porte
    (26578, '13250 U.S. Hwy 87 W, La Vernia, TX 78121, USA', 'LA', 'TX'), -- La Vernia
    (26579, '4131 County Rd 319, La Vernia, TX 78121, USA', 'LA', 'TX'), -- La Vernia
    (26580, '102 San Antonio Rd, La Vernia, TX 78121, USA', 'LA', 'TX'), -- La Vernia
    (26892, '1738 TX-31, Mt Calm, TX 76673, USA', 'MT', 'TX'), -- Mt Calm
    (26893, '103 W Rusk St, Mt Enterprise, TX 75681, USA', 'MT', 'TX'), -- Mt Enterprise
    (26894, '330 W Ferguson Rd, Mt Pleasant, TX 75455, USA', 'MT', 'TX'), -- Mt Pleasant
    (26895, '301 W 16th St, Mt Pleasant, TX 75455, USA', 'MT', 'TX'), -- Mt Pleasant
    (26896, '102 N Jefferson Ave, Mt Pleasant, TX 75455, USA', 'MT', 'TX'), -- Mt Pleasant
    (26897, '405 TX-37, Mt Vernon, TX 75457, USA', 'MT', 'TX'), -- Mt Vernon
    (26898, '201 Dallas St, Mt Vernon, TX 75457, USA', 'MT', 'TX'), -- Mt Vernon
    (30299, '108 N Chestnut St, De Soto, IL 62924, USA', 'DE', 'IL'), -- De Soto
    (31892, '25 S Moger Ave, Mt Kisco, NY 10549, USA', 'MT', 'NY'), -- Mt Kisco
    (31938, '69 S Moger Ave, Mt Kisco, NY 10549, USA', 'MT', 'NY'), -- Mt Kisco
    (31981, '9 Kirby Plaza, Mt Kisco, NY 10549, USA', 'MT', 'NY'), -- Mt Kisco
    (32332, '141 Main St Apartment 2, Mt Kisco, NY 10549, USA', 'MT', 'NY'), -- Mt Kisco
    (32538, 'Fleetwood train station Up the stairs on the glass partition, Mt Vernon, NY 10550, USA', 'MT', 'NY'), -- Mt Vernon
    (32887, '130 N Bedford Rd, Mt Kisco, NY 10549, USA', 'MT', 'NY'), -- Mt Kisco
    (32935, '510 Lexington Ave, Mt Kisco, NY 10549, USA', 'MT', 'NY'), -- Mt Kisco
    (33011, '100 S Bedford Rd # 130, Mt Kisco, NY 10549, USA', 'MT', 'NY'), -- Mt Kisco
    (33056, '37 S Moger Ave, Mt Kisco, NY 10549, USA', 'MT', 'NY'), -- Mt Kisco
    (33275, '18 S Moger Ave, Mt Kisco, NY 10549, USA', 'MT', 'NY'), -- Mt Kisco
    (33366, '333 N Bedford Rd, Mt Kisco, NY 10549, USA', 'MT', 'NY'), -- Mt Kisco
    (33503, '251 Main St, Mt Kisco, NY 10549, USA', 'MT', 'NY'), -- Mt Kisco
    (33652, '115 Main St, Mt Morris, NY 14510, USA', 'MT', 'NY'), -- Mt Morris
    (33803, '24479 NY-411, La Fargeville, NY 13656, USA', 'LA', 'NY'), -- La Fargeville
    (33845, '5068 Mt Morris Rd, Mt Morris, NY 14510, USA', 'MT', 'NY'), -- Mt Morris
    (34088, 'NOT N. Main, 84 Main St, Mt Morris, NY 14510, USA', 'MT', 'NY'), -- Mt Morris
    (34177, '216 5th Ave, La Grange, WY 82221, USA', 'LA', 'WY'), -- La Grange
    (34468, '2100-2106 Wallowa Lake Hwy, La Grande, OR 97850, USA', 'LA', 'OR'), -- La Grande
    (34469, '1701 Washington Ave, La Grande, OR 97850, USA', 'LA', 'OR'), -- La Grande
    (34541, '2224 Adams Ave, La Grande, OR 97850, USA', 'LA', 'OR'), -- La Grande
    (34569, '95 N Main St, Mt Angel, OR 97362, USA', 'MT', 'OR'), -- Mt Angel
    (34665, '2003 E Q Ave, La Grande, OR 97850, USA', 'LA', 'OR'), -- La Grande
    (34748, '1305 Adams Ave, La Grande, OR 97850, USA', 'LA', 'OR'), -- La Grande
    (34774, '1012 Adams Ave, La Grande, OR 97850, USA', 'LA', 'OR'), -- La Grande
    (34810, '7259 2nd St, Mt Hood, OR 97041, USA', 'MT', 'OR'), -- Mt Hood
    (34860, '1009 Adams Ave STE B, La Grande, OR 97850, USA', 'LA', 'OR'), -- La Grande
    (34872, '1124 Washington Ave, La Grande, OR 97850, USA', 'LA', 'OR'), -- La Grande
    (34896, '16434 Burgess Rd, La Pine, OR 97739, USA', 'LA', 'OR'), -- La Pine
    (34931, '809 Adams Ave, La Grande, OR 97850, USA', 'LA', 'OR'), -- La Grande
    (35029, '1508 Adams Ave, La Grande, OR 97850, USA', 'LA', 'OR'), -- La Grande
    (35178, '33180 W 83rd St, De Soto, KS 66018, USA', 'DE', 'KS'), -- De Soto
    (35763, '394 S State St, La Verkin, UT 84745, USA', 'LA', 'UT'), -- La Verkin
    (35764, '481 N Main St, La Verkin, UT 84745, USA', 'LA', 'UT'), -- La Verkin
    (35841, '845 US-89, Mt Pleasant, UT 84647, USA', 'MT', 'UT'), -- Mt Pleasant
    (36621, '602 Morris St, La Conner, WA 98257, USA', 'LA', 'WA'), -- La Conner
    (36795, '720 Morris St, La Conner, WA 98257, USA', 'LA', 'WA'), -- La Conner
    (37067, '720 1st St, La Conner, WA 98257, USA', 'LA', 'WA'), -- La Conner
    (37123, '602 1st St, La Conner, WA 98257, USA', 'LA', 'WA'), -- La Conner
    (37245, '106 1st St Suite A, La Conner, WA 98257, USA', 'LA', 'WA'), -- La Conner
    (37381, '603 Morris St, La Conner, WA 98257, USA', 'LA', 'WA'), -- La Conner
    (37485, '110 N 1st St, La Conner, WA 98257, USA', 'LA', 'WA') -- La Conner
) AS fix
WHERE coffee_shops.id = fix.column1
AND coffee_shops.address = fix.column2
AND coffee_shops.state = fix.column3;

INSERT INTO coffee_shops_fts (coffee_shops_fts, rowid, name, address)
SELECT 'delete', id, name, address FROM coffee_shops
WHERE id = 6570 AND address = '1003 Main St, Fossil, OR 84057, USA'
AND NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'coffee_shops_au');

UPDATE coffee_shops
SET address = '1003 Main St, Fossil, OR 97830, USA'
WHERE id = 6570 AND address = '1003 Main St, Fossil, OR 84057, USA';

INSERT INTO coffee_shops_fts (rowid, name, address)
SELECT id, name, address FROM coffee_shops
WHERE id = 6570 AND address = '1003 Main St, Fossil, OR 97830, USA'
AND NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'coffee_shops_au');
