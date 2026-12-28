-- PAGE-WATCH: one row per watched page (entries already seen, messages still to send).
CREATE TABLE page_watch (
  url TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
