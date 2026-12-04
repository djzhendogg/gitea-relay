import type { ControlCommand, Feature } from '../../src/domain.js';
import type { FeatureStore } from '../../src/store.js';
/** Explicit database substitute. Production uses PostgreSQL. */
export class MemoryStore implements FeatureStore {
  private features = new Map<string, Feature>();
  private commands = new Map<string, ControlCommand>();
  async accept(feature: Feature, command: ControlCommand) {
    const key = JSON.stringify([command.repository, command.id]);
    const prior = this.commands.get(key);
    if (prior) {
      if (prior.payloadHash !== command.payloadHash) throw new Error('Command conflict');
      return structuredClone(this.features.get(prior.featureId)!);
    }
    this.features.set(feature.id, structuredClone(feature)); this.commands.set(key, structuredClone(command));
    return structuredClone(feature);
  }
  async get(id: string) { return structuredClone(this.features.get(id)); }
}
