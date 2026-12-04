import { z } from 'zod';
import { repositorySchema } from './domain.js';
import type { SourceGateway } from './readiness.js';
/** Trusted supervisor fetches bytes only. Tokens and remote URLs never enter worker Git config/env. */
export class GiteaRepositorySource implements SourceGateway {
  private base: URL;
  constructor(url: string, private repository: string, private credential: string) {
    this.base = new URL(url);
    if (this.base.username || this.base.password || this.base.search || this.base.hash || (this.base.protocol !== 'https:' && !(this.base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(this.base.hostname)))) throw new Error('Gitea source requires a trusted HTTPS origin');
    repositorySchema.parse(repository);
    this.base.pathname = `${this.base.pathname.replace(/\/$/, '')}/api/v1/repos/${repository.split('/').map(encodeURIComponent).join('/')}/`;
  }
  private async request(repository: string, path: string, limit: number) {
    if (repository !== this.repository) throw new Error('Repository is not configured');
    const response = await fetch(new URL(path, this.base), { headers: { Authorization: `token ${this.credential}` }, redirect: 'error', signal: AbortSignal.timeout(60000) });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`Repository source HTTP ${response.status}`); }
    const chunks: Uint8Array[] = []; let size = 0;
    if (!response.body) throw new Error('Repository source missing body');
    for await (const chunk of response.body) { size += chunk.length; if (size > limit) { throw new Error('Repository source size limit exceeded'); } chunks.push(chunk); }
    return Buffer.concat(chunks);
  }
  async resolve(repository: string, branch: string) {
    const metadata = JSON.parse((await this.request(repository, '', 1024 * 1024)).toString());
    const commit = JSON.parse((await this.request(repository, `branches/${encodeURIComponent(branch)}`, 1024 * 1024)).toString());
    return { defaultBranch: z.string().parse(metadata.default_branch), revision: z.string().regex(/^[a-f0-9]{40}$/).parse(commit.commit?.id) };
  }
  async archive(repository: string, revision: string) {
    if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Immutable source revision required');
    return this.request(repository, `archive/${revision}.tar.gz`, 100 * 1024 * 1024);
  }
}
