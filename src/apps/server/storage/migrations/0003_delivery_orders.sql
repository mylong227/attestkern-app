CREATE TABLE delivery_scopes (
  scope_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL DEFAULT 0 CHECK(sequence >= 0),
  legacy_source TEXT,
  legacy_digest TEXT,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE delivery_orders (
  scope_id TEXT NOT NULL REFERENCES delivery_scopes(scope_id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  status TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version >= 1),
  updated_at TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY(scope_id, id),
  UNIQUE(scope_id, request_id)
) STRICT;

CREATE INDEX delivery_orders_updated ON delivery_orders(scope_id, updated_at DESC, id DESC);
