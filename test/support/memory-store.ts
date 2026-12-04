import type { ControlCommand, Feature } from '../../src/domain.js';
import type { FeatureStore } from '../../src/store.js';
/** Explicit database substitute. Production uses PostgreSQL. */
export class MemoryStore implements FeatureStore {
  private publishing = false;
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
  async publishPending(publish: (feature: Feature, save: (feature: Feature) => Promise<void>) => Promise<void>, initialize?: () => Promise<void>) {
    if (this.publishing) return; this.publishing = true;
    try {
      await initialize?.();
      for (const feature of this.features.values()) if (feature.publication?.state !== 'published') await publish(structuredClone(feature), async updated => { this.features.set(updated.id, structuredClone(updated)); });
    } finally { this.publishing = false; }
  }  async get(id: string) { return structuredClone(this.features.get(id)); }
}
