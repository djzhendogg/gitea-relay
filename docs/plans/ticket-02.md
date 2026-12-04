# Ticket 02 implementation plan

Approved seams: public MCP SDK client/server plus external Gitea HTTP MCP stand-in; separate real PostgreSQL persistence and restart tests. Implements `.scratch/gitea-opencode/issues/02-gitea-feature.md` only.

1. Red/green: submit through public MCP with real HTTP adapter; verify get_me/repo_read share caller credential, reader rejection and concurrent caller isolation.
2. Red/green: service credential publishes parent issue into configured Projects board with exactly the nine canonical columns; preserve internal issue ID, number and URL in snapshot. Probe required tools and reject unsupported Projects.
3. Red/green: durable publication intent before create, complete pagination and issue detail marker reconciliation; uncertain creation never blindly recreated; idempotent board placement and store update. Separate periodic worker survives client disconnect and restart; PostgreSQL session lock serializes publishers.
4. Configure production CLI for real Gitea identity and separate service credential; document pinned Gitea MCP v1.13.0 and target acceptance limitation. Patch audited dependency pins and verify complete suite.

Files: src/gitea.ts owns HTTP MCP protocol; src/publication.ts owns worker lifecycle; store/domain/PostgresStore own durable publication snapshots and lock. CLI owns validated config and independent worker mode. Test Gitea stand-in uses actual SDK HTTP transport and pinned schemas, not private adapter calls.

Safety choice: Gitea MCP has no create idempotency key. A persisted attempted flag is written before creation. If response is lost, reconciliation finds the marker; if absent, state reports uncertain creation and only reconciles on later ticks. An operator must resolve truly absent uncertain writes; the worker never risks duplicate creation. Configured board ID avoids unsafe project recreation after crash. Existing unexpected/duplicate columns fail explicitly rather than deleting user data.

Completed verification: 14/14 tests passed with real PostgreSQL enabled, including production stdio/worker process separation; TypeScript check/build passed; dependency audit0. The board-sorting slice caught the external create-column zero-sorting default, then explicit move_columns satisfied canonical order. Gitea result JSON encoding was checked against tagged internal/to/to.go; list/detail issue bodies against tagged operation/issue/slim.go. Later tickets remain unimplemented.
