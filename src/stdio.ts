import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from './mcp.js';
import type { Orchestrator } from './orchestrator.js';
/** Client teardown closes only the transport/resources, never rolls back accepted work. */
export async function serveStdio(orchestrator: Orchestrator, close: () => Promise<void>) {
  const server = createMcpServer(orchestrator);
  let closing = false;
  const shutdown = async () => {
    if (closing) return; closing = true;
    await server.close(); await close();
  };
  server.server.onclose = () => { void shutdown(); };
  process.stdin.once('end', () => { void shutdown(); });
  process.once('SIGINT', () => { void shutdown(); });
  process.once('SIGTERM', () => { void shutdown(); });
  await server.connect(new StdioServerTransport());
  return server;
}


