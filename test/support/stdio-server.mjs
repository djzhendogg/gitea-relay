import { PostgresStore } from '../../dist/postgres-store.js';
import { Orchestrator } from '../../dist/orchestrator.js';
import { serveStdio } from '../../dist/stdio.js';
const store = await PostgresStore.open(process.env.DATABASE_URL, { schema: process.env.DATABASE_SCHEMA });
// Only this test fixture recognizes these test credentials. Production fails closed.
const identity = { async verify(token) {
  if (token !== 'writer-token') throw new Error('Unauthorized');
  return { id: 'gitea:42', login: 'alice', canWrite: true };
}};
await serveStdio(new Orchestrator(store, identity), () => store.close());
