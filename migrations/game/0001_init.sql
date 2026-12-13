-- Moku Analytics: the game database, one per game project (contract 04 as changed by 07, 08 and
-- 09; specs 02 and 04). Every table of this database is created here, also those a later build
-- stage fills, so a database is never migrated between stages of this change.
--
-- Row costs: `packets` has no index but its unique packet id (2 written rows a packet); every other
-- table is WITHOUT ROWID or has no index, so an insert costs 1 written row.

-- One row per accepted packet. `id` is the arrival order; `body` is read and written only by the
-- server's `store` module.
CREATE TABLE IF NOT EXISTS packets (
  id INTEGER PRIMARY KEY,
  packet TEXT NOT NULL UNIQUE,
  day TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  schema TEXT NOT NULL,
  version TEXT NOT NULL,
  build INTEGER NOT NULL,
  platform TEXT NOT NULL,
  os TEXT NOT NULL,
  device TEXT,
  ram_gb REAL,
  locale TEXT NOT NULL,
  country TEXT NOT NULL,
  player TEXT NOT NULL,
  install_week TEXT NOT NULL,
  sample INTEGER NOT NULL,
  session TEXT NOT NULL,
  records INTEGER NOT NULL,
  dropped INTEGER NOT NULL,
  facts TEXT NOT NULL,
  errors TEXT,
  steps TEXT NOT NULL,
  body TEXT NOT NULL
);

-- The first packet id of each server day, and what the nightly runs did with the day.
CREATE TABLE IF NOT EXISTS days (
  day TEXT PRIMARY KEY,
  first_id INTEGER NOT NULL,
  metrics_rows INTEGER NOT NULL DEFAULT 0,
  detail TEXT NOT NULL DEFAULT 'none',
  raw TEXT,
  estimated INTEGER NOT NULL DEFAULT 0,
  players TEXT,
  players_scale REAL,
  dist TEXT,
  funnel TEXT
) WITHOUT ROWID;

-- Watermarks and cursors of the scheduled runs.
CREATE TABLE IF NOT EXISTS cursors (
  name TEXT PRIMARY KEY,
  value
) WITHOUT ROWID;

-- Packets kept aside with a reason, capped per day by `limits.quarantineRows`.
CREATE TABLE IF NOT EXISTS quarantine (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  reason TEXT NOT NULL,
  detail TEXT NOT NULL,
  schema TEXT NOT NULL,
  version TEXT NOT NULL,
  build INTEGER NOT NULL,
  platform TEXT NOT NULL,
  size INTEGER NOT NULL,
  body TEXT NOT NULL
);

-- Small daily counters that are not metrics of the game.
CREATE TABLE IF NOT EXISTS counters (
  day TEXT NOT NULL,
  name TEXT NOT NULL,
  value INTEGER NOT NULL,
  PRIMARY KEY (day, name)
) WITHOUT ROWID;

