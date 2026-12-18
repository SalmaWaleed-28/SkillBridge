import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { postgresPlaceholders, PostgresDatabase } from '../src/db/postgres.js';
import { migratePostgres } from '../src/db/migrations.js';
import { configuredDatabaseUrl } from '../src/db/index.js';

assert.equal(postgresPlaceholders("SELECT '?', ?, \"?\" -- ?\n/* ? */ WHERE id=?"), "SELECT '?', $1, \"?\" -- ?\n/* ? */ WHERE id=$2");
console.log('PASS PostgreSQL placeholder conversion preserves quoted strings and comments');

const previousDatabaseUrl=process.env.SKILLBRIDGE_DATABASE_DATABASE_URL;
process.env.SKILLBRIDGE_DATABASE_DATABASE_URL='postgresql://integration-env-check.invalid/db';
assert.equal(configuredDatabaseUrl(),'postgresql://integration-env-check.invalid/db');
if(previousDatabaseUrl===undefined)delete process.env.SKILLBRIDGE_DATABASE_DATABASE_URL;else process.env.SKILLBRIDGE_DATABASE_DATABASE_URL=previousDatabaseUrl;
console.log('PASS Neon integration connection variable selects PostgreSQL');

const connectionString=process.env.PG_TEST_DATABASE_URL||process.env.DATABASE_URL||process.env.SKILLBRIDGE_DATABASE_DATABASE_URL||process.env.SKILLBRIDGE_DATABASE_URL||process.env.SKILLBRIDGE_PREVIEW_DATABASE_URL||process.env.SKILLBRIDGE_PRODUCTION_DATABASE_URL||process.env.SKILLBRIDGE_PROD_DATABASE_URL;
if (!connectionString) {
  console.log('SKIP Neon/PostgreSQL integration: set PG_TEST_DATABASE_URL to a disposable PostgreSQL database.');
  process.exit(0);
}

const { Pool } = pg;
const admin = new Pool({ connectionString, max: 1, ssl: { rejectUnauthorized: true } });
const schema = `sb_test_${randomUUID().replaceAll('-', '')}`;
let db;
try {
  await admin.query(`CREATE SCHEMA ${schema}`);
  process.env.PGOPTIONS = `-c search_path=${schema}`;
  db = new PostgresDatabase(connectionString);
  await migratePostgres(db);
  await db.prepare('INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,?)').run('Adapter Test','adapter@test.invalid','hash','student');
  const user = await db.prepare('SELECT id,email FROM users WHERE email=?').get('adapter@test.invalid');
  assert.ok(user.id > 0);
  console.log('PASS PostgreSQL schema migration and registration insert');
  await assert.rejects(db.transaction(async () => {
    await db.prepare('INSERT INTO profiles(user_id) VALUES(?)').run(user.id);
    throw new Error('rollback-check');
  }), /rollback-check/);
  assert.equal((await db.prepare('SELECT COUNT(*) count FROM profiles WHERE user_id=?').get(user.id)).count, 0);
  console.log('PASS PostgreSQL transaction rollback');
  await db.prepare('INSERT INTO profiles(user_id) VALUES(?)').run(user.id);
  await db.close();
  db = new PostgresDatabase(connectionString);
  assert.equal((await db.prepare('SELECT COUNT(*) count FROM profiles WHERE user_id=?').get(user.id)).count, 1);
  console.log('PASS PostgreSQL data persists across adapter restart');
  const results = await Promise.allSettled(Array.from({length: 8}, () => db.prepare('INSERT INTO sessions(token_hash,user_id,last_seen) VALUES(?,?,?)').run(randomUUID(),user.id,Date.now())));
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 8);
  console.log('PASS PostgreSQL pooled concurrent writes');
} finally {
  if (db) await db.close();
  if (schema) await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin.end();
}
