import { resolve } from 'node:path';
import { SqliteDatabase } from '../src/db/sqlite.js';
import { PostgresDatabase } from '../src/db/postgres.js';
import { migratePostgres } from '../src/db/migrations.js';

const source = new SqliteDatabase(resolve(process.env.DATABASE_PATH || './data/skillbridge.sqlite'));
const target = new PostgresDatabase();
const order = ['users','skills','roles','profiles','sessions','synonyms','role_skills','resources','targets','user_skills','analyses','activities','completions','consents','cv_candidates','password_reset_tokens'];
try {
  await migratePostgres(target);
  const users = await source.prepare('SELECT COUNT(*) count FROM users').get();
  const localCvPaths = await source.prepare("SELECT COUNT(*) count FROM profiles WHERE cv_path IS NOT NULL AND cv_path != ''").get();
  if (Number(localCvPaths.count) > 0) throw new Error('SQLite profiles contain CV files. Move those files to the private Blob store before importing this database.');
  const existing = await target.prepare('SELECT COUNT(*) count FROM users').get();
  if (Number(existing.count) > 0) throw new Error('Target PostgreSQL already contains users; import is restricted to an empty target to prevent overwriting data.');
  for (const table of order) {
    const rows = await target.prepare(`SELECT COUNT(*) count FROM ${table}`).get();
    if (Number(rows.count) > 0) throw new Error(`Target PostgreSQL table ${table} is not empty; import is restricted to an empty target.`);
  }
  const tables = new Set((await source.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).map(x => x.name));
  const counts = {};
  await target.transaction(async () => {
    for (const table of order) {
      if (!tables.has(table)) continue;
      const rows = await source.prepare(`SELECT * FROM ${table}`).all();
      counts[table] = rows.length;
      for (const row of rows) {
        const columns = Object.keys(row);
        const marks = columns.map(() => '?').join(',');
        await target.prepare(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${marks})`).run(...columns.map(c => row[c]));
      }
    }
    for (const table of ['users','skills','roles','synonyms','resources','analyses','activities','completions','cv_candidates']) {
      if (!tables.has(table)) continue;
      const id = (await target.prepare(`SELECT COALESCE(MAX(id),0) max_id FROM ${table}`).get()).max_id;
      await target.exec(`SELECT setval(pg_get_serial_sequence('${table}','id'), GREATEST(${Number(id)},1), ${Number(id) > 0})`);
    }
  });
  for (const table of order) {
    if (!tables.has(table)) continue;
    const sourceCount = Number((await source.prepare(`SELECT COUNT(*) count FROM ${table}`).get()).count);
    const targetCount = Number((await target.prepare(`SELECT COUNT(*) count FROM ${table}`).get()).count);
    if (sourceCount !== targetCount) throw new Error(`Imported ${table} count mismatch: SQLite ${sourceCount}, PostgreSQL ${targetCount}.`);
  }
  const check = await target.prepare('SELECT COUNT(*) count FROM users').get();
  if (Number(check.count) !== Number(users.count)) throw new Error('Imported user count does not match the SQLite source.');
  console.log(`SQLite import completed. PostgreSQL users: ${check.count}. Row counts: ${JSON.stringify(counts)}`);
} finally {
  await source.close();
  await target.close();
}
