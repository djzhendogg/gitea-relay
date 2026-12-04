# Ticket 01 implementation plan

Approved seams: real MCP SDK client/server (external identity/Gitea/OpenCode/worker boundaries only substituted); separate real PostgreSQL lifecycle test. Memory store is an explicit test database substitute.

1. Red/green: submit a feature through MCP and retrieve the accepted snapshot after reconnecting.
2. Red/green: verified repository writer identity, denied unverified/read-only identities, safe retries and conflicting commands.
3. Red/green: real PostgreSQL migrations, atomic acceptance and persistence across server/process restarts.
4. Provide pinned Node/SDK toolchain, stdio entrypoint, documented authentication and server-independent orchestration seams. Stop at durable acceptance; ticket 02 owns Gitea issue creation.

Snapshots carry a schema version and revision. Acceptance atomically records the authenticated command and feature. Repository + command ID provides idempotency; credentials are never persisted.

Verification: fresh red MCP module-missing failure → one acceptance/reconnect test green; fresh real PostgreSQL stdio restart failure → atomic store/transport green; public invalid repository test exposed dot-path acceptance → validation green; stdio EOF test failed with SIGTERM → explicit EOF cleanup green. Final run: 7 passed, including 2 real PostgreSQL 17.12 tests; TypeScript check/build passed. Real Gitea/OpenCode/worker acceptance is pending later tickets.
