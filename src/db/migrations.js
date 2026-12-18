import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));

export async function migratePostgres(db) {
  if (db.dialect !== 'postgres') throw new Error('PostgreSQL migrations require the PostgreSQL adapter.');
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT ((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::text)
  )`);
  const directory = resolve(root, 'migrations/postgres');
  const files = (await readdir(directory)).filter((name) => /^\d+_[a-z0-9_]+\.sql$/.test(name)).sort();
  for (const filename of files) {
    const version = filename.slice(0, filename.indexOf('_'));
    const sql = await readFile(resolve(directory, filename), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    await db.transaction(async () => {
      await db.exec("SELECT pg_advisory_xact_lock(hashtext('skillbridge:migrations'))");
      const applied = await db.prepare('SELECT checksum FROM schema_migrations WHERE version=?').get(version);
      if (applied) {
        if (applied.checksum !== checksum) throw new Error(`Applied PostgreSQL migration ${filename} has changed; add a new migration instead.`);
        return;
      }
      await db.exec(sql);
      await db.prepare('INSERT INTO schema_migrations(version,checksum) VALUES(?,?)').run(version, checksum);
    });
  }
}
