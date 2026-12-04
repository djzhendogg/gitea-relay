import { expect, test } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
const url = process.env.TEST_DATABASE_URL;
const schema = `test_${randomUUID().replaceAll('-', '')}`;
function data(result: any) { expect(result.isError).not.toBe(true); return JSON.parse(result.content[0].text); }
async function connect() {
  const transport = new StdioClientTransport({ command: process.execPath, args: ['test/support/stdio-server.mjs'], env: { ...process.env as Record<string, string>, DATABASE_URL: url!, DATABASE_SCHEMA: schema }, stderr: 'pipe' });
  const client = new Client({ name: 'real-postgres-client', version: '1' });
  await client.connect(transport);
  return client;
}
test.skipIf(!url)('real PostgreSQL survives stdio client/server process restart and concurrent retried commands', async () => {
  const clients: Client[] = [];
  try {
    const first = await connect(); clients.push(first);
    const args = { credential: 'writer-token', commandId: 'pg-1', repository: 'team/project', description: 'Durable feed', profile: 'default' };
    const parallel = await connect(); clients.push(parallel);
    const accepted = await Promise.all([first, parallel].map(client => client.callTool({ name: 'start_feature', arguments: args })));
    const feature = data(accepted[0]);
    expect(data(accepted[1]).id).toBe(feature.id);
    await first.close(); await parallel.close();
    const second = await connect(); clients.push(second);
    expect(data(await second.callTool({ name: 'get_feature', arguments: { credential: 'writer-token', featureId: feature.id } }))).toEqual(feature);
    const retries = await Promise.all(Array.from({ length: 5 }, () => second.callTool({ name: 'start_feature', arguments: args })));
    expect(retries.map(result => data(result).id)).toEqual(Array(5).fill(feature.id));
    expect((await second.callTool({ name: 'start_feature', arguments: { ...args, description: 'Changed payload' } })).isError).toBe(true);
    expect((await second.callTool({ name: 'get_feature', arguments: { credential: 'bad-token', featureId: feature.id } })).isError).toBe(true);
  } finally {
    await Promise.all(clients.map(client => client.close()));
    const pool = new pg.Pool({ connectionString: url });
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await pool.end();
  }
}, 30000);
import { spawn } from 'node:child_process';
import { once } from 'node:events';

test.skipIf(!url)('stdio EOF releases database handles and exits without client forced termination', async () => {
  const child = spawn(process.execPath, ['test/support/stdio-server.mjs'], { env: { ...process.env, DATABASE_URL: url!, DATABASE_SCHEMA: schema }, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  const timer = setTimeout(() => child.kill(), 1500);
  child.stdin.end();
  try { expect(await exited).toEqual([0, null]); }
  finally { clearTimeout(timer); const pool = new pg.Pool({ connectionString: url }); await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await pool.end(); }
}, 5000);

