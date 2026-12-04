import { spawn } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { digestImage, roles, type ContainerRuntime, type RepositorySnapshot, type Role, type ServicePolicy, type Workspace } from './readiness.js';

/** Docker is the sole subprocess executable. Repository strings are never evaluated by a host shell. */
async function docker(args: string[], input?: Uint8Array, timeout = 120000): Promise<string> {
  return new Promise((resolve, reject) => {
    const process = spawn('docker', args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[] = []; let bytes = 0; let done = false;
    const finish = (error?: Error, output = '') => { if (done) return; done = true; clearTimeout(timer); error ? reject(error) : resolve(output); };
    const timer = setTimeout(() => { process.kill(); finish(new Error('Docker operation timed out')); }, timeout);
    process.on('error', () => finish(new Error('Docker daemon unavailable')));
    process.stdout.on('data', chunk => { bytes += chunk.length; if (bytes <= 1024 * 1024) chunks.push(chunk); });
    // Workload output can contain secrets. Drain it but never expose it in public errors/logs.
    process.stderr.resume(); process.stdin.on('error', () => {});
    process.on('close', code => finish(code === 0 ? undefined : new Error(`Docker operation failed (exit ${code})`), Buffer.concat(chunks).toString().trim()));
    process.stdin.end(input);
  });
}
const security = ['--cap-drop=ALL', '--security-opt=no-new-privileges', '--read-only', '--memory=1g', '--cpus=1', '--pids-limit=256'];
export class DockerRuntime implements ContainerRuntime {
  async prepare(snapshot: RepositorySnapshot, archive: Uint8Array, services: Record<string, ServicePolicy>, role?: Role): Promise<Workspace> {
    digestImage.parse(snapshot.configuration.image);
    if (role && !roles.includes(role)) throw new Error('Invalid role');
    const id = `relay-${randomUUID()}`;
    const volume = `${id}-source`, network = `${id}-network`;
    const containers: string[] = []; let volumeCreated = false, networkCreated = false;
    let closed = false;
    const cleanup = async () => {
      if (closed) return;
      const failures: unknown[] = [];
      for (const container of [...containers].reverse()) try { await docker(['rm', '-f', '-v', container]); } catch (e) { failures.push(e); }
      if (networkCreated) try { await docker(['network', 'rm', network]); } catch (e) { failures.push(e); }
      if (volumeCreated) try { await docker(['volume', 'rm', volume]); } catch (e) { failures.push(e); }
      if (failures.length) throw new Error('Docker cleanup failed');
      closed = true;
    };
    try {
      await docker(['volume', 'create', '--label=gitea-relay=workspace', volume]); volumeCreated = true;
      await docker(['network', 'create', '--internal', '--label=gitea-relay=workspace', network]); networkCreated = true;
      // Only a fixed trusted ownership command runs as root; source is not installed yet.
      await docker(['run', '--rm', ...security, '--user=0:0', '--cap-add=CHOWN', '--network=none', '--mount', `type=volume,source=${volume},target=/workspace`, '--entrypoint=sh', snapshot.configuration.image, '-c', 'chown 1000:1000 /workspace']);
      for (const [name, service] of Object.entries(services)) {
        digestImage.parse(service.image);
        if (!/^[a-z][a-z0-9-]{0,40}$/.test(name)) throw new Error('Invalid service alias');
        const container = `${id}-${name}`; containers.push(container);
        await docker(['create', '--name', container, '--label=gitea-relay=service', ...security, '--user=1000:1000', '--network', network, '--network-alias', name, '--tmpfs=/tmp:rw,noexec,nosuid,size=64m', ...Object.entries(service.environment).flatMap(([key, value]) => ['--env', `${key}=${value}`]), '--entrypoint', service.command[0], service.image, ...service.command.slice(1)]);
        await docker(['start', container]);
        let healthy = false;
        for (let attempt = 0; attempt < 20; attempt++) {
          try { await docker(['exec', container, ...service.ready], undefined, 5000); healthy = true; break; } catch { await new Promise(resolve => setTimeout(resolve, 250)); }
        }
        if (!healthy) throw new Error(`Required service ${name} is unavailable`);
      }
      containers.push(id);
      const password = randomBytes(32).toString('hex');
      await docker(['create', '--name', id, '--label=gitea-relay=worker', `--label=gitea-relay.role=${role || 'readiness'}`, `--label=gitea-relay.revision=${snapshot.revision}`, ...security,
        '--user=1000:1000', '--network', network, '--mount', `type=volume,source=${volume},target=/workspace`, '--tmpfs=/tmp:rw,nosuid,size=256m',
        '--env=HOME=/tmp/home', '--env=XDG_CONFIG_HOME=/tmp/config', '--env=XDG_DATA_HOME=/tmp/data', '--env=XDG_CACHE_HOME=/tmp/cache', '--env=OPENCODE_DISABLE_PROJECT_CONFIG=true', '--env=OPENCODE_SERVER_USERNAME=opencode', `--env=OPENCODE_SERVER_PASSWORD=${password}`,
        '--entrypoint=sh', snapshot.configuration.image, '-c', 'mkdir -p /tmp/home /tmp/config /tmp/data /tmp/cache; exec sleep infinity']);
      await docker(['start', id]);
      // Archive extraction happens only inside the container; no host filesystem staging or bind paths.
      await docker(['exec', '-i', id, 'tar', '-xzf', '-', '--strip-components=1', '-C', '/workspace'], archive);
      return {
        async run(stage, commands) {
          if (closed) throw new Error('Workspace is closed');
          for (let index = 0; index < commands.length; index++) {
            try { await docker(['exec', '--workdir=/workspace', id, 'sh', '-lc', commands[index]], undefined, 300000); }
            catch { throw new Error(`${stage} command ${index + 1} failed or timed out`); }
          }
        },
        close: cleanup,
      };
    } catch (error) { await cleanup(); throw error; }
  }
}
