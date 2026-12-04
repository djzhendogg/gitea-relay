import { z } from 'zod';
import type { RepositorySnapshot } from './readiness.js';
export const repositorySchema = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).max(255).refine(value => value.split('/').every(part => part !== '.' && part !== '..'), 'Invalid repository');
export const startSchema = z.object({ credential: z.string().min(1).max(4096), commandId: z.string().min(1).max(128), repository: repositorySchema, description: z.string().trim().min(1).max(50000), profile: z.string().min(1).max(128).default('default') }).strict();
export type StartRequest = z.infer<typeof startSchema>;
export interface Principal { id: string; login: string; canWrite: boolean }
export interface Feature { schemaVersion: 1; revision: number; id: string; repository: string; description: string; profile: string; status: 'queued'; createdBy: { id: string; login: string }; createdAt: string; readiness?: RepositorySnapshot; publication?: { state: 'published' | 'pending' | 'uncertain'; attempted?: boolean; issue?: { id: number; number: number; url: string }; projectId?: number; columnId?: number; error?: string } }
export interface ControlCommand { id: string; repository: string; kind: 'start_feature'; actor: Feature['createdBy']; payloadHash: string; featureId: string; acceptedAt: string }
export interface IdentityGateway { verify(credential: string, repository: string): Promise<Principal> }
