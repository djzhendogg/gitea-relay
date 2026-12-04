import { createHash, randomUUID } from 'node:crypto';
import { startSchema, type IdentityGateway } from './domain.js';
import type { FeatureStore } from './store.js';
import type { RepositoryReadiness, Role } from './readiness.js';
export class Orchestrator {
  constructor(private store: FeatureStore, private identity: IdentityGateway, private readiness?: RepositoryReadiness) {}
  async checkRepository(credential: string, repository: string, configuration: unknown) {
    const principal = await this.identity.verify(credential, repository);
    if (!principal.id || !principal.login || !principal.canWrite) throw new Error('Forbidden');
    if (!this.readiness) throw new Error('Repository readiness unavailable');
    return this.readiness.check(repository, configuration);
  }
  async repositoryReadiness(credential: string, repository: string) {
    const principal = await this.identity.verify(credential, repository);
    if (!principal.id || !principal.login || !principal.canWrite) throw new Error('Forbidden');
    if (!this.readiness) throw new Error('Repository readiness unavailable');
    return await this.readiness.get(repository) ?? { repository, ready: false, reasons: ['Repository has not been checked'] };
  }
  /** Server-side role admission; deliberately not an MCP command for arbitrary workload execution. */
  async openRole(featureId: string, role: Role) {
    const feature = await this.store.get(featureId);
    if (!feature || !this.readiness) throw new Error('Repository readiness required before starting a role');
    return this.readiness.openRole(feature, role);
  }
  async start(input: unknown) {
    const request = startSchema.parse(input);
    const principal = await this.identity.verify(request.credential, request.repository);
    if (!principal.id || !principal.login || !principal.canWrite) throw new Error('Forbidden');
    const actor = { id: principal.id, login: principal.login };
    const readiness = await this.readiness?.snapshot(request.repository);
    const feature = { schemaVersion: 1 as const, revision: 1, id: randomUUID(), repository: request.repository, description: request.description, profile: request.profile, status: 'queued' as const, createdBy: actor, createdAt: new Date().toISOString(), ...(readiness ? { readiness } : {}) };
    const payloadHash = createHash('sha256').update(JSON.stringify({ repository: request.repository, description: request.description, profile: request.profile, actorId: actor.id })).digest('hex');
    return this.store.accept(feature, { id: request.commandId, repository: request.repository, kind: 'start_feature', actor, payloadHash, featureId: feature.id, acceptedAt: feature.createdAt });
  }
  async get(credential: string, featureId: string) {
    const feature = await this.store.get(featureId);
    if (!feature) throw new Error('Feature not found or inaccessible');
    const principal = await this.identity.verify(credential, feature.repository);
    if (!principal.id || !principal.login || !principal.canWrite) throw new Error('Forbidden');
    return feature;
  }
}
