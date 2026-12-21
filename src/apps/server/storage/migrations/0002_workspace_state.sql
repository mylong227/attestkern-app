CREATE TABLE workspace_kv (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  namespace TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, namespace, key)
) STRICT;

CREATE TABLE diff_comments (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  path TEXT NOT NULL,
  side TEXT NOT NULL CHECK(side IN ('old', 'new')),
  line INTEGER NOT NULL CHECK(line >= 0),
  text TEXT NOT NULL,
  ts TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id)
) STRICT;

CREATE INDEX diff_comments_path ON diff_comments(workspace_id, path, line);

CREATE TABLE legacy_imports (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  digest TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, source)
) STRICT;

CREATE TABLE aggregate_versions (
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (aggregate_type, aggregate_id)
) STRICT;
