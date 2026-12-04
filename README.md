# Gitea Relay

Durable feature acceptance through MCP. Requires Node **24.15.0**, npm 11 and PostgreSQL 17 (tested with 17.12). Dependency versions and npm lockfile are pinned.

```powershell
npm ci
npm run check
npm test
$env:TEST_DATABASE_URL='postgresql://user:password@localhost:5432/relay_test'
npm run test:postgres
```

`npm test` builds and runs real MCP client/server tests with an explicitly substituted in-memory database and identity service. PostgreSQL tests run only when `TEST_DATABASE_URL` is set; otherwise Vitest reports them **skipped**. They use unique disposable schemas, actual SDK stdio clients and server processes, concurrent first acceptance/retries and a complete process restart. The test account must be able to create and drop schemas. No Gitea, OpenCode or container integration compatibility is claimed by these tests.

```powershell
$env:DATABASE_URL='postgresql://user:password@localhost:5432/relay'
# Optional isolated namespace (default public):
$env:DATABASE_SCHEMA='relay'
npm run build
npm start
```

The stdio entrypoint applies ordered transactional migrations on startup. It writes only MCP frames to stdout. **Ticket 01's production identity gateway fails closed**: requests are rejected until ticket 02 wires a verified Gitea identity adapter. The test-only identity fixture lives under `test/support`; no production flag enables fake credentials. Provision a dedicated database/user; credentials belong in environment or secret configuration, never Git.

MCP tools:

- `start_feature`: `{ credential, commandId, repository: "owner/repo", description, profile? }` returns the accepted feature snapshot with a stable UUID, authenticated creator and `queued` status. `commandId` is scoped to the repository. Repeating the same command and actor returns the original snapshot; changing the payload or actor rejects the reuse.
- `get_feature`: `{ credential, featureId }` retrieves that snapshot after reconnect or restart. Both operations require verified repository write permission. Client-supplied actor fields confer no authority. Credentials are passed only to the identity gateway and are never persisted or returned.

`Orchestrator` is independent of MCP and owns authorization and acceptance. `FeatureStore` defines the durable boundary; `PostgresStore` commits the full versioned snapshot and authenticated control-command audit atomically. PostgreSQL transaction locks serialize duplicate acceptance across processes. `createMcpServer` can attach to other SDK transports without changing orchestration. `serveStdio` closes database resources on EOF/signals without undoing accepted work.

The durable queue is the feature snapshot's `queued` status with an indexed creation time. This ticket accepts work; Gitea issue creation, role execution/validated outputs, background scheduling and later workflow transitions belong to subsequent tickets. Their adapters should be injected at external boundaries and use the persisted snapshot/revision and command ledger. Closing a client never cancels accepted work; ticket 01 does not claim that a worker has executed it.

See [ticket plan](docs/plans/ticket-01.md) and [canonical specification](.scratch/gitea-opencode/spec.md).
