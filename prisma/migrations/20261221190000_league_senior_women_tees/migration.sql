-- League: each week has a regular tee, a senior tee and a women's tee.
--
--   Regular  the tee the owner picked for the week (second from the back on
--            every course); men under the league's senior age (55).
--   Senior   second tee from the front; men 55 and over.
--   Women    the front tee; all women.
--
-- "Front" leaves out GSPro's Junior and Par3 tees, which are not full-length
-- tees (2,100 to 4,900 yards). On a course with three real tees the second from
-- the front is the regular tee, so the senior tee is the same tee.
--
-- Tees and yardages: the GSPro course pages on thecourseview.com, read on
-- 21 Dec 2026. The regular yardages the owner gave are kept as they are (they
-- are within a few yards of the same source).

ALTER TABLE "League" ADD COLUMN "seniorAge" INTEGER NOT NULL DEFAULT 55;

ALTER TABLE "LeagueWeek"
  ADD COLUMN "seniorTeeName" TEXT,
  ADD COLUMN "seniorTeeYards" INTEGER,
  ADD COLUMN "womenTeeName" TEXT,
  ADD COLUMN "womenTeeYards" INTEGER;

-- Season one. Matched by course name, so it does not depend on week numbers.
-- A week that has closed is left alone.
DO $$
DECLARE
  lid TEXT := 'league_season_2026';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "League" WHERE "id" = lid) THEN
    RETURN; -- this database has no season one
  END IF;

  -- "Abacus Golf Club" does not exist in GSPro. The Pakman course with a
  -- 6,742-yard Blue tee is Abacoa Golf Club; a scorecard from it would have
  -- been refused as the wrong course.
  UPDATE "LeagueWeek"
  SET "courseName" = 'Abacoa Golf Club', "updatedAt" = CURRENT_TIMESTAMP
  WHERE "leagueId" = lid AND "courseName" = 'Abacus Golf Club' AND "finalizedAt" IS NULL;

  UPDATE "LeagueWeek" w
  SET "courseDesigner" = COALESCE(NULLIF(btrim(w."courseDesigner"), ''), c.designer),
      -- The regular tee is only filled in where none was set (The Glades, DPC Pebble, Adare Manor).
      "teeYards" = CASE WHEN NULLIF(btrim(w."teeName"), '') IS NULL THEN c.regular_yards ELSE w."teeYards" END,
      "teeName" = COALESCE(NULLIF(btrim(w."teeName"), ''), c.regular_tee),
      "seniorTeeName" = c.senior_tee,
      "seniorTeeYards" = c.senior_yards,
      "womenTeeName" = c.women_tee,
      "womenTeeYards" = c.women_yards,
      "updatedAt" = CURRENT_TIMESTAMP
  FROM (VALUES
    -- course                       built by                        regular          senior           women
    ('A.L. Gustin Golf Course',     'phntm2233',                    'Yellow', 5755,  'Yellow', 5753,  'White',  4492),
    ('Oakmont CC',                  'Adamtc4',                      'Green',  6942,  'White',  6148,  'Red',    5595),
    ('Arizona National Golf Club',  'Pakman',                       'Blue',   6155,  'Yellow', 5376,  'Red',    4443),
    ('Torrey South',                'Tsquared',                     'Blue',   7294,  'White',  6254,  'Yellow', 5442),
    ('Abacoa Golf Club',            'Pakman',                       'Blue',   6742,  'Green',  5808,  'Red',    5328),
    ('Cabot Cliffs',                'Tekbud',                       'Green',  6347,  'White',  6037,  'Red',    5078),
    ('Austin Golf Club',            'Mashie',                       'Yellow', 6785,  'White',  6056,  'Red',    5063),
    ('The Glades GC',               'Dev',                          'White',  6383,  'White',  6383,  'Red',    5550),
    ('March Golf Club',             'Golffe',                       'Yellow', 5843,  'Yellow', 5842,  'Red',    5363),
    ('Northern Bear Golf Club',     'JGixrod3',                     'Blue',   6808,  'White',  5993,  'Yellow', 5231),
    ('Hell''s Point',               'HoleyNoley',                   'White',  6031,  'Yellow', 5663,  'Red',    5253),
    ('Salobre Old Course',          'Parfect',                      'Yellow', 5828,  'Blue',   5543,  'Red',    4917),
    ('Medalist Golf Club',          'Mashie',                       'Black',  7099,  'Red',    6266,  'Yellow', 5855),
    ('Norwegian Lights',            'Greg McDonald',                'White',  5815,  'White',  5815,  'Blue',   5636),
    ('DPC Pebble (Pebble Beach)',   'RustyDave, RDeyer, Greg McD',  'Blue',   6798,  'Yellow', 6434,  'White',  6060),
    ('Adare Manor Golf Club',       'CDrum',                        'Blue',   6505,  'White',  5914,  'Red',    5122)
  ) AS c(course, designer, regular_tee, regular_yards, senior_tee, senior_yards, women_tee, women_yards)
  WHERE w."leagueId" = lid
    AND w."finalizedAt" IS NULL
    AND replace(w."courseName", '’', '''') = c.course;
END $$;
