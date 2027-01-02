-- The address a watcher find was read at. Finds only; incidents never write it.
ALTER TABLE incidents ADD COLUMN source TEXT;
