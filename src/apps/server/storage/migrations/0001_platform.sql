CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  root TEXT NOT NULL UNIQUE,
  identity TEXT NOT NULL UNIQUE,
  current_epoch INTEGER NOT NULL DEFAULT 0 CHECK(current_epoch >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE leases (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  subject_kind TEXT NOT NULL CHECK(subject_kind IN ('workspace','session','operation')),
  subject_id TEXT NOT NULL,
  holder_id TEXT NOT NULL,
  epoch INTEGER NOT NULL CHECK(epoch > 0),
  expires_at TEXT NOT NULL,
  heartbeat_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('active','released','expired','compromised')),
  UNIQUE(subject_kind, subject_id)
) STRICT;

CREATE TABLE operations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  session_id TEXT,
  state TEXT NOT NULL CHECK(state IN (
    'queued','running','waiting_input','canceling','succeeded','failed','canceled','interrupted','needs_reconciliation'
  )),
  idempotency_key TEXT,
  input_digest TEXT NOT NULL,
  input_json TEXT NOT NULL,
  result_ref TEXT,
  result_json TEXT,
  error_json TEXT,
  progress_json TEXT,
  owner_epoch INTEGER NOT NULL DEFAULT 0,
  operation_version INTEGER NOT NULL DEFAULT 1 CHECK(operation_version > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE UNIQUE INDEX operations_idempotency
  ON operations(workspace_id, kind, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX operations_state_updated ON operations(state, updated_at);
CREATE INDEX operations_session ON operations(session_id, updated_at);

CREATE TABLE operation_events (
  operation_id TEXT NOT NULL REFERENCES operations(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK(seq > 0),
  time TEXT NOT NULL,
  type TEXT NOT NULL,
  data_json TEXT NOT NULL,
  PRIMARY KEY(operation_id, seq)
) STRICT;

CREATE TABLE idempotency_keys (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  operation_id TEXT NOT NULL REFERENCES operations(id) ON DELETE CASCADE,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY(scope, key)
) STRICT;

CREATE TABLE outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  published_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
  last_error TEXT
) STRICT;

CREATE INDEX outbox_pending ON outbox(published_at, seq);
