import type { ControlCommand, Feature } from './domain.js';
export interface FeatureStore {
  accept(feature: Feature, command: ControlCommand): Promise<Feature>;
  get(id: string): Promise<Feature | undefined>;
}
