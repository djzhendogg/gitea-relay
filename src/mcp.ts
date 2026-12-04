import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { startSchema } from './domain.js';
import type { Orchestrator } from './orchestrator.js';
export function createMcpServer(orchestrator: Orchestrator) {
  const server = new McpServer({ name: 'gitea-relay', version: '0.1.0' });
  const respond = async (action: () => Promise<unknown>) => {
    try { return { content: [{ type: 'text' as const, text: JSON.stringify(await action()) }] }; }
    catch { return { isError: true, content: [{ type: 'text' as const, text: 'Request rejected: authentication, permission, validation, command conflict or storage failure.' }] }; }
  };
  server.registerTool('start_feature', { description: 'Durably accept a feature; commandId is a repository-scoped idempotency key. Supply a verified Gitea credential.', inputSchema: startSchema.shape }, args => respond(() => orchestrator.start(args)));
  server.registerTool('get_feature', { description: 'Read an accepted feature after reconnecting.', inputSchema: { credential: z.string().min(1).max(4096), featureId: z.string().uuid() } }, args => respond(() => orchestrator.get(args.credential, args.featureId)));
  return server;
}
