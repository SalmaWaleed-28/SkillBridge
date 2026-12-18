import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';

function createMutex() {
  let tail = Promise.resolve();
  return async function lock() {
    let release;
    const next = new Promise((resolve) => { release = resolve; });
    const previous = tail;
    tail = next;
    await previous;
    return release;
  };
}

export class SqliteDatabase {
  constructor(filename = process.env.DATABASE_PATH || './data/skillbridge.sqlite') {
    this.filename = resolve(filename);
    mkdirSync(dirname(this.filename), { recursive: true });
    this.connection = new DatabaseSync(this.filename);
    this.connection.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.context = new AsyncLocalStorage();
    this.lock = createMutex();
    this.dialect = 'sqlite';
  }

  async #withConnection(fn) {
    const transaction = this.context.getStore();
    if (transaction) return fn(transaction);
    const unlock = await this.lock();
    try { return fn(this.connection); } finally { unlock(); }
  }

  prepare(sql) {
    return {
      get: (...params) => this.#withConnection((connection) => connection.prepare(sql).get(...params)),
      all: (...params) => this.#withConnection((connection) => connection.prepare(sql).all(...params)),
      run: (...params) => this.#withConnection((connection) => connection.prepare(sql).run(...params)),
    };
  }

  async exec(sql) {
    return this.#withConnection((connection) => connection.exec(sql));
  }

  async transaction(callback) {
    if (this.context.getStore()) return callback();
    const unlock = await this.lock();
    this.connection.exec('BEGIN IMMEDIATE');
    try {
      const result = await this.context.run(this.connection, callback);
      this.connection.exec('COMMIT');
      return result;
    } catch (error) {
      try { this.connection.exec('ROLLBACK'); } catch { /* preserve the original error */ }
      throw error;
    } finally {
      unlock();
    }
  }

  async close() { this.connection.close(); }
}
