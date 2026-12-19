-- League: the season is pushed out one week and loses one week in the middle,
-- so it still ends on Sun Apr 11, 2027.
--
--   Week 1 (A.L. Gustin) stays open and now closes Sun Dec 27, 2026
--   (it was Sun Dec 20). Weeks 2-5 each move one week later.
--   The DPC Sodgrass (TPC Sawgrass) week is removed. The courses after it keep
--   the dates they already had and move up one week number (Cabot Cliffs is
--   now week 6 ... Adare Manor is week 16). 16 weeks instead of 17.
--   The championship (Sat Apr 17, 2027) does not move.
--
-- Rows are renumbered, not rewritten, so a round somebody played ahead stays
-- with the course it was played on. Does nothing unless the schedule is still
-- exactly as migration 20261215230000 left it.
DO $$
DECLARE
  lid TEXT := 'league_season_2026';
  sodgrass TEXT := 'DPC Sodgrass (TPC Sawgrass)';
  tz TEXT;
  last_week INTEGER;
  gone_id TEXT;
  gone_number INTEGER;
  gone_rows INTEGER;
  week1_ok INTEGER;
BEGIN
  SELECT loc."timezone" INTO tz
  FROM "League" lg JOIN "Location" loc ON loc."id" = lg."locationId"
  WHERE lg."id" = lid;
  IF tz IS NULL THEN
    RETURN; -- this database has no season one
  END IF;

  SELECT max("weekNumber") INTO last_week FROM "LeagueWeek" WHERE "leagueId" = lid;
  SELECT "id", "weekNumber" INTO gone_id, gone_number
  FROM "LeagueWeek" WHERE "leagueId" = lid AND "courseName" = sodgrass;

  -- Week 1 must still be the open first week that closes Sun Dec 20.
  SELECT count(*) INTO week1_ok
  FROM "LeagueWeek"
  WHERE "leagueId" = lid AND "weekNumber" = 1 AND "finalizedAt" IS NULL AND "revealedAt" IS NULL
    AND "deadlineAt" = (TIMESTAMP '2026-12-20 23:59:59' AT TIME ZONE tz) AT TIME ZONE 'UTC';

  IF last_week IS DISTINCT FROM 17 OR gone_number IS DISTINCT FROM 6 OR week1_ok <> 1 THEN
    RAISE NOTICE 'league_season_2026 is not on the Dec 14 schedule any more: left as it is';
    RETURN;
  END IF;

  -- Never throw away a round: if anything hangs off the week being removed, stop.
  SELECT (SELECT count(*) FROM "LeagueScore" WHERE "weekId" = gone_id)
       + (SELECT count(*) FROM "LeagueEntry" WHERE "weekId" = gone_id)
       + (SELECT count(*) FROM "LeaguePayout" WHERE "weekId" = gone_id)
       + (SELECT count(*) FROM "LeagueWeekResult" WHERE "weekId" = gone_id)
       + (SELECT count(*) FROM "LeagueHandicap" WHERE "weekId" = gone_id)
       + (SELECT count(*) FROM "LeagueTeam" WHERE "weekId" = gone_id)
       + (SELECT count(*) FROM "LeagueMatch" WHERE "weekId" = gone_id)
  INTO gone_rows;
  IF gone_rows > 0 THEN
    RAISE NOTICE 'league_season_2026: the % week already has scores or entries: schedule left as it is', sodgrass;
    RETURN;
  END IF;

  DELETE FROM "LeagueWeek" WHERE "id" = gone_id;

  -- Weeks 7-17 become 6-16. Two steps, so no two rows ever share a number.
  UPDATE "LeagueWeek" SET "weekNumber" = "weekNumber" + 100
  WHERE "leagueId" = lid AND "weekNumber" > gone_number;
  UPDATE "LeagueWeek" SET "weekNumber" = "weekNumber" - 101, "updatedAt" = CURRENT_TIMESTAMP
  WHERE "leagueId" = lid AND "weekNumber" > 100;

  -- Week n now closes Sun Dec 20 + n weeks, 23:59:59 local. Week 1 keeps its
  -- opening (it is already open); every later week opens the Monday before.
  UPDATE "LeagueWeek" w
  SET "opensAt" = CASE WHEN w."weekNumber" = 1 THEN w."opensAt"
        ELSE ((TIMESTAMP '2026-12-14 00:00:00' + w."weekNumber" * INTERVAL '7 days') AT TIME ZONE tz) AT TIME ZONE 'UTC' END,
      "deadlineAt" = ((TIMESTAMP '2026-12-20 23:59:59' + w."weekNumber" * INTERVAL '7 days') AT TIME ZONE tz) AT TIME ZONE 'UTC',
      "updatedAt" = CURRENT_TIMESTAMP
  WHERE w."leagueId" = lid AND w."finalizedAt" IS NULL;
END $$;
