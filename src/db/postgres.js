import pg from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';

const { Pool, types } = pg;
types.setTypeParser(20, (value) => Number(value));
types.setTypeParser(1700, (value) => Number(value));

// Convert SQLite's positional marker syntax while leaving quoted literals and comments intact.
export function postgresPlaceholders(sql) {
  let output = '';
  let index = 0;
  let state = 'plain';
  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    const next = sql[i + 1];
    if (state === 'single') {
      output += char;
      if (char === "'" && next === "'") { output += next; i++; }
      else if (char === "'") state = 'plain';
      continue;
    }
    if (state === 'double') {
      output += char;
      if (char === '"' && next === '"') { output += next; i++; }
      else if (char === '"') state = 'plain';
      continue;
    }
    if (state === 'line-comment') {
      output += char;
      if (char === '\n') state = 'plain';
      continue;
    }
    if (state === 'block-comment') {
      output += char;
      if (char === '*' && next === '/') { output += next; i++; state = 'plain'; }
      continue;
    }
    if (char === "'") { output += char; state = 'single'; continue; }
    if (char === '"') { output += char; state = 'double'; continue; }
    if (char === '-' && next === '-') { output += char + next; i++; state = 'line-comment'; continue; }
    if (char === '/' && next === '*') { output += char + next; i++; state = 'block-comment'; continue; }
    if (char === '?') { output += `$${++index}`; continue; }
    output += char;
  }
  return output;
}

export class PostgresDatabase {
  constructor(connectionString = process.env.DATABASE_URL || process.env.SKILLBRIDGE_DATABASE_DATABASE_URL || process.env.SKILLBRIDGE_DATABASE_URL || process.env.SKILLBRIDGE_PREVIEW_DATABASE_URL || process.env.SKILLBRIDGE_PRODUCTION_DATABASE_URL || process.env.SKILLBRIDGE_PROD_DATABASE_URL) {
    if (!connectionString) throw new Error('DATABASE_URL is required for the PostgreSQL adapter.');
    this.pool = new Pool({
      connectionString,
      max: Number(process.env.PG_POOL_MAX || 5),
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      allowExitOnIdle: true,
      ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: true },
    });
    this.context = new AsyncLocalStorage();
    this.dialect = 'postgres';
  }

  async #query(sql, params) {
    const client = this.context.getStore();
    if (client) return client.query(postgresPlaceholders(sql), params);
    return this.pool.query(postgresPlaceholders(sql), params);
  }

  prepare(sql) {
    return {
      get: async (...params) => (await this.#query(sql, params)).rows[0],
      all: async (...params) => (await this.#query(sql, params)).rows,
      run: async (...params) => {
        const result = await this.#query(sql, params);
        return { changes: result.rowCount, lastInsertRowid: result.rows[0]?.id };
      },
    };
  }

  async exec(sql) {
    const client = this.context.getStore();
    if (client) return client.query(sql);
    return this.pool.query(sql);
  }

  async transaction(callback) {
    if (this.context.getStore()) return callback();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.context.run(client, callback);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { /* preserve the original error */ }
      throw error;
    } finally {
      client.release();
    }
  }

  async close() { await this.pool.end(); }
}