-- The metric cells, written by the scheduled runs.
CREATE TABLE IF NOT EXISTS metrics (
  day TEXT NOT NULL,
  metric TEXT NOT NULL,
  version TEXT NOT NULL,
  platform TEXT NOT NULL,
  k1 TEXT NOT NULL,
  k2 TEXT NOT NULL,
  count REAL NOT NULL,
  sum REAL NOT NULL,
  sessions INTEGER NOT NULL,
  PRIMARY KEY (day, metric, version, platform, k1, k2)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS metrics_detail (
  day TEXT NOT NULL,
  metric TEXT NOT NULL,
  version TEXT NOT NULL,
  platform TEXT NOT NULL,
  country TEXT NOT NULL,
  install_week TEXT NOT NULL,
  k1 TEXT NOT NULL,
  k2 TEXT NOT NULL,
  count REAL NOT NULL,
  sum REAL NOT NULL,
  sessions INTEGER NOT NULL,
  PRIMARY KEY (day, metric, version, platform, country, install_week, k1, k2)
) WITHOUT ROWID;

-- Distinct players per metric cell of a completed day (spec 04).
CREATE TABLE IF NOT EXISTS metric_players (
  day TEXT NOT NULL,
  metric TEXT NOT NULL,
  version TEXT NOT NULL,
  platform TEXT NOT NULL,
  k1 TEXT NOT NULL,
  k2 TEXT NOT NULL,
  players REAL NOT NULL,
  behind INTEGER NOT NULL,
  PRIMARY KEY (day, metric, version, platform, k1, k2)
) WITHOUT ROWID;

-- Errors grouped after the source map.
CREATE TABLE IF NOT EXISTS issues (
  issue INTEGER PRIMARY KEY,
  fingerprint TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  frame TEXT NOT NULL,
  file TEXT,
  line INTEGER,
  mapped INTEGER NOT NULL DEFAULT 0,
  first_day TEXT NOT NULL,
  last_day TEXT NOT NULL,
  first_version TEXT NOT NULL,
  last_version TEXT NOT NULL,
  -- The highest build number the issue was seen in; `last_version` is that build's version. A
  -- fixed issue seen in a higher build becomes `returned` (versions are text with no order).
  last_build INTEGER NOT NULL DEFAULT 0,
  sessions INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'new',
  sample_packet INTEGER,
  sample_index INTEGER,
  players INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS issue_days (
  issue INTEGER NOT NULL,
  day TEXT NOT NULL,
  version TEXT NOT NULL,
  platform TEXT NOT NULL,
  device TEXT NOT NULL,
  screen TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (issue, day, version, platform, device, screen)
) WITHOUT ROWID;

-- One row per raw fingerprint (contract 07).
CREATE TABLE IF NOT EXISTS issue_raw (
  raw TEXT PRIMARY KEY,
  issue INTEGER,
  build INTEGER NOT NULL,
  platform TEXT NOT NULL,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  frames TEXT NOT NULL,
  sessions INTEGER NOT NULL DEFAULT 0,
  first_day TEXT NOT NULL,
  last_day TEXT NOT NULL,
  sample_packet INTEGER,
  sample_index INTEGER,
  players INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

-- Players per raw fingerprint, at most 1 000 a fingerprint (spec 04).
CREATE TABLE IF NOT EXISTS issue_players (
  raw TEXT NOT NULL,
  player TEXT NOT NULL,
  month TEXT NOT NULL,
  PRIMARY KEY (raw, player)
) WITHOUT ROWID;

-- Compiled source maps in the bucket, and the raw frames already resolved.
CREATE TABLE IF NOT EXISTS source_maps (
  build INTEGER NOT NULL,
  platform TEXT NOT NULL,
  file TEXT NOT NULL,
  object TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  uploaded_at INTEGER NOT NULL,
  PRIMARY KEY (build, platform, file)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS frames (
  build INTEGER NOT NULL,
  platform TEXT NOT NULL,
  raw TEXT NOT NULL,
  file TEXT,
  line INTEGER,
  name TEXT,
  PRIMARY KEY (build, platform, raw)
) WITHOUT ROWID;

-- Purchase checks, keyed by the hash of the store's purchase id. No proof, no account data.
CREATE TABLE IF NOT EXISTS receipts (
  purchase TEXT PRIMARY KEY,
  store TEXT NOT NULL,
  product TEXT NOT NULL,
  verdict TEXT NOT NULL,
  day TEXT NOT NULL,
  seen INTEGER NOT NULL DEFAULT 1
) WITHOUT ROWID;

-- What each scheduled run did.
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  rows INTEGER NOT NULL,
  note TEXT NOT NULL
);

-- One row per player (spec 04). `last_month` is `YYYY-MM`.
CREATE TABLE IF NOT EXISTS players (
  player TEXT PRIMARY KEY,
  first_day TEXT NOT NULL,
  first_week TEXT NOT NULL,
  version TEXT NOT NULL,
  platform TEXT NOT NULL,
  country TEXT NOT NULL,
  last_month TEXT NOT NULL
) WITHOUT ROWID;

-- One row per player per server day with an accepted packet (spec 04), kept 32 days.
CREATE TABLE IF NOT EXISTS player_days (
  day TEXT NOT NULL,
  player TEXT NOT NULL,
  version TEXT NOT NULL,
  platform TEXT NOT NULL,
  country TEXT NOT NULL,
  sample INTEGER NOT NULL,
  crashed INTEGER NOT NULL DEFAULT 0,
  paid INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, player)
) WITHOUT ROWID;

-- One row per player per played day (spec 04, a player's calendar): the UTC day a record of the
-- player happened on by server time, at most 7 days before the day it was written and never after
-- it, kept 32 days. Written beside `player_days`, which keeps the day each packet was stored on.
CREATE TABLE IF NOT EXISTS player_calendar (
  day TEXT NOT NULL,
  player TEXT NOT NULL,
  version TEXT NOT NULL,
  crashed INTEGER NOT NULL DEFAULT 0,
  paid INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, player)
) WITHOUT ROWID;

-- One row per deletion asked by the game that is not finished (delta spec A2): `day` is the UTC day
-- the request was taken, `pass` is 0 (waiting), 1 (in the running pass) or 2 (put back because a
-- packet of the id landed meanwhile). An ending batch of its pass deletes it.
CREATE TABLE IF NOT EXISTS forget (
  player TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  pass INTEGER NOT NULL
) WITHOUT ROWID;

-- Players of an install week seen on a funnel step (spec 04), and its scratch table.
CREATE TABLE IF NOT EXISTS funnel_players (
  week TEXT NOT NULL,
  track TEXT NOT NULL,
  step TEXT NOT NULL,
  players REAL NOT NULL,
  behind INTEGER NOT NULL,
  estimated INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (week, track, step)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS funnel_work (
  week TEXT NOT NULL,
  track TEXT NOT NULL,
  step TEXT NOT NULL,
  players REAL NOT NULL,
  behind INTEGER NOT NULL,
  PRIMARY KEY (week, track, step)
) WITHOUT ROWID;
