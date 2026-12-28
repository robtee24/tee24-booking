-- League: the season starts Mon Dec 28, 2026 and loses one week in the middle,
-- so it still ends on Sun Apr 11, 2027.
--
--   Week 1 (A.L. Gustin) now runs Mon Dec 28 - Sun Jan 3 (it was due to close
--   Sun Dec 27). Weeks 2-7 each move one week later.
--   The Glades GC week (week 8 of 16, the middle of the season) is removed. The
--   courses after it keep the dates they already had and move up one week
--   number (March Golf Club is now week 8 ... Adare Manor is week 15).
--   15 weeks instead of 16. The championship (Sat Apr 17, 2027) does not move.
--
-- Rows are renumbered, not rewritten, so a round somebody played ahead stays
-- with the course it was played on. Does nothing unless the schedule is still
-- exactly as migration 20261219160000 left it and week 1 has not closed.
DO $$
DECLARE
  lid TEXT := 'league_season_2026';
  dropped TEXT := 'The Glades GC';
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
  FROM "LeagueWeek" WHERE "leagueId" = lid AND "courseName" = dropped;

  -- Week 1 must still be the open first week that closes Sun Dec 27.
  SELECT count(*) INTO week1_ok
  FROM "LeagueWeek"
  WHERE "leagueId" = lid AND "weekNumber" = 1 AND "finalizedAt" IS NULL AND "revealedAt" IS NULL
    AND "deadlineAt" = (TIMESTAMP '2026-12-27 23:59:59' AT TIME ZONE tz) AT TIME ZONE 'UTC';

  IF last_week IS DISTINCT FROM 16 OR gone_number IS DISTINCT FROM 8 OR week1_ok <> 1 THEN
    RAISE NOTICE 'league_season_2026 is not on the Dec 19 schedule any more: left as it is';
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
    RAISE NOTICE 'league_season_2026: the % week already has scores or entries: schedule left as it is', dropped;
    RETURN;
  END IF;

  DELETE FROM "LeagueWeek" WHERE "id" = gone_id;

  -- Weeks 9-16 become 8-15. Two steps, so no two rows ever share a number.
  UPDATE "LeagueWeek" SET "weekNumber" = "weekNumber" + 100
  WHERE "leagueId" = lid AND "weekNumber" > gone_number;
  UPDATE "LeagueWeek" SET "weekNumber" = "weekNumber" - 101, "updatedAt" = CURRENT_TIMESTAMP
  WHERE "leagueId" = lid AND "weekNumber" > 100;

  -- Week n opens Mon Dec 28 + (n - 1) weeks, 00:00 local, and closes the Sunday
  -- after at 23:59:59 local.
  UPDATE "LeagueWeek" w
  SET "opensAt" = ((TIMESTAMP '2026-12-28 00:00:00' + (w."weekNumber" - 1) * INTERVAL '7 days') AT TIME ZONE tz) AT TIME ZONE 'UTC',
      "deadlineAt" = ((TIMESTAMP '2027-01-03 23:59:59' + (w."weekNumber" - 1) * INTERVAL '7 days') AT TIME ZONE tz) AT TIME ZONE 'UTC',
      "updatedAt" = CURRENT_TIMESTAMP
  WHERE w."leagueId" = lid AND w."finalizedAt" IS NULL;
END $$;
