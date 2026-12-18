import { db, seedProductionCatalog } from '../server.js';
import { migratePostgres } from '../src/db/migrations.js';

try {
  await migratePostgres(db);
  await seedProductionCatalog();
  console.log('PostgreSQL schema and SkillBridge catalog are up to date.');
} finally {
  await db.close();
}
