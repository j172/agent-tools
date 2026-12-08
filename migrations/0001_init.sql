CREATE TABLE incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site TEXT NOT NULL CHECK (site IN ('mall','health')),
  ext_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('urgent','normal')),
  consecutive INTEGER NOT NULL DEFAULT 1,
  first_failed_at TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','claimed','resolved')),
  claimed_by TEXT,
  claimed_at TEXT,
  resolved_at TEXT,
  resolution TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX incidents_ext ON incidents(site, ext_id);
CREATE INDEX incidents_status ON incidents(site, status, severity, id);
CREATE TABLE heartbeats (
  site TEXT NOT NULL,
  source TEXT NOT NULL,
  interval_seconds INTEGER NOT NULL,
  last_at TEXT NOT NULL,
  PRIMARY KEY (site, source)
);
