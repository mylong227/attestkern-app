# ADR 0004: Application storage ownership and migration

## Status

Accepted as the storage direction; W4–W6 implementation validation is pending.

## Context

Application-owned mutable state previously used multiple JSON files with copied
rename/fsync protocols, while sessions, checkpoints and audit evidence are owned by the
kernel. Delivery orders were rewritten in full on every change, and process crashes
during a long turn left no machine-readable explanation of whether a tool/model call had
already begun. The application must remain usable in a standalone CLI, an embedded host,
and Electron, including a read-only client instance.

## Decision

- `storage.state.sqlite` under `$ATTESTKERN_HOME/storage` is the authoritative store for
  application metadata, migrations, operation intent/events, idempotency keys, outbox
  entries, aggregate versions, and delivery orders. Only `SqliteDatabase` owns
  transactions. WAL, foreign keys, a busy timeout and FULL synchronous commits are
  configured in one constructor.
- `MigrationRunner` applies immutable SQL files in transactions, recording checksums and
  refusing unknown future versions or changed applied files. Before modifying an existing
  database it snapshots it with `VACUUM INTO` and fsyncs the copy. Migration is serialized
  by the kernel `FileLock`; the runtime never falls back to an unlocked migration.
- `StorageMaintenance` provides read-only inspection, integrity verification, snapshot
  backup, and restore. Restore verifies the candidate (including applying compatible
  migrations in the candidate copy), refuses while a workspace owner lock is live,
  snapshots the current database, and swaps validated files and sidecars atomically enough
  to restore the old files if the swap fails. The current database is never replaced by a
  candidate that failed verification. Only explicit retention operations prune terminal
  operation evidence, idempotency keys, and published outbox rows. Delivery order writes
  in SQLite also append delivery outbox events, but a dedicated delivery publisher is
  not yet wired; these rows remain pending until a consumer claims them.
- Immutable large objects live in `BlobStore`, content addressed by SHA-256, and are read
  back and verified for both size and digest before being accepted. Blobs are not stored
  inline in SQLite rows.
- Workspace-level metadata is keyed by a stable workspace identity hash. Quota settings,
  session modes and diff comments use that metadata path; when old files exist they are
  read/imported once and the SQLite row becomes the only writer. Old files are not dual
  written after import. Delivery order rows are persisted in SQLite with per-request
  uniqueness, optimistic version checks, and outbox rows inserted in the same transaction.
  The legacy JSON adapter remains available only for isolated tests or hosts that do not
  supply a `StorageRuntime`.
- Operation intent is committed before an executor runs. Nonterminal operations are
  reconciled by owner epoch after startup; unknown effects become
  `needs_reconciliation`, never silently replayed. Durable operation events and outbox
  notifications let SSE reconnects resume from a cursor without a live fetch closure.

## Consequences and recovery

- Kernel-owned session event files, checkpoints, audit logs and credentials are not
  duplicated in this database. The database does not promise atomicity across those
  files and SQLite; operations record the uncertain boundary instead.
- A database corruption error is fail-closed. Operators use `attestkern storage verify`,
  `backup` and `restore`; raw corrupt files are preserved for forensic recovery.
- Rollback is by restoring the pre-migration/pre-restore snapshot. Downgrading an owner
  binary to a schema it does not know is refused rather than silently writing it.
- Fault injection has explicit boundaries around legacy atomic file writes and storage
  commit/publish. Tests cover invalid SQLite, immutable schema checks, actual snapshots,
  and operation recovery; long soak/process-kill validation remains part of the release
  verification plan.
