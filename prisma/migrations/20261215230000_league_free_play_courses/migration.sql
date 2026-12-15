-- League: play for free, one tee per week, mulligan forfeits, and the
-- season restarted on Mon Dec 14, 2026 with all 17 courses.

-- 1. Each week has one course build and one tee for everybody.
ALTER TABLE "LeagueWeek"
  ADD COLUMN "courseDesigner" TEXT,
  ADD COLUMN "teeName" TEXT,
  ADD COLUMN "teeYards" INTEGER;

-- 2. Winnings can be taken back (mulligan on a shot that was not a misread).
ALTER TABLE "LeaguePayout"
  ADD COLUMN "forfeitedAt" TIMESTAMP(3),
  ADD COLUMN "forfeitReason" TEXT,
  ADD COLUMN "clawbackInvoiceId" TEXT;

-- 3. Season one starts over this week. Weeks 1-5 closed with no scores while
--    the courses were still "TBA"; nothing was played, charged or paid out.
--    Skipped entirely if anything has been played by the time this runs.
DO $$
DECLARE
  lid TEXT := 'league_season_2026';
  tz TEXT;
  played INTEGER;
BEGIN
  SELECT loc."timezone" INTO tz
  FROM "League" lg JOIN "Location" loc ON loc."id" = lg."locationId"
  WHERE lg."id" = lid;
  IF tz IS NULL THEN
    RETURN; -- this database has no season one
  END IF;

  SELECT (SELECT count(*) FROM "LeagueScore" WHERE "leagueId" = lid)
       + (SELECT count(*) FROM "LeagueEntry" WHERE "leagueId" = lid)
       + (SELECT count(*) FROM "LeaguePayout" WHERE "leagueId" = lid)
  INTO played;
  IF played > 0 THEN
    RAISE NOTICE 'league_season_2026 already has scores, entries or payouts: schedule left as it is';
    RETURN;
  END IF;

  -- Anything the empty weeks left behind.
  DELETE FROM "LeagueMatch" WHERE "weekId" IN (SELECT "id" FROM "LeagueWeek" WHERE "leagueId" = lid);
  DELETE FROM "LeagueTeam" WHERE "weekId" IN (SELECT "id" FROM "LeagueWeek" WHERE "leagueId" = lid);
  DELETE FROM "LeagueWeekResult" WHERE "weekId" IN (SELECT "id" FROM "LeagueWeek" WHERE "leagueId" = lid);
  DELETE FROM "LeagueHandicap" WHERE "weekId" IN (SELECT "id" FROM "LeagueWeek" WHERE "leagueId" = lid);

  -- 17 courses need a 17th week (dates are set just below).
  INSERT INTO "LeagueWeek" ("id", "leagueId", "weekNumber", "opensAt", "deadlineAt", "updatedAt")
  VALUES (lid || '_w17', lid, 17, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  ON CONFLICT DO NOTHING;

  -- Week n runs Monday 00:00 to Sunday 23:59:59 local, starting Mon Dec 14, 2026.
  UPDATE "LeagueWeek" w
  SET "courseName" = c.course,
      "courseDesigner" = c.designer,
      "teeName" = c.tee,
      "teeYards" = c.yards,
      "opensAt" = ((TIMESTAMP '2026-12-14 00:00:00' + (c.n - 1) * INTERVAL '7 days') AT TIME ZONE tz) AT TIME ZONE 'UTC',
      "deadlineAt" = ((TIMESTAMP '2026-12-20 23:59:59' + (c.n - 1) * INTERVAL '7 days') AT TIME ZONE tz) AT TIME ZONE 'UTC',
      "isChampionship" = false,
      "revealedAt" = NULL,
      "finalizedAt" = NULL,
      "openNotifiedAt" = NULL,
      "resultsNotifiedAt" = NULL,
      "potCents" = 0,
      "paidOutCents" = 0,
      "toChampionshipCents" = 0,
      "updatedAt" = CURRENT_TIMESTAMP
  FROM (VALUES
    (1,  'A.L. Gustin Golf Course',     NULL::TEXT,      'Yellow',   5753),
    (2,  'Oakmont CC',                  'Adamtc4',       'Green',    6947),
    (3,  'Arizona National Golf Club',  'Pakman',        'Blue',     6160),
    (4,  'Torrey South',                'Tsquared',      'Blue',     7292),
    (5,  'Abacus Golf Club',            'Pakman',        'Blue',     6752),
    (6,  'DPC Sodgrass (TPC Sawgrass)', 'DPR-OPCD',      'Blue',     6673),
    (7,  'Cabot Cliffs',                'Tekbud',        'Green',    6355),
    (8,  'Austin Golf Club',            'Mashie',        'Yellow',   6794),
    (9,  'The Glades GC',               'Dev',           NULL::TEXT, NULL::INTEGER),
    (10, 'March Golf Club',             'Golffe',        'Yellow',   5842),
    (11, 'Northern Bear Golf Club',     'JGixrod3',      'Blue',     6819),
    (12, 'Hell''s Point',               'HoleyNoley',    'White',    6030),
    (13, 'Salobre Old Course',          'Parfect',       'Yellow',   5828),
    (14, 'Medalist Golf Club',          'Mashie',        'Black',    7108),
    (15, 'Norwegian Lights',            'Greg McDonald', 'White',    5815),
    (16, 'DPC Pebble (Pebble Beach)',   NULL,            NULL,       NULL),
    (17, 'Adare Manor Golf Club',       NULL,            NULL,       NULL)
  ) AS c(n, course, designer, tee, yards)
  WHERE w."leagueId" = lid AND w."weekNumber" = c.n;

  -- Mulligans are allowed (misread only); every week has its own tee, so the
  -- tees-by-age table goes; the championship moves to the Saturday after the
  -- last week (week 17 closes Sun Apr 11, 2027).
  UPDATE "League"
  SET "mulligans" = true,
      "teeRules" = '[]'::jsonb,
      "championshipAt" = (TIMESTAMP '2027-04-17 12:00:00' AT TIME ZONE tz) AT TIME ZONE 'UTC',
      "updatedAt" = CURRENT_TIMESTAMP
  WHERE "id" = lid;
END $$;
