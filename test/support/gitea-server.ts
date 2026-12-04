import { createServer } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
/** External Gitea MCP v1.13.0 protocol/state stand-in, never mocks relay internals. */
export async function giteaStandIn() {
  const state = { issues: [] as any[], columns: [] as any[], placements: [] as any[], calls: [] as any[], missingTool: '', projectsUnsupported: false, loseCreateResponse: false, denyCreation: false };
  const http = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    const token = req.headers.authorization;
    const server = new McpServer({ name: 'gitea-mcp', version: '1.13.0' });
    const result = (value: any) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
    const fail = () => ({ isError: true, content: [{ type: 'text' as const, text: 'upstream unavailable' }] });
    const register = (name: string, schema: any, action: (args: any) => any) => {
      if (state.missingTool === name) return;
      server.registerTool(name, { inputSchema: schema }, async args => {
        state.calls.push({ name, args, token });
        if (!['Bearer writer', 'Bearer reader', 'Bearer bob', 'Bearer service'].includes(token!)) return fail();
        return action(args);
      });
    };
    register('get_me', {}, () => result({ id: token === 'Bearer bob' ? 99 : 42, login: token === 'Bearer bob' ? 'bob' : 'alice' }));
    register('repo_read', { method: z.literal('get'), owner: z.literal('team'), repo: z.literal('project') }, () => result({ permissions: { push: token !== 'Bearer reader' }, has_projects: !state.projectsUnsupported }));
    register('list_issues', { owner: z.literal('team'), repo: z.literal('project'), state: z.literal('all'), type: z.literal('issues'), page: z.number(), per_page: z.number() }, args => result(state.issues.slice((args.page - 1) * args.per_page, args.page * args.per_page).map(({ body, ...issue }) => issue)));
    register('issue_read', { method: z.literal('get'), owner: z.literal('team'), repo: z.literal('project'), issue_number: z.number() }, args => result(state.issues.find(i => i.number === args.issue_number)));
    register('issue_write', { method: z.literal('create'), owner: z.literal('team'), repo: z.literal('project'), title: z.string(), body: z.string() }, args => {
      if (token !== 'Bearer service' || state.denyCreation) return fail();
      const issue = { id: 700 + state.issues.length, number: 10 + state.issues.length, title: args.title, body: args.body, html_url: `https://gitea.example/team/project/issues/${10 + state.issues.length}` };
      state.issues.push(issue);
      if (state.loseCreateResponse) { state.loseCreateResponse = false; return fail(); }
      return result(issue);
    });
    register('project_read', { method: z.enum(['get', 'list_columns', 'list_column_issues']), owner: z.literal('team'), repo: z.literal('project'), project_id: z.literal(3), column_id: z.number().optional(), page: z.number().optional(), per_page: z.number().optional() }, args => {
      if (state.projectsUnsupported) return fail();
      if (args.method === 'get') return result({ id: 3, title: 'Development' });
      if (args.method === 'list_columns') return result(state.columns);
      return result(state.placements.filter(p => p.column_id === args.column_id).map(p => state.issues.find(i => i.id === p.issue_id)));
    });
    register('project_write', { method: z.enum(['create_column', 'move_columns', 'add_issue']), owner: z.literal('team'), repo: z.literal('project'), project_id: z.literal(3), title: z.string().optional(), color: z.string().optional(), column_ids: z.array(z.number()).optional(), column_id: z.number().optional(), issue_id: z.number().optional() }, args => {
      if (token !== 'Bearer service' || state.projectsUnsupported) return fail();
      if (args.method === 'create_column') { const c = { id: state.columns.length + 100, title: args.title, sorting: 0 }; state.columns.push(c); return result(c); }
      if (args.method === 'move_columns') { state.columns = args.column_ids.map((id: number, sorting: number) => ({ ...state.columns.find(c => c.id === id), sorting })); return result('ok'); }
      if (!state.issues.some(i => i.id === args.issue_id) || !state.columns.some(c => c.id === args.column_id)) return fail();
      state.placements = [...state.placements.filter(p => p.issue_id !== args.issue_id), args]; return result('ok');
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
  const address = http.address() as { port: number };
  return { state, url: `http://127.0.0.1:${address.port}/mcp`, close: () => new Promise<void>((resolve, reject) => { http.closeAllConnections(); http.close(error => error ? reject(error) : resolve()); }) };
}
