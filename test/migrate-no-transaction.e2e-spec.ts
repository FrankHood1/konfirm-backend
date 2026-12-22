import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { applyMigrationSql, isNonTransactional, up } from '../db/migrate';

// Regression for CREATE INDEX CONCURRENTLY: Postgres rejects it inside a
// transaction block, so it only works through the runner's `-- no-transaction`
// path. Runs against the real test database, not a mock.
describe('migration runner non-transactional path (e2e)', () => {
  const db = new Pool({ connectionString: process.env.DATABASE_URL });
  const table = 'migrate_concurrent_probe';
  const tracking = 'migrate_concurrent_probe_tracking';

  beforeAll(async () => {
    await db.query(`DROP TABLE IF EXISTS ${table}, ${tracking}`);
    await db.query(`CREATE TABLE ${table} (id SERIAL PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await db.query(`CREATE TABLE ${tracking} (name TEXT PRIMARY KEY)`);
  });

  afterAll(async () => {
    await db.query(`DROP TABLE IF EXISTS ${table}, ${tracking}`);
    await db.end();
  });

  it('detects the marker only on the first line', () => {
    expect(isNonTransactional('-- no-transaction\nCREATE INDEX CONCURRENTLY x ON y (z);')).toBe(true);
    expect(isNonTransactional('CREATE TABLE t ();\n-- no-transaction')).toBe(false);
    expect(isNonTransactional('-- no-transactional\nSELECT 1;')).toBe(false);
  });

  it('applies CREATE INDEX CONCURRENTLY and records it', async () => {
    const sql = `-- no-transaction\nCREATE INDEX CONCURRENTLY IF NOT EXISTS ${table}_created_at_idx ON ${table} (created_at);`;
    await applyMigrationSql(db, sql, `INSERT INTO ${tracking} (name) VALUES ($1)`, ['999_probe']);

    const idx = await db.query(`SELECT indisvalid FROM pg_index WHERE indexrelid = '${table}_created_at_idx'::regclass`);
    expect(idx.rows[0].indisvalid).toBe(true);
    const tracked = await db.query(`SELECT name FROM ${tracking}`);
    expect(tracked.rows.map((r) => r.name)).toEqual(['999_probe']);
  });

  it('still rejects CONCURRENTLY without the marker (transactional path)', async () => {
    const sql = `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${table}_id_idx ON ${table} (id);`;
    await expect(applyMigrationSql(db, sql, `INSERT INTO ${tracking} (name) VALUES ($1)`, ['998_probe'])).rejects.toThrow(
      /cannot run inside a transaction block/,
    );
    const tracked = await db.query(`SELECT name FROM ${tracking} WHERE name = '998_probe'`);
    expect(tracked.rowCount).toBe(0);
  });
});

// Regression for the silent-drift bug class: an already-applied migration file
// whose content changed must make `up` fail loudly instead of being ignored.
describe('migration runner checksum guard (e2e)', () => {
  // Isolated from the shared test DB: a probe schema holds its own
  // schema_migrations, and the migrations come from a throwaway directory.
  // The real schema_migrations table (already fully migrated by CI) is never touched.
  const admin = new Pool({ connectionString: process.env.DATABASE_URL });
  const schema = 'migrate_checksum_probe';
  const dir = mkdtempSync(join(tmpdir(), 'migrate-checksum-'));
  let db: Pool;

  beforeAll(async () => {
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.query(`CREATE SCHEMA ${schema}`);
    db = new Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema}` });
    writeFileSync(join(dir, '001_probe.up.sql'), `CREATE TABLE probe (id INT);`);
    writeFileSync(join(dir, '001_probe.down.sql'), `DROP TABLE probe;`);
  });

  afterAll(async () => {
    await db.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
    rmSync(dir, { recursive: true, force: true });
  });

  it('records a checksum and rejects an edited already-applied migration', async () => {
    await up(db, dir);
    const applied = await db.query(`SELECT checksum FROM schema_migrations WHERE name = '001_probe'`);
    expect(applied.rows[0].checksum).toMatch(/^[0-9a-f]{64}$/);

    // Simulate the file having been edited after it was applied.
    await db.query(`UPDATE schema_migrations SET checksum = $1 WHERE name = '001_probe'`, ['0'.repeat(64)]);

    await expect(up(db, dir)).rejects.toThrow(/checksum mismatch/);
    // Nothing new was applied.
    const count = await db.query('SELECT COUNT(*)::int AS n FROM schema_migrations');
    expect(count.rows[0].n).toBe(1);
  });
});
