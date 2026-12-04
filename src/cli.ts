import { PostgresStore } from './postgres-store.js';
import { Orchestrator } from './orchestrator.js';
import { serveStdio } from './stdio.js';
import type { IdentityGateway } from './domain.js';
// Ticket 02 supplies a verified request-scoped Gitea MCP identity adapter.
// This entrypoint remains fail-closed until that adapter is configured.
const identity: IdentityGateway = { async verify() { throw new Error('No verified Gitea identity adapter configured'); } };
async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const store = await PostgresStore.open(process.env.DATABASE_URL, { schema: process.env.DATABASE_SCHEMA });
  await serveStdio(new Orchestrator(store, identity), () => store.close());
}
main().catch(() => { console.error('Unable to start gitea-relay; check database configuration and availability.'); process.exitCode = 1; });
