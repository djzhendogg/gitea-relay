/** Append-only ordered migrations; applied transactionally under a schema-scoped lock. */
export const migrations = [{ version: 1, sql: `
CREATE TABLE features (
  id uuid PRIMARY KEY,
  repository text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  CHECK (snapshot->>'id' = id::text),
  CHECK ((snapshot->>'revision')::integer = revision)
);
CREATE INDEX features_queued ON features ((snapshot->>'status'), created_at);
CREATE TABLE control_commands (
  repository text NOT NULL,
  command_id text NOT NULL,
  kind text NOT NULL,
  actor jsonb NOT NULL,
  payload_hash text NOT NULL,
  feature_id uuid NOT NULL REFERENCES features(id),
  accepted_at timestamptz NOT NULL,
  PRIMARY KEY (repository, command_id)
);` }, { version: 2, sql: `
CREATE TABLE repository_readiness (
  repository text PRIMARY KEY,
  snapshot jsonb NOT NULL
);` }];
