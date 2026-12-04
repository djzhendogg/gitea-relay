import { createHash, randomUUID } from 'node:crypto';
import { startSchema, type IdentityGateway } from './domain.js';
import type { FeatureStore } from './store.js';
export class Orchestrator {
  constructor(private store: FeatureStore, private identity: IdentityGateway) {}
  async start(input: unknown) {
    const request = startSchema.parse(input);
    const principal = await this.identity.verify(request.credential, request.repository);
    if (!principal.id || !principal.login || !principal.canWrite) throw new Error('Forbidden');
    const actor = { id: principal.id, login: principal.login };
    const feature = { schemaVersion: 1 as const, revision: 1, id: randomUUID(), repository: request.repository, description: request.description, profile: request.profile, status: 'queued' as const, createdBy: actor, createdAt: new Date().toISOString() };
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
