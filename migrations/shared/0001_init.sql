-- Moku Analytics: the shared database, one per deployment stage (contract 04 as changed by 07;
-- spec 02). Every table of this database is created here, also those a later build stage fills.

-- One row per game project. `keys`, `control`, `switches`, `retention`, `limits` and `apps` are
-- JSON. `apps` lists the app identifiers (bundle ids, package names) a receipt check accepts.
CREATE TABLE IF NOT EXISTS projects (
  project TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  database TEXT NOT NULL,
  keys TEXT NOT NULL,
  build_key_hash TEXT NOT NULL,
  budget INTEGER NOT NULL,
  control TEXT NOT NULL,
  switches TEXT NOT NULL,
  retention TEXT NOT NULL,
  limits TEXT NOT NULL,
  created_at TEXT NOT NULL,
  apps TEXT NOT NULL DEFAULT '[]'
) WITHOUT ROWID;

-- Schema versions of each project: the JSON of `schemaData`.
CREATE TABLE IF NOT EXISTS schemas (
  project TEXT NOT NULL,
  schema TEXT NOT NULL,
  data TEXT NOT NULL,
  registered_at INTEGER NOT NULL,
  PRIMARY KEY (project, schema)
) WITHOUT ROWID;

-- The day's packets and budget step per project, for the "all games" card.
CREATE TABLE IF NOT EXISTS budget_days (
  project TEXT NOT NULL,
  day TEXT NOT NULL,
  packets INTEGER NOT NULL,
  step TEXT NOT NULL,
  PRIMARY KEY (project, day)
) WITHOUT ROWID;

-- Who read what. A call that names a player holds a hash of the id, never the id.
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  role TEXT NOT NULL,
  method TEXT NOT NULL,
  project TEXT NOT NULL,
  detail TEXT NOT NULL
);
