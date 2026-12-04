# Ticket 03: repository readiness

Approved seams: actual MCP SDK client/server and orchestrator with real PostgreSQL; substitutes only at external Gitea/source and Docker boundaries. Separate actual-Docker checks execute repository preparation, tests, builds and services inside isolated containers. No repository command runs on the host.

1. Red/green: public check_repository reports strict configuration errors, missing approval and branch errors; stores failed readiness and blocks starts.
2. Red/green: resolve immutable main-branch SHA, prepare source snapshot in an approved digest-pinned image, run preparation/test/build plus approved private services, persist readiness; reconnect retrieves evidence and start_feature pins it.
3. Red/green: reusable five-role workspace admission revalidates readiness and creates unique server-owned containers/volumes/credentials, never privileged Gitea credentials; execute fixed Docker argv with bounded resources, no host mounts/socket. CLI wires real source API, Docker and PostgreSQL with administrator-owned image/service policy.
4. Verify actual Docker preparation/failure/service cleanup, full PostgreSQL suite, type check and build; document distinct target acceptance.

Readiness config is explicitly submitted by an authenticated writer, validated against administrator policy, and fingerprinted in the stored snapshot. Gitea REST resolves the authoritative default branch and immutable archive server-side; its service token never enters a worker. Archive extraction and all repository commands occur in containers. Existing feature submission remains durable even before a repository is connected, but production role admission requires current successful readiness and the pinned feature snapshot.

Verified: `npm run check`, full `npm test` with real PostgreSQL and actual Docker enabled (22/22), `npm run build`, and `git diff --check`. Actual Docker covered source extraction, nonroot isolation, preparation/test/build, failed-test rejection, approved private service, and five role workspaces. Production CLI used actual HTTP source transport, Docker and PostgreSQL restart; only upstream Gitea/source services were external stand-ins. Engine/model and target-server acceptance remain separate.

Red/green evidence: missing readiness public boundary; ready:false instead of successful SHA snapshot; stale slow success overwriting newer rejection; accepted command retry wrongly rejected after a config failure. Each failed first, then passed after its implementation change. Actual Docker also exposed workdir creation resetting mounted-volume ownership, and real PostgreSQL exposed JSONB key reordering affecting config hashes; both are covered by the final suite.

REST is narrowly source metadata/archive transport. All issue/Project/comment/PR operations remain on Gitea MCP. This ticket provides reusable workspace admission, not model scheduling or Git publication. Ticket 08 must add a separate trusted Git-history/push phase without introducing worker Gitea credentials.
