import { afterEach, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../src/mcp.js';
import { Orchestrator } from '../src/orchestrator.js';
import { PostgresStore } from '../src/postgres-store.js';
import { RepositoryReadiness, type SourceGateway, type ContainerRuntime, type ServicePolicy } from '../src/readiness.js';
import { DockerRuntime } from '../src/docker.js';
import { gzipSync } from 'node:zlib';
import { createServer } from 'node:http';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { giteaStandIn } from './support/gitea-server.js';

const database = process.env.TEST_DATABASE_URL;
const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
const image = `example/worker@sha256:${'a'.repeat(64)}`;
const configuration = { mainBranch: 'main', image, prepare: ['true'], test: ['true'], build: ['true'], services: [] };
const identity = { async verify(credential: string) { return { id: '42', login: 'alice', canWrite: credential === 'writer' }; } };
function data(result: any) { expect(result.isError).not.toBe(true); return JSON.parse(result.content[0].text); }
async function setup(options: { runtime?: ContainerRuntime; archive?: Uint8Array; images?: string[]; services?: Record<string, ServicePolicy> } = {}) {
  const schema = `test_${randomUUID().replaceAll('-', '')}`;
  const store = await PostgresStore.open(database!, { schema });
  closers.push(async () => { await store.close(); const pool = new pg.Pool({ connectionString: database }); await pool.query(`DROP SCHEMA "${schema}" CASCADE`); await pool.end(); });
  const source: SourceGateway = { async resolve() { return { defaultBranch: 'main', revision: '1'.repeat(40) }; }, async archive() { return options.archive || new Uint8Array([1]); } };
  const executions: string[] = [];
  const runtime: ContainerRuntime = { async prepare(snapshot) { executions.push(snapshot.revision); return { async run(stage) { executions.push(stage); }, async close() {} }; } };
  const readiness = new RepositoryReadiness(store, source, options.runtime || runtime, { images: options.images || [image], services: options.services || {} });
  const orchestrator = new Orchestrator(store, identity, readiness);
  const server = createMcpServer(orchestrator);
  const client = new Client({ name: 'readiness-client', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(a); await client.connect(b);
  closers.push(async () => { await client.close(); await server.close(); });
  return { client, executions, store, source, runtime, orchestrator };
}
test.skipIf(!database)('MCP rejects unsafe repository configuration with concrete reasons and prevents role admission', async () => {
  const { client, executions, orchestrator } = await setup();
  const result = data(await client.callTool({ name: 'check_repository', arguments: { credential: 'writer', repository: 'team/project', configuration: { ...configuration, mounts: ['/var/run/docker.sock'] } } }));
  expect(result).toMatchObject({ ready: false, reasons: [expect.stringContaining('configuration')] });
  expect(executions).toEqual([]);
  const feature = data(await client.callTool({ name: 'start_feature', arguments: { credential: 'writer', repository: 'team/project', commandId: 'unsafe-config', description: 'Blocked roles' } }));
  await expect(orchestrator.openRole(feature.id, 'architect')).rejects.toThrow('readiness');
});
function archive() {
  const content = Buffer.from('immutable source\n'); const header = Buffer.alloc(512);
  header.write('project/source.txt'); header.write('0000644\0', 100); header.write('0001750\0', 108); header.write('0001750\0', 116);
  header.write(`${content.length.toString(8).padStart(11, '0')}\0`, 124); header.write('00000000000\0', 136); header.fill(' ', 148, 156); header.write('0', 156); header.write('ustar\0', 257);
  header.write(`${[...header].reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148);
  return gzipSync(Buffer.concat([header, content, Buffer.alloc(512 - content.length), Buffer.alloc(1024)]));
}
test.skipIf(!database || !process.env.TEST_DOCKER_IMAGE)('real Docker readiness extracts source, executes checks without host credentials, reports failed command and blocks work', async () => {
  const dockerImage = process.env.TEST_DOCKER_IMAGE!;
  const { client, orchestrator } = await setup({ runtime: new DockerRuntime(), archive: archive(), images: [dockerImage] });
  const config = { ...configuration, image: dockerImage, prepare: ['test "$(cat source.txt)" = "immutable source" && printf prepared > prepared'], test: ['test -f prepared && test "$(id -u)" = 1000 && test -z "$GITEA_SERVICE_TOKEN" && test ! -S /var/run/docker.sock'], build: ['cp prepared built && test -f built'] };
  const call = (configuration: unknown) => client.callTool({ name: 'check_repository', arguments: { credential: 'writer', repository: 'team/project', configuration } });
  expect(data(await call(config))).toMatchObject({ ready: true, reasons: [] });
  const readyFeature = data(await client.callTool({ name: 'start_feature', arguments: { credential: 'writer', repository: 'team/project', commandId: 'five-isolated-roles', description: 'Isolated source' } }));
  for (const role of ['decomposer', 'architect', 'planner', 'implementer', 'reviewer'] as const) {
    const workspace = await orchestrator.openRole(readyFeature.id, role);
    try { await workspace.run('test', ['test -f source.txt && test ! -f role-marker && test -n "$OPENCODE_SERVER_PASSWORD" && test -z "$GITEA_SERVICE_TOKEN" && printf isolated > role-marker']); }
    finally { await workspace.close(); }
  }
  expect(data(await call({ ...config, test: ['exit 7'] }))).toMatchObject({ ready: false, reasons: [expect.stringContaining('test command 1 failed')] });
  const queued = data(await client.callTool({ name: 'start_feature', arguments: { credential: 'writer', repository: 'team/project', commandId: 'invalid-readiness', description: 'Blocked' } }));
  await expect(orchestrator.openRole(queued.id, 'decomposer')).rejects.toThrow('readiness');
}, 120000);
test.skipIf(!database || !process.env.TEST_DOCKER_IMAGE)('approved required service is available by private alias during real Docker repository checks', async () => {
  const dockerImage = process.env.TEST_DOCKER_IMAGE!;
  const { client } = await setup({ runtime: new DockerRuntime(), archive: archive(), images: [dockerImage], services: { fixture: { image: dockerImage, environment: {}, command: ['nc', '-lk', '-p', '8080', '-e', '/bin/hostname'], ready: ['sh', '-c', 'test -n "$(nc -w 2 127.0.0.1 8080)"'] } } });
  const result = data(await client.callTool({ name: 'check_repository', arguments: { credential: 'writer', repository: 'team/project', configuration: { ...configuration, image: dockerImage, services: ['fixture'], test: ['test -n "$(nc -w 2 fixture 8080)"'] } } }));
  expect(result).toMatchObject({ ready: true, reasons: [] });
}, 120000);
test.skipIf(!database)('successful MCP readiness persists an immutable snapshot, pins accepted features and supplies isolated workspaces to all five roles', async () => {
  const { client, executions, orchestrator, store } = await setup();
  const checked = data(await client.callTool({ name: 'check_repository', arguments: { credential: 'writer', repository: 'team/project', configuration } }));
  expect(checked).toMatchObject({ ready: true, reasons: [], snapshot: { revision: '1'.repeat(40), configuration } });
  expect(await store.getReadiness('team/project')).toEqual(checked);
  expect(data(await client.callTool({ name: 'get_repository_readiness', arguments: { credential: 'writer', repository: 'team/project' } }))).toEqual(checked);
  expect(executions).toEqual(['1'.repeat(40), 'prepare', 'test', 'build']);
  const feature = data(await client.callTool({ name: 'start_feature', arguments: { credential: 'writer', repository: 'team/project', commandId: 'snapshot', description: 'Pinned work' } }));
  expect(feature.readiness).toEqual(checked.snapshot);
  for (const role of ['decomposer', 'architect', 'planner', 'implementer', 'reviewer'] as const) await (await orchestrator.openRole(feature.id, role)).close();
});
test.skipIf(!database)('a slower readiness check cannot overwrite a newer rejected configuration', async () => {
  const { client, source, store } = await setup();
  let release!: () => void; let entered!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  source.resolve = async () => { entered(); await waiting; return { defaultBranch: 'main', revision: '1'.repeat(40) }; };
  const older = client.callTool({ name: 'check_repository', arguments: { credential: 'writer', repository: 'team/project', configuration } });
  await started;
  try { expect(data(await client.callTool({ name: 'check_repository', arguments: { credential: 'writer', repository: 'team/project', configuration: { ...configuration, image: 'unapproved' } } }))).toMatchObject({ ready: false }); }
  finally { release(); }
  await older;
  expect(await store.getReadiness('team/project')).toMatchObject({ ready: false });
});
test.skipIf(!database || !process.env.TEST_DOCKER_IMAGE)('production CLI uses real source HTTP and Docker and retains pinned readiness across process restart', async () => {
  const dockerImage = process.env.TEST_DOCKER_IMAGE!, revision = '2'.repeat(40);
  const upstream = await giteaStandIn(); closers.push(() => upstream.close());
  const requests: string[] = [];
  const source = createServer((req, res) => {
    if (req.headers.authorization !== 'token service') { res.writeHead(401).end(); return; }
    requests.push(req.url!);
    if (req.url === '/api/v1/repos/team/project/') res.end(JSON.stringify({ default_branch: 'main' }));
    else if (req.url === '/api/v1/repos/team/project/branches/main') res.end(JSON.stringify({ commit: { id: revision } }));
    else if (req.url === `/api/v1/repos/team/project/archive/${revision}.tar.gz`) res.end(archive());
    else res.writeHead(404).end();
  });
  await new Promise<void>(resolve => source.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise<void>((resolve, reject) => source.close(error => error ? reject(error) : resolve())));
  const schema = `test_${randomUUID().replaceAll('-', '')}`;
  closers.push(async () => { const pool = new pg.Pool({ connectionString: database }); await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await pool.end(); });
  const env = { ...process.env as Record<string, string>, DATABASE_URL: database!, DATABASE_SCHEMA: schema, GITEA_MCP_URL: upstream.url, GITEA_REPOSITORY: 'team/project', GITEA_PROJECT_ID: '3', GITEA_SERVICE_TOKEN: 'service', GITEA_API_URL: `http://127.0.0.1:${(source.address() as any).port}`, RELAY_CONTAINER_POLICY: JSON.stringify({ images: [dockerImage], services: {} }) };
  const connect = async () => {
    const client = new Client({ name: 'production-readiness', version: '1' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/cli.js'], env, stderr: 'pipe' }));
    closers.push(() => client.close()); return client;
  };
  const first = await connect();
  const checked = data(await first.callTool({ name: 'check_repository', arguments: { credential: 'writer', repository: 'team/project', configuration: { ...configuration, image: dockerImage, test: ['test -f source.txt && test -z "$GITEA_SERVICE_TOKEN"'] } } }));
  expect(checked).toMatchObject({ ready: true, snapshot: { revision } });
  const feature = data(await first.callTool({ name: 'start_feature', arguments: { credential: 'writer', repository: 'team/project', commandId: 'production-ready', description: 'Pinned production source' } }));
  await first.close(); const second = await connect();
  expect(data(await second.callTool({ name: 'get_feature', arguments: { credential: 'writer', featureId: feature.id } })).readiness).toEqual(checked.snapshot);
  expect(requests).toContain(`/api/v1/repos/team/project/archive/${revision}.tar.gz`);
  expect(data(await second.callTool({ name: 'get_repository_readiness', arguments: { credential: 'writer', repository: 'team/project' } }))).toEqual(checked);
}, 120000);
test.skipIf(!database)('MCP readiness names main branch, image and service rejection and refuses read-only reconfiguration', async () => {
  const { client, executions } = await setup();
  const call = (config: unknown, credential = 'writer') => client.callTool({ name: 'check_repository', arguments: { credential, repository: 'team/project', configuration: config } });
  expect(data(await call({ ...configuration, image: `example/other@sha256:${'b'.repeat(64)}`, services: ['unapproved'] }))).toMatchObject({ ready: false, reasons: [expect.stringContaining('image is not approved'), expect.stringContaining('service unapproved is not approved')] });
  expect(data(await call({ ...configuration, mainBranch: 'missing' }))).toMatchObject({ ready: false, reasons: [expect.stringContaining('Configured main branch differs')] });
  expect((await call(configuration, 'reader')).isError).toBe(true);
  expect(executions).toEqual([]);
});
test.skipIf(!database)('rejected readiness blocks roles while preserving previously accepted command retries', async () => {
  const { client, orchestrator } = await setup();
  await client.callTool({ name: 'check_repository', arguments: { credential: 'writer', repository: 'team/project', configuration } });
  const args = { credential: 'writer', repository: 'team/project', commandId: 'stable-retry', description: 'Accepted once' };
  const original = data(await client.callTool({ name: 'start_feature', arguments: args }));
  await client.callTool({ name: 'check_repository', arguments: { credential: 'writer', repository: 'team/project', configuration: { ...configuration, mounts: ['bad'] } } });
  expect(data(await client.callTool({ name: 'start_feature', arguments: args }))).toEqual(original);
  await expect(orchestrator.openRole(original.id, 'implementer')).rejects.toThrow('readiness');
});
