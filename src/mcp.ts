import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { startSchema, repositorySchema } from './domain.js';
import type { Orchestrator } from './orchestrator.js';
export function createMcpServer(orchestrator: Orchestrator) {
  const server = new McpServer({ name: 'gitea-relay', version: '0.1.0' });
  const respond = async (action: () => Promise<unknown>) => {
    try { return { content: [{ type: 'text' as const, text: JSON.stringify(await action()) }] }; }
    catch { return { isError: true, content: [{ type: 'text' as const, text: 'Request rejected: authentication, permission, validation, command conflict or storage failure.' }] }; }
  };
  server.registerTool('start_feature', { description: 'Durably accept a feature; commandId is a repository-scoped idempotency key. Supply a verified Gitea credential.', inputSchema: startSchema.shape }, args => respond(() => orchestrator.start(args)));
  server.registerTool('get_feature', { description: 'Read an accepted feature after reconnecting.', inputSchema: { credential: z.string().min(1).max(4096), featureId: z.string().uuid() } }, args => respond(() => orchestrator.get(args.credential, args.featureId)));
  server.registerTool('check_repository', { description: 'Validate and exercise repository configuration in an isolated approved environment; returns concrete readiness rejection reasons.', inputSchema: { credential: z.string().min(1).max(4096), repository: repositorySchema, configuration: z.unknown() } }, args => respond(() => orchestrator.checkRepository(args.credential, args.repository, args.configuration)));
  server.registerTool('get_repository_readiness', { description: 'Read persisted repository readiness and concrete rejection reasons without running commands.', inputSchema: { credential: z.string().min(1).max(4096), repository: repositorySchema } }, args => respond(() => orchestrator.repositoryReadiness(args.credential, args.repository)));
  return server;
}
