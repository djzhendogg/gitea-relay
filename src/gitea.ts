import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import type { Feature, IdentityGateway } from './domain.js';
export const GITEA_MCP_VERSION = '1.13.0';
export const BOARD_COLUMNS = ['Входящие', 'Подготовка', 'Согласование', 'Планирование', 'Ready', 'В работе', 'Ревью', 'Ожидает слияния', 'Done'] as const;
const id = z.number().int().positive();
const issueSchema = z.object({ id, number: id, html_url: z.url() });
const columnSchema = z.object({ id, title: z.string(), sorting: z.number().optional() });
export interface GiteaConfig { url: string; repository: string; projectId: number; serviceCredential: string }
/** All headers belong to a fresh immutable credential scope, never a shared mutable transport. */
export class GiteaGateway implements IdentityGateway {
  constructor(private config: GiteaConfig) {
    const url = new URL(config.url);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new Error('Gitea MCP requires HTTPS outside localhost');
    if (!config.serviceCredential || !Number.isSafeInteger(config.projectId) || config.projectId <= 0) throw new Error('Gitea service credential and project ID required');
  }
  private async scoped<T>(credential: string, action: (client: Client) => Promise<T>): Promise<T> {
    const client = new Client({ name: 'gitea-relay', version: '0.1.0' });
    const transport = new StreamableHTTPClientTransport(new URL(this.config.url), { requestInit: { headers: { Authorization: `Bearer ${credential}` }, redirect: 'error' }, reconnectionOptions: { maxRetries: 0, maxReconnectionDelay: 1000, initialReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 } });
    try { await client.connect(transport, { timeout: 15000 }); return await action(client); }
    finally { await client.close(); }
  }
  private repository(repository = this.config.repository) {
    if (repository !== this.config.repository) throw new Error('Repository is not configured');
    const [owner, repo] = repository.split('/'); return { owner, repo };
  }
  private async call(client: Client, name: string, args: Record<string, unknown>): Promise<unknown> {
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 15000 });
    if (result.isError) throw new Error(`Gitea MCP ${name} failed; verify v${GITEA_MCP_VERSION} and Projects support`);
    const content = result.content as Array<{ type: string; text?: string }>;
    if (content.length !== 1 || content[0]?.type !== 'text' || !content[0].text) throw new Error(`Gitea MCP ${name} invalid response`);
    try { return JSON.parse(content[0].text); } catch { throw new Error(`Gitea MCP ${name} invalid JSON response`); }
  }
  async verify(credential: string, repository: string) {
    const scope = this.repository(repository);
    return this.scoped(credential, async client => {
      const actor = z.object({ id, login: z.string().min(1) }).parse(await this.call(client, 'get_me', {}));
      const repo = z.object({ permissions: z.object({ push: z.boolean().optional(), admin: z.boolean().optional() }) }).parse(await this.call(client, 'repo_read', { method: 'get', ...scope }));
      return { id: String(actor.id), login: actor.login, canWrite: repo.permissions.push === true || repo.permissions.admin === true };
    });
  }
  private async board(client: Client) {
    const tools = new Set<string>(); let cursor: string | undefined;
    do { const page = await client.listTools(cursor ? { cursor } : undefined); page.tools.forEach(t => tools.add(t.name)); cursor = page.nextCursor; } while (cursor);
    for (const required of ['get_me', 'repo_read', 'issue_read', 'issue_write', 'list_issues', 'project_read', 'project_write']) if (!tools.has(required)) throw new Error(`Gitea MCP missing required tool: ${required}; v${GITEA_MCP_VERSION} with Projects required`);
    const scope = { ...this.repository(), project_id: this.config.projectId };
    await this.call(client, 'project_read', { method: 'get', ...scope });
    let columns = z.array(columnSchema).parse(await this.call(client, 'project_read', { method: 'list_columns', ...scope }));
    if (columns.some(c => !BOARD_COLUMNS.includes(c.title as typeof BOARD_COLUMNS[number])) || new Set(columns.map(c => c.title)).size !== columns.length) throw new Error('Gitea Projects board has unexpected or duplicate columns');
    for (const title of BOARD_COLUMNS) if (!columns.some(c => c.title === title)) columns.push(columnSchema.parse(await this.call(client, 'project_write', { method: 'create_column', ...scope, title, color: '#808080' })));
    const ordered = BOARD_COLUMNS.map(title => columns.find(c => c.title === title)!);
    if (columns.some((c, i) => c.id !== ordered[i]?.id || c.sorting !== i)) await this.call(client, 'project_write', { method: 'move_columns', ...scope, column_ids: ordered.map(c => c.id) });
    return ordered[0].id;
  }
  async initialize() { return this.scoped(this.config.serviceCredential, client => this.board(client)); }
  async publish(feature: Feature, save: (feature: Feature) => Promise<void>) {
    this.repository(feature.repository);
    return this.scoped(this.config.serviceCredential, async client => {
      const columnId = await this.board(client);
      let current = feature;
      const persist = async (patch: NonNullable<Feature['publication']>) => { const next = { ...current, revision: current.revision + 1, publication: patch }; await save(next); current = next; };
      const marker = `<!-- gitea-relay:feature:${feature.id} -->`;
      let issue = current.publication?.issue;
      if (!issue) {
        // list_issues deliberately omits body in v1.13.0; read every detail, all pages.
        const found: z.infer<typeof issueSchema>[] = [];
        for (let page = 1; ; page++) {
          const candidates = z.array(z.object({ number: id })).parse(await this.call(client, 'list_issues', { ...this.repository(), state: 'all', type: 'issues', page, per_page: 30 }));
          for (const candidate of candidates) {
            const detail = z.object({ body: z.string() }).passthrough().parse(await this.call(client, 'issue_read', { method: 'get', ...this.repository(), issue_number: candidate.number }));
            if (detail.body.includes(marker)) found.push(issueSchema.parse(detail));
          }
          if (candidates.length < 30) break;
        }
        if (found.length > 1) throw new Error('Gitea publication marker matched multiple issues; human reconciliation required');
        let raw = found[0];
        if (!raw) {
          if (current.publication?.attempted) {
            await persist({ ...current.publication, state: 'uncertain', error: 'Issue creation outcome uncertain; marker not found. Human reconciliation required before any new creation.' });
            return;
          }
          // Commit intent before side effect. Never recreate blindly after a crash or timeout.
          await persist({ state: 'pending', attempted: true });
          raw = issueSchema.parse(await this.call(client, 'issue_write', { method: 'create', ...this.repository(), title: feature.description.split('\n')[0].slice(0, 200), body: `${feature.description}\n\n${marker}` }));
        }
        issue = { id: raw.id, number: raw.number, url: raw.html_url };
        await persist({ state: 'pending', attempted: true, issue, projectId: this.config.projectId, columnId });
      }
      await this.call(client, 'project_write', { method: 'add_issue', ...this.repository(), project_id: this.config.projectId, column_id: columnId, issue_id: issue.id });
      await persist({ state: 'published', attempted: true, issue, projectId: this.config.projectId, columnId });
    });
  }
}
