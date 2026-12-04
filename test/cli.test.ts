import { expect, test } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import pg from 'pg';
import { giteaStandIn } from './support/gitea-server.js';
const url = process.env.TEST_DATABASE_URL;
function data(result: any) { expect(result.isError).not.toBe(true); return JSON.parse(result.content[0].text); }
test.skipIf(!url)('production CLI authenticates real MCP caller and independent worker publishes after submitting client exits', async () => {
  const schema = `test_${randomUUID().replaceAll('-', '')}`; const upstream = await giteaStandIn();
  const env = { ...process.env as Record<string,string>, DATABASE_URL: url!, DATABASE_SCHEMA: schema, GITEA_MCP_URL: upstream.url, GITEA_REPOSITORY: 'team/project', GITEA_PROJECT_ID: '3', GITEA_SERVICE_TOKEN: 'service', GITEA_API_URL: 'https://gitea.example', RELAY_CONTAINER_POLICY: JSON.stringify({ images: [], services: {} }) };
  const clients: Client[] = []; let worker: ReturnType<typeof spawn> | undefined;
  const connect = async () => { const client = new Client({ name: 'production-client', version: '1' }); clients.push(client); await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/cli.js'], env, stderr: 'pipe' })); return client; };
  try {
    const client = await connect();
    const accepted = data(await client.callTool({ name: 'start_feature', arguments: { credential: 'writer', commandId: 'production-1', repository: 'team/project', description: 'Published without OpenCode client' } }));
    await client.close();
    worker = spawn(process.execPath, ['dist/cli.js', '--worker'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    await expect.poll(() => upstream.state.issues.length, { timeout: 5000 }).toBe(1);
    const reconnected = await connect();
    await expect.poll(async () => data(await reconnected.callTool({ name: 'get_feature', arguments: { credential: 'writer', featureId: accepted.id } })).publication?.state).toBe('published');
  } finally {
    if (worker && worker.exitCode === null) { const exited = once(worker, 'exit'); worker.kill(); await exited; }
    await Promise.all(clients.map(c => c.close())); await upstream.close();
    const pool = new pg.Pool({ connectionString: url }); await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await pool.end();
  }
}, 15000);
