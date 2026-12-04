import { z } from 'zod';
import { PostgresStore } from './postgres-store.js';
import { Orchestrator } from './orchestrator.js';
import { serveStdio } from './stdio.js';
import { repositorySchema } from './domain.js';
import { GiteaGateway } from './gitea.js';
import { PublicationWorker } from './publication.js';
import { RepositoryReadiness, containerPolicySchema } from './readiness.js';
import { GiteaRepositorySource } from './repository-source.js';
import { DockerRuntime } from './docker.js';
const configSchema = z.object({
  DATABASE_URL: z.string().min(1), DATABASE_SCHEMA: z.string().optional(),
  GITEA_MCP_URL: z.url(), GITEA_REPOSITORY: repositorySchema,
  GITEA_PROJECT_ID: z.coerce.number().int().positive(), GITEA_SERVICE_TOKEN: z.string().min(1),
  GITEA_API_URL: z.url(), RELAY_CONTAINER_POLICY: z.string().transform((value, context) => { try { return JSON.parse(value); } catch { context.addIssue({ code: 'custom', message: 'Invalid container policy JSON' }); return z.NEVER; } }).pipe(containerPolicySchema),
});
async function main() {
  const parsed = configSchema.safeParse(process.env);
  if (!parsed.success) throw new Error('Required configuration: DATABASE_URL, GITEA_MCP_URL, GITEA_REPOSITORY, GITEA_PROJECT_ID, GITEA_SERVICE_TOKEN, GITEA_API_URL and valid RELAY_CONTAINER_POLICY JSON.');
  if (process.argv.slice(2).some(arg => arg !== '--worker')) throw new Error('Supported mode: --worker, or stdio without arguments.');
  const config = parsed.data;
  const gateway = new GiteaGateway({ url: config.GITEA_MCP_URL, repository: config.GITEA_REPOSITORY, projectId: config.GITEA_PROJECT_ID, serviceCredential: config.GITEA_SERVICE_TOKEN });
  const store = await PostgresStore.open(config.DATABASE_URL, { schema: config.DATABASE_SCHEMA });
  try {
    // Both server modes own the same production admission seam. Autonomous role schedulers
    // use Orchestrator.openRole; user OpenCode sessions never own background workspaces.
    const readiness = new RepositoryReadiness(store, new GiteaRepositorySource(config.GITEA_API_URL, config.GITEA_REPOSITORY, config.GITEA_SERVICE_TOKEN), new DockerRuntime(), config.RELAY_CONTAINER_POLICY);
    const orchestrator = new Orchestrator(store, gateway, readiness);
    if (process.argv.includes('--worker')) {
      const worker = new PublicationWorker(store, gateway);
      // Probe/configure Projects before announcing a healthy worker, even with no queued feature.
      await worker.runOnce();
      worker.start();
      let closing = false;
      const shutdown = async () => { if (closing) return; closing = true; await worker.stop(); await store.close(); };
      process.once('SIGINT', () => { void shutdown(); });
      process.once('SIGTERM', () => { void shutdown(); });
    } else {
      await serveStdio(orchestrator, () => store.close());
    }
  } catch (error) { await store.close(); throw error; }
}
main().catch(error => {
  const message = error instanceof Error && (error.message.startsWith('Required configuration:') || error.message.startsWith('Gitea ') || error.message.startsWith('Supported mode:')) ? error.message : 'Unable to start gitea-relay; check service configuration and availability.';
  console.error(message); process.exitCode = 1;
});
