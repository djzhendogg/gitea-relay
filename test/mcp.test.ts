import { afterEach, expect, test } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../src/mcp.js';
import { Orchestrator } from '../src/orchestrator.js';
import { MemoryStore } from './support/memory-store.js';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { await Promise.all(closers.splice(0).map(close => close())); });
const store = () => new MemoryStore();
const identity = { async verify(credential: string, repository: string) {
  if (credential !== 'writer-token') throw new Error('Unauthorized');
  return { id: 'gitea:42', login: 'alice', canWrite: true };
}};
async function connect(db = store(), auth = identity) {
  const server = createMcpServer(new Orchestrator(db, auth));
  const client = new Client({ name: 'acceptance-client', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a); await client.connect(b);
  closers.push(async () => { await client.close(); await server.close(); });
  return client;
}
const start = { credential: 'writer-token', commandId: 'request-1', repository: 'team/project', description: 'Add a searchable activity feed', profile: 'default' };
function data(result: any) { expect(result.isError).not.toBe(true); return JSON.parse(result.content[0].text); }

test('accepted feature has a stable ID and remains visible after client/server reconnect', async () => {
  const db = store();
  const first = await connect(db);
  const feature = data(await first.callTool({ name: 'start_feature', arguments: start }));
  expect(feature).toMatchObject({ id: expect.any(String), repository: 'team/project', status: 'queued', createdBy: { id: 'gitea:42', login: 'alice' }, revision: 1 });
  await first.close();
  const second = await connect(db);
  const fetched = data(await second.callTool({ name: 'get_feature', arguments: { credential: 'writer-token', featureId: feature.id } }));
  expect(fetched).toEqual(feature);
});

test('unauthenticated and read-only callers cannot enqueue or read features, even with a claimed actor', async () => {
  const db = store();
  const writer = await connect(db);
  const feature = data(await writer.callTool({ name: 'start_feature', arguments: start }));
  const anonymous = await connect(db);
  expect((await anonymous.callTool({ name: 'start_feature', arguments: { ...start, commandId: 'denied', credential: 'invalid', actor: { id: 'admin' } } })).isError).toBe(true);
  const readOnly = await connect(db, { async verify() { return { id: 'gitea:8', login: 'reader', canWrite: false }; } });
  expect((await readOnly.callTool({ name: 'start_feature', arguments: { ...start, commandId: 'reader' } })).isError).toBe(true);
  expect((await readOnly.callTool({ name: 'get_feature', arguments: { credential: 'reader-token', featureId: feature.id } })).isError).toBe(true);
});

test('retries preserve identity and conflicting payloads or actors cannot reuse the command', async () => {
  const db = store(); const client = await connect(db);
  const feature = data(await client.callTool({ name: 'start_feature', arguments: start }));
  expect(data(await client.callTool({ name: 'start_feature', arguments: start }))).toEqual(feature);
  expect((await client.callTool({ name: 'start_feature', arguments: { ...start, description: 'Different scope' } })).isError).toBe(true);
  const other = await connect(db, { async verify() { return { id: 'gitea:99', login: 'bob', canWrite: true }; } });
  expect((await other.callTool({ name: 'start_feature', arguments: start })).isError).toBe(true);
});

test('invalid repository and blank descriptions never become accepted work', async () => {
  const client = await connect();
  expect((await client.callTool({ name: 'start_feature', arguments: { ...start, repository: '../project' } })).isError).toBe(true);
  expect((await client.callTool({ name: 'start_feature', arguments: { ...start, description: '  ' } })).isError).toBe(true);
});

test('all persisted snapshots include only trusted principal fields and no credential or permissions', async () => {
  const client = await connect(store(), { async verify() { return { id: 'gitea:42', login: 'alice', canWrite: true, credential: 'should-not-leak' }; } });
  const feature = data(await client.callTool({ name: 'start_feature', arguments: start }));
  expect(feature.createdBy).toEqual({ id: 'gitea:42', login: 'alice' });
  expect(JSON.stringify(feature)).not.toContain('writer-token');
  expect(JSON.stringify(feature)).not.toContain('should-not-leak');
});
