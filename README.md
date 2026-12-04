# Gitea Relay

Durable feature acceptance and parent-issue publication through MCP. Requires Node **24.15.0**, npm 11 and PostgreSQL 17 (tested with 17.12). Dependencies and npm lockfile are pinned. Deploy upstream **Gitea MCP v1.13.0**, commit `34ba56e9a95d3a59113a293f1263685c3986f37c`; this adapter uses that tag's consolidated tool schemas.

```powershell
npm ci
npm run check
$env:TEST_DATABASE_URL='postgresql://user:password@localhost:5432/relay_test'
npm test
```

Tests exercise public relay MCP tools, a real lightweight SDK HTTP MCP server standing in for Gitea, and real PostgreSQL when `TEST_DATABASE_URL` is set. PostgreSQL cases use disposable unique schemas and need create/drop schema permission. Without the variable, those tests are reported **skipped**. The production CLI test disconnects the submitting client, starts a separate worker process, and retrieves the published mapping through a new client. These stand-ins verify protocol and behavior; target Gitea **29.0.0+dev-82-g8a553332f7**, real Gitea MCP binary, OpenCode, provider and container acceptance remain unverified.

Configure both the stdio process and the independently supervised worker with the same database, schema and repository:

```powershell
$env:DATABASE_URL='postgresql://user:password@localhost:5432/relay'
$env:DATABASE_SCHEMA='relay' # Optional; defaults to public
$env:GITEA_MCP_URL='https://gitea-mcp.example/mcp'
$env:GITEA_REPOSITORY='team/project'
$env:GITEA_PROJECT_ID='3'
$env:GITEA_SERVICE_TOKEN='<dedicated service account token>'
npm run build
# Run under a service supervisor, independent of OpenCode and its stdio child:
npm start -- --worker
# In a separate process with the same configuration, the OpenCode MCP client runs:
npm start
```

Missing configuration fails closed. HTTP is allowed only for localhost; a container deployment must supply a trusted HTTPS reverse proxy for Gitea MCP (including traffic from relay to the proxy). Redirects are rejected. Upstream must pass each `Authorization: Bearer` credential through to Gitea; do not put a shared bot authorization override in front of it. Service credentials belong in environment/secret configuration, never Git. The stdio process writes only MCP frames to stdout. No fake production identity mode exists.

Provision one existing repository Project and configure its ID. Start from a fresh `template_type:"none"` Project without extra columns, or preconfigure exactly these titles in order: **Входящие → Подготовка → Согласование → Планирование → Ready → В работе → Ревью → Ожидает слияния → Done**. The worker probes the required tools and Project endpoint, creates missing canonical columns, and explicitly orders all nine through Projects APIs. Unexpected or duplicate columns (including a UI-created `Uncategorized`/`Backlog` default) fail clearly; an operator must rename/configure those first. No columns are deleted or simulated with labels. Pinned upstream [Projects tool source](https://gitea.com/gitea/gitea-mcp/src/tag/v1.13.0/operation/project/project.go) requires internal issue IDs for placement.

MCP tools:

- `start_feature`: `{ credential, commandId, repository: "owner/repo", description, profile? }` durably accepts a feature and returns a stable UUID, verified creator and `queued` status. Repeating the same command and actor returns its current snapshot; changed payload or actor rejects the reuse. Only the configured repository is accepted.
- `get_feature`: `{ credential, featureId }` retrieves that snapshot after reconnect/restart. Once the worker publishes, `publication` includes `state:"published"`, `issue:{id,number,url}`, `projectId` and `columnId`. Poll this tool to obtain the parent issue link; acceptance does not wait on Gitea availability.

Both commands create a fresh immutable credential-scoped MCP client, call upstream `get_me` and `repo_read({method:"get",owner,repo})` using that same caller credential, and require `permissions.push===true` or `permissions.admin===true`. A supplied actor/permission flag grants no authority. Caller tokens are never persisted or returned. The separate service token owns background issue/Project writes and never substitutes for caller authorization.

The worker runs periodically with no MCP client connected. PostgreSQL stores the authenticated command ledger and versioned feature snapshot; a schema-scoped session lock serializes publishers across processes. Before issue creation, the worker commits an attempted intent. Parent bodies carry `<!-- gitea-relay:feature:<UUID> -->`. Recovery paginates all issues and fetches details because v1.13.0's `list_issues` omits bodies ([pinned response source](https://gitea.com/gitea/gitea-mcp/src/tag/v1.13.0/operation/issue/slim.go)). The internal issue ID, issue number and URL are committed before idempotent board placement. Crashes or failed responses after external creation reconcile the marker without creating another issue.

Gitea MCP offers no atomic create idempotency key. If an attempted create has no discoverable marker, the snapshot stays `uncertain` with a concrete human-reconciliation message, and subsequent worker ticks only search. Resolve it by identifying the externally created issue and restoring the exact marker, or create the single intended issue with that marker after verifying no original request can still complete. The worker then reconciles it. Duplicate marker matches also require human resolution. It never blindly retries uncertain creation. `publication.error` exposes sanitized blockers without credentials.

This ticket implements intake and parent publication. Role execution, scope approval, child cards, later workflow transitions and worker containers are subsequent tickets. See [ticket 01 plan](docs/plans/ticket-01.md), [ticket 02 plan](docs/plans/ticket-02.md) and [canonical specification](.scratch/gitea-opencode/spec.md).
