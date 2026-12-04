import { afterEach, expect, test } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../src/mcp.js';
import { Orchestrator } from '../src/orchestrator.js';
import { GiteaGateway } from '../src/gitea.js';
import { PublicationWorker } from '../src/publication.js';
import { MemoryStore } from './support/memory-store.js';
import { giteaStandIn } from './support/gitea-server.js';
const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
const start = { credential: 'writer', commandId: 'command-1', repository: 'team/project', description: 'Search activity feed' };
function data(result: any) { expect(result.isError).not.toBe(true); return JSON.parse(result.content[0].text); }
async function setup() {
  const upstream = await giteaStandIn(); closers.push(upstream.close);
  const db = new MemoryStore();
  const gateway = new GiteaGateway({ url: upstream.url, repository: 'team/project', projectId: 3, serviceCredential: 'service' });
  const worker = new PublicationWorker(db, gateway);
  const server = createMcpServer(new Orchestrator(db, gateway));
  const client = new Client({ name: 'public-client', version: '1' });
  const [a,b] = InMemoryTransport.createLinkedPair(); await server.connect(a); await client.connect(b);
  closers.push(async () => { await worker.stop(); await client.close(); await server.close(); });
  return { ...upstream, db, gateway, worker, client };
}
test('writer can submit and retrieve published parent URL while service credential owns issue and Projects writes', async () => {
  const { client, worker, state } = await setup();
  const accepted = data(await client.callTool({ name: 'start_feature', arguments: start }));
  await worker.runOnce();
  const published = data(await client.callTool({ name: 'get_feature', arguments: { credential: 'writer', featureId: accepted.id } }));
  expect(published.publication).toMatchObject({ state: 'published', issue: { id: 700, number: 10, url: 'https://gitea.example/team/project/issues/10' }, projectId: 3, columnId: 100 });
  expect(state.columns.map(c => c.title)).toEqual(['Входящие', 'Подготовка', 'Согласование', 'Планирование', 'Ready', 'В работе', 'Ревью', 'Ожидает слияния', 'Done']);
  expect(state.columns.map(c => c.sorting)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  expect(state.placements).toMatchObject([{ issue_id: 700, column_id: 100 }]);
  expect(state.calls.filter(c => ['issue_write', 'project_write'].includes(c.name)).every(c => c.token === 'Bearer service')).toBe(true);
  expect(state.calls.filter(c => ['get_me', 'repo_read'].includes(c.name) && c.token === 'Bearer writer').map(c => c.name)).toEqual(['get_me', 'repo_read', 'get_me', 'repo_read']);
});

test('lost create response reconciles marker after worker restart without duplicating parent; retries return final mapping', async () => {
  const { client, worker, state, db, gateway } = await setup();
  state.loseCreateResponse = true;
  const accepted = data(await client.callTool({ name: 'start_feature', arguments: start }));
  await worker.runOnce();
  const restarted = new PublicationWorker(db, gateway);
  await restarted.runOnce();
  expect(state.issues).toHaveLength(1);
  const replay = data(await client.callTool({ name: 'start_feature', arguments: start }));
  expect(replay.id).toBe(accepted.id);
  expect(replay.publication).toMatchObject({ state: 'published', issue: { id: 700, number: 10 } });
  expect(state.issues[0].body).toContain(`<!-- gitea-relay:feature:${accepted.id} -->`);
});

test('read-only and invalid callers cannot create objects; concurrent writers retain their own verified actors', async () => {
  const { client, worker, state } = await setup();
  expect((await client.callTool({ name: 'start_feature', arguments: { ...start, credential: 'reader' } })).isError).toBe(true);
  expect((await client.callTool({ name: 'start_feature', arguments: { ...start, credential: 'invalid' } })).isError).toBe(true);
  expect(state.issues).toEqual([]);
  const accepted = await Promise.all(['writer', 'bob'].map(credential => client.callTool({ name: 'start_feature', arguments: { ...start, credential, commandId: credential } })));
  expect(accepted.map(result => data(result).createdBy)).toEqual([{ id: '42', login: 'alice' }, { id: '99', login: 'bob' }]);
  await worker.runOnce();
  expect(state.issues).toHaveLength(2);
});

test('missing Projects tools and unsupported Projects report a clear durable blocker before issue creation', async () => {
  const { client, worker, state } = await setup();
  const accepted = data(await client.callTool({ name: 'start_feature', arguments: start }));
  state.missingTool = 'project_read';
  await expect(worker.runOnce()).rejects.toThrow('missing required tool: project_read');
  let feature = data(await client.callTool({ name: 'get_feature', arguments: { credential: 'writer', featureId: accepted.id } }));
  expect(feature.publication.error).toContain('missing required tool: project_read');
  expect(state.issues).toEqual([]);
  state.missingTool = ''; state.projectsUnsupported = true;
  await expect(worker.runOnce()).rejects.toThrow('Projects support');
  feature = data(await client.callTool({ name: 'get_feature', arguments: { credential: 'writer', featureId: accepted.id } }));
  expect(feature.publication.error).toContain('Projects support');
  expect(state.issues).toEqual([]);
});

test('ambiguous creation with no marker remains uncertain across retries instead of blindly creating duplicates', async () => {
  const { client, worker, state } = await setup();
  state.denyCreation = true;
  const accepted = data(await client.callTool({ name: 'start_feature', arguments: start }));
  await worker.runOnce();
  state.denyCreation = false;
  await worker.runOnce(); await worker.runOnce();
  const feature = data(await client.callTool({ name: 'get_feature', arguments: { credential: 'writer', featureId: accepted.id } }));
  expect(feature.publication).toMatchObject({ state: 'uncertain', attempted: true });
  expect(feature.publication.error).toContain('Human reconciliation');
  expect(state.issues).toEqual([]);
});
