import type { ControlCommand, Feature } from './domain.js';
export interface FeatureStore {
  accept(feature: Feature, command: ControlCommand): Promise<Feature>;
  publishPending(publish: (feature: Feature, save: (feature: Feature) => Promise<void>) => Promise<void>, initialize?: () => Promise<void>): Promise<void>;
  get(id: string): Promise<Feature | undefined>;
}
