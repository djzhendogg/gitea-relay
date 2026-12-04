import type { GiteaGateway } from './gitea.js';
import type { FeatureStore } from './store.js';
export class PublicationWorker {
  private timer?: ReturnType<typeof setTimeout>;
  private active?: Promise<void>;
  private stopped = true;
  constructor(private store: FeatureStore, private gateway: GiteaGateway) {}
  runOnce() {
    if (this.active) return this.active;
    let initializationError: unknown;
    this.active = this.store.publishPending(async (feature, save) => {
      let current = feature;
      try { if (initializationError) throw initializationError; await this.gateway.publish(feature, async next => { await save(next); current = next; }); }
      catch (error) {
        const message = error instanceof Error && error.message.startsWith('Gitea ') ? error.message : 'Gitea publication unavailable; retrying safely';
        await save({ ...current, revision: current.revision + 1, publication: { ...current.publication, state: current.publication?.attempted ? 'uncertain' : 'pending', error: message } });
      }
    }, async () => { try { await this.gateway.initialize(); } catch (error) { initializationError = error; } }).then(() => { if (initializationError) throw initializationError; }).finally(() => { this.active = undefined; });
    return this.active;
  }
  start(intervalMs = 1000) {
    if (!this.stopped) return;
    this.stopped = false;
    const tick = async () => { try { await this.runOnce(); } catch { /* Durable intent is retried on the next tick. */ } finally { if (!this.stopped) this.timer = setTimeout(tick, intervalMs); } };
    void tick();
  }
  async stop() { this.stopped = true; clearTimeout(this.timer); await this.active; }
}
