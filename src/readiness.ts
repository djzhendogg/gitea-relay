import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Feature } from './domain.js';
export const roles = ['decomposer', 'architect', 'planner', 'implementer', 'reviewer'] as const;
export type Role = typeof roles[number];
export const digestImage = z.string().regex(/^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/);
const branch = z.string().min(1).max(255).regex(/^[A-Za-z0-9][A-Za-z0-9_./-]*$/).refine(v => !v.includes('..') && !v.endsWith('/') && !v.includes('//'));
const commands = z.array(z.string().trim().min(1).max(10000)).min(1).max(30);
export const repositoryConfiguration = z.object({ mainBranch: branch, image: digestImage, prepare: commands, test: commands, build: commands, services: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,40}$/)).max(8).refine(values => new Set(values).size === values.length, 'Duplicate services') }).strict();
export type RepositoryConfiguration = z.infer<typeof repositoryConfiguration>;
// PostgreSQL JSONB changes object key order; schema parsing gives a canonical field order.
const configurationHash = (configuration: RepositoryConfiguration) => createHash('sha256').update(JSON.stringify(repositoryConfiguration.parse(configuration))).digest('hex');
export interface ServicePolicy { image: string; environment: Record<string, string>; command: string[]; ready: string[] }
export interface ContainerPolicy { images: string[]; services: Record<string, ServicePolicy> }
export const containerPolicySchema = z.object({ images: z.array(digestImage), services: z.record(z.string().regex(/^[a-z][a-z0-9-]{0,40}$/), z.object({ image: digestImage, environment: z.record(z.string().regex(/^[A-Z_][A-Z0-9_]*$/), z.string().max(4096)), command: z.array(z.string().min(1)).min(1), ready: z.array(z.string().min(1)).min(1) }).strict()) }).strict();
export interface RepositorySnapshot { id: string; repository: string; revision: string; configuration: RepositoryConfiguration; configurationHash: string }
export interface ReadinessResult { validationId: string; repository: string; ready: boolean; reasons: string[]; snapshot?: RepositorySnapshot; checkedAt: string }
export interface ReadinessStore { saveReadiness(result: ReadinessResult): Promise<void>; completeReadiness(result: ReadinessResult): Promise<boolean>; getReadiness(repository: string): Promise<ReadinessResult | undefined> }
export interface SourceGateway { resolve(repository: string, branch: string): Promise<{ defaultBranch: string; revision: string }>; archive(repository: string, revision: string): Promise<Uint8Array> }
export interface Workspace { run(stage: 'prepare' | 'test' | 'build', commands: string[]): Promise<void>; close(): Promise<void> }
export interface ContainerRuntime { prepare(snapshot: RepositorySnapshot, archive: Uint8Array, services: Record<string, ServicePolicy>, role?: Role): Promise<Workspace> }
export class RepositoryReadiness {
  constructor(private store: ReadinessStore, private source: SourceGateway, private runtime: ContainerRuntime, private policy: ContainerPolicy) {}
  async check(repository: string, input: unknown): Promise<ReadinessResult> {
    const result: ReadinessResult = { validationId: randomUUID(), repository, ready: false, reasons: [], checkedAt: new Date().toISOString() };
    const parsed = repositoryConfiguration.safeParse(input);
    if (!parsed.success) result.reasons.push(...parsed.error.issues.map(issue => `Invalid configuration ${issue.path.join('.') || 'fields'}: ${issue.message}`));
    // Fail closed throughout validation, including a failed replacement of a previously valid config.
    await this.store.saveReadiness({ ...result, reasons: result.reasons.length ? result.reasons : ['Repository validation is in progress or was interrupted'] });
    if (!parsed.success) return result;
    const configuration = parsed.data;
    if (!this.policy.images.includes(configuration.image)) result.reasons.push('Container image is not approved by the administrator');
    for (const service of configuration.services) if (!this.policy.services[service]) result.reasons.push(`Required service ${service} is not approved by the administrator`);
    if (!result.reasons.length) {
      let workspace: Workspace | undefined;
      let stage = 'main branch';
      try {
        const resolved = await this.source.resolve(repository, configuration.mainBranch);
        if (resolved.defaultBranch !== configuration.mainBranch) throw new Error('Configured main branch differs from repository default branch');
        if (!/^[a-f0-9]{40}$/.test(resolved.revision)) throw new Error('Repository did not resolve to an immutable commit SHA');
        const snapshot: RepositorySnapshot = { id: randomUUID(), repository, revision: resolved.revision, configuration, configurationHash: configurationHash(configuration) };
        stage = 'source snapshot';
        const archive = await this.source.archive(repository, snapshot.revision);
        stage = 'container and required services';
        workspace = await this.runtime.prepare(snapshot, archive, this.servicePolicy(configuration));
        for (const commandStage of ['prepare', 'test', 'build'] as const) { stage = commandStage; await workspace.run(commandStage, configuration[commandStage]); }
        result.snapshot = snapshot;
        result.ready = true;
      } catch (error) {
        const detail = error instanceof Error && /^(Configured main branch differs|Repository did not resolve|Required service [a-z0-9-]+ is unavailable|(?:prepare|test|build) command \d+ failed|Repository source HTTP \d+|Docker operation failed|Docker daemon unavailable|Docker operation timed out)/.test(error.message) ? `: ${error.message}` : '';
        result.reasons.push(`Repository readiness failed at ${stage}${detail}`);
      }
      finally {
        if (workspace) try { await workspace.close(); } catch { result.ready = false; result.reasons.push('Container cleanup failed; operator intervention required'); }
      }
    }
    if (!await this.store.completeReadiness(result)) { result.ready = false; result.reasons.push('Readiness check superseded by a newer repository configuration'); }
    return result;
  }
  private servicePolicy(configuration: RepositoryConfiguration) { return Object.fromEntries(configuration.services.map(name => [name, this.policy.services[name]])); }
  async get(repository: string) { return this.store.getReadiness(repository); }
  async snapshot(repository: string) {
    const current = await this.store.getReadiness(repository);
    // Intake stays durable/idempotent while disconnected or blocked. Only role admission
    // authorizes execution; an unchecked feature has no executable source snapshot.
    return current?.ready ? current.snapshot : undefined;
  }
  async openRole(feature: Pick<Feature, 'repository' | 'readiness'>, role: Role): Promise<Workspace> {
    if (!roles.includes(role)) throw new Error('Invalid role');
    const current = await this.store.getReadiness(feature.repository);
    const snapshot = feature.readiness;
    if (!snapshot || !current?.ready || current.snapshot?.configurationHash !== snapshot.configurationHash || snapshot.repository !== feature.repository || !/^[a-f0-9]{40}$/.test(snapshot.revision)) throw new Error('Repository readiness required before starting a role');
    if (configurationHash(snapshot.configuration) !== snapshot.configurationHash) throw new Error('Repository readiness snapshot is invalid');
    if (!this.policy.images.includes(snapshot.configuration.image) || snapshot.configuration.services.some(s => !this.policy.services[s])) throw new Error('Repository readiness policy revoked');
    const workspace = await this.runtime.prepare(snapshot, await this.source.archive(snapshot.repository, snapshot.revision), this.servicePolicy(snapshot.configuration), role);
    try { await workspace.run('prepare', snapshot.configuration.prepare); return workspace; }
    catch (error) { await workspace.close(); throw error; }
  }
}
