import { PostgresDatabase } from './postgres.js';

export function configuredDatabaseUrl() {
  return process.env.DATABASE_URL
    || process.env.SKILLBRIDGE_DATABASE_DATABASE_URL
    || process.env.SKILLBRIDGE_DATABASE_URL
    || process.env.SKILLBRIDGE_PREVIEW_DATABASE_URL
    || process.env.SKILLBRIDGE_PRODUCTION_DATABASE_URL
    || process.env.SKILLBRIDGE_PROD_DATABASE_URL
    || '';
}

export async function createDatabase() {
  const connectionString=configuredDatabaseUrl();
  if (connectionString) return new PostgresDatabase(connectionString);
  const { SqliteDatabase } = await import('./sqlite.js');
  return new SqliteDatabase(process.env.DATABASE_PATH || './data/skillbridge.sqlite');
}
