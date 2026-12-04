import { expect, test } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PostgresStore } from '../src/postgres-store.js';
import { Orchestrator } from '../src/orchestrator.js';
import { createMcpServer } from '../src/mcp.js';
import { GiteaGateway } from '../src/gitea.js';
import { PublicationWorker } from '../src/publication.js';
import { giteaStandIn } from './support/gitea-server.js';
const url = process.env.TEST_DATABASE_URL;
function data(result: any) { expect(result.isError).not.toBe(true); return JSON.parse(result.content[0].text); }
async function connect(db: PostgresStore, gateway: GiteaGateway) {
  const server = createMcpServer(new Orchestrator(db, gateway));
  const client = new Client({ name: 'pg-public-client', version: '1' });
  const [a,b] = InMemoryTransport.createLinkedPair(); await server.connect(a); await client.connect(b);
  return { client, close: async () => { await client.close(); await server.close(); } };
}
test.skipIf(!url)('real PostgreSQL publisher resumes after client disconnect and lost create result; concurrent workers publish only one parent', async () => {
  const schema = `test_${randomUUID().replaceAll('-', '')}`;
  const upstream = await giteaStandIn();
  const gateway = new GiteaGateway({ url: upstream.url, repository: 'team/project', projectId: 3, serviceCredential: 'service' });
  const stores: PostgresStore[] = []; const connections: Awaited<ReturnType<typeof connect>>[] = []; const workers: PublicationWorker[] = [];
  try {
    const first = await PostgresStore.open(url!, { schema }); stores.push(first);
    const submission = await connect(first, gateway); connections.push(submission);
    const accepted = data(await submission.client.callTool({ name: 'start_feature', arguments: { credential: 'writer', commandId: 'pg-publication', repository: 'team/project', description: 'Durable parent issue' } }));
    await submission.close();
    upstream.state.loseCreateResponse = true;
    await new PublicationWorker(first, gateway).runOnce();
    await first.close();
    const a = await PostgresStore.open(url!, { schema }); const b = await PostgresStore.open(url!, { schema }); stores.push(a,b);
    const wa = new PublicationWorker(a, gateway); const wb = new PublicationWorker(b, gateway); workers.push(wa,wb);
    wa.start(20); wb.start(20);
    const reader = await connect(b, gateway); connections.push(reader);
    await expect.poll(async () => data(await reader.client.callTool({ name: 'get_feature', arguments: { credential: 'writer', featureId: accepted.id } })).publication?.state).toBe('published');
    const recovered = data(await reader.client.callTool({ name: 'get_feature', arguments: { credential: 'writer', featureId: accepted.id } }));
    expect(recovered.publication).toMatchObject({ issue: { id: 700, number: 10 }, projectId: 3, columnId: 100 });
    expect(upstream.state.issues).toHaveLength(1);
    expect(upstream.state.placements).toMatchObject([{ issue_id: 700, column_id: 100 }]);
  } finally {
    await Promise.all(workers.map(w => w.stop()));
    await Promise.all(connections.map(c => c.close()));
    await Promise.all(stores.map(s => s.close().catch(() => {})));
    await upstream.close();
    const pool = new pg.Pool({ connectionString: url }); await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await pool.end();
  }
}, 30000);
