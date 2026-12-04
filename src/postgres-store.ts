import pg from 'pg';
import type { ControlCommand, Feature } from './domain.js';
import type { FeatureStore } from './store.js';
import { migrations } from './migrations.js';
import type { ReadinessResult } from './readiness.js';
export class PostgresStore implements FeatureStore {
  private constructor(private pool: pg.Pool) {}
  static async open(connectionString: string, { schema = 'public' }: { schema?: string } = {}) {
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new Error('Invalid database schema');
    const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}`, max: 10 });
    const store = new PostgresStore(pool);
    try {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`gitea-relay:migrate:${schema}`]);
        await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
        await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
        for (const migration of migrations) {
          const applied = await client.query('SELECT version FROM schema_migrations WHERE version=$1', [migration.version]);
          if (applied.rowCount) continue;
          await client.query(migration.sql);
          await client.query('INSERT INTO schema_migrations(version) VALUES ($1)', [migration.version]);
        }
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
      return store;
    } catch (error) { await pool.end(); throw error; }
  }
  async accept(feature: Feature, command: ControlCommand): Promise<Feature> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Serialize retries on one command, including across server processes. Different commands proceed independently.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify([command.repository, command.id])]);
      const prior = await client.query('SELECT payload_hash, feature_id FROM control_commands WHERE repository=$1 AND command_id=$2', [command.repository, command.id]);
      let result: Feature;
      if (prior.rowCount) {
        if (prior.rows[0].payload_hash !== command.payloadHash) throw new Error('Command conflict');
        const existing = await client.query('SELECT snapshot FROM features WHERE id=$1', [prior.rows[0].feature_id]);
        result = existing.rows[0].snapshot;
      } else {
        await client.query('INSERT INTO features(id, repository, revision, snapshot, created_at) VALUES($1,$2,$3,$4,$5)', [feature.id, feature.repository, feature.revision, feature, feature.createdAt]);
        await client.query('INSERT INTO control_commands(repository,command_id,kind,actor,payload_hash,feature_id,accepted_at) VALUES($1,$2,$3,$4,$5,$6,$7)', [command.repository, command.id, command.kind, command.actor, command.payloadHash, feature.id, command.acceptedAt]);
        result = feature;
      }
      await client.query('COMMIT'); return result;
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  async publishPending(publish: (feature: Feature, save: (feature: Feature) => Promise<void>) => Promise<void>, initialize?: () => Promise<void>) {
    const client = await this.pool.connect();
    let locked = false;
    try {
      const lock = await client.query("SELECT pg_try_advisory_lock(hashtextextended(current_schema() || ':publication', 0)) AS locked");
      locked = lock.rows[0].locked;
      if (!locked) return;
      await initialize?.();
      const pending = await client.query("SELECT snapshot FROM features WHERE snapshot->'publication'->>'state' IS DISTINCT FROM 'published' ORDER BY created_at, id");
      for (const row of pending.rows) await publish(row.snapshot, async feature => {
        // Autocommit every intent/result while retaining the session lock across network calls.
        // A killed worker releases its lock but never rolls back the durable attempted flag.
        const result = await client.query('UPDATE features SET revision=$2, snapshot=$3 WHERE id=$1', [feature.id, feature.revision, feature]);
        if (result.rowCount !== 1) throw new Error('Feature disappeared during publication');
      });
    } finally {
      if (locked) { try { await client.query("SELECT pg_advisory_unlock(hashtextextended(current_schema() || ':publication', 0))"); } catch (error) { client.release(true); throw error; } }
      client.release();
    }
  }
  async get(id: string): Promise<Feature | undefined> {
    const result = await this.pool.query('SELECT snapshot FROM features WHERE id=$1', [id]);
    return result.rows[0]?.snapshot;
  }
  async close() { await this.pool.end(); }
  async saveReadiness(result: ReadinessResult) {
    await this.pool.query('INSERT INTO repository_readiness(repository,snapshot) VALUES($1,$2) ON CONFLICT(repository) DO UPDATE SET snapshot=EXCLUDED.snapshot', [result.repository, result]);
  }
  async getReadiness(repository: string): Promise<ReadinessResult | undefined> {
    return (await this.pool.query('SELECT snapshot FROM repository_readiness WHERE repository=$1', [repository])).rows[0]?.snapshot;
  }
  async completeReadiness(result: ReadinessResult) {
    return (await this.pool.query("UPDATE repository_readiness SET snapshot=$2 WHERE repository=$1 AND snapshot->>'validationId'=$3", [result.repository, result, result.validationId])).rowCount === 1;
  }
}
