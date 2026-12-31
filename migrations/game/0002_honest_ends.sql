-- Moku Analytics: the game database, change 2026-12-30-honest-ends (contract 0.16.0). The funnel
-- values with the players of real versions beside the total, so a step of debug builds only is told
-- from a small group of real players.
--
-- Every statement can run again: `project create --local` applies every migration file on each run,
-- and SQLite has no `ADD COLUMN IF NOT EXISTS`, hence new tables and not a new column.
--
-- `funnel_players` and `funnel_work` of 0001 stay and are read by nothing: an older worker can be put
-- back over this database.

-- Players of an install week seen on a funnel step (spec 04): `real` are those none of whose counted
-- packets came from a debug version.
CREATE TABLE IF NOT EXISTS funnel_steps (
  week TEXT NOT NULL,
  track TEXT NOT NULL,
  step TEXT NOT NULL,
  players REAL NOT NULL,
  behind INTEGER NOT NULL,
  real INTEGER NOT NULL DEFAULT 0,
  estimated INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (week, track, step)
) WITHOUT ROWID;

-- Its scratch table, filled by a night that counts in several chunks.
CREATE TABLE IF NOT EXISTS funnel_steps_work (
  week TEXT NOT NULL,
  track TEXT NOT NULL,
  step TEXT NOT NULL,
  players REAL NOT NULL,
  behind INTEGER NOT NULL,
  real INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (week, track, step)
) WITHOUT ROWID;

-- The weeks already counted stay readable. How many of their players were real is not known, so all
-- of them are taken as real: a small group stays hidden until a night recounts its week.
INSERT OR IGNORE INTO funnel_steps (week, track, step, players, behind, real, estimated)
SELECT week, track, step, players, behind, behind AS real, estimated FROM funnel_players;
