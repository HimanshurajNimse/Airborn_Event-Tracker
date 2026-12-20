import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

class LocalD1PreparedStatement {
  private boundValues: unknown[] = [];

  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly sql: string,
  ) {}

  bind(...values: unknown[]): LocalD1PreparedStatement {
    const clone = new LocalD1PreparedStatement(this.sqlite, this.sql);
    clone.boundValues = values.map((v) => (v === undefined ? null : v));
    return clone;
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.sqlite.prepare(this.sql);
    const row = stmt.get(...(this.boundValues as Array<string | number | bigint | Uint8Array | null>)) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    if (colName) return (row[colName] as T) ?? null;
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const start = performance.now();
    const stmt = this.sqlite.prepare(this.sql);
    const trimmed = this.sql.trim().toUpperCase();
    const isRead = trimmed.startsWith('SELECT') || trimmed.startsWith('WITH') || trimmed.startsWith('PRAGMA');

    if (isRead) {
      const results = stmt.all(...(this.boundValues as Array<string | number | bigint | Uint8Array | null>)) as T[];
      return {
        results,
        success: true,
        meta: {
          duration: performance.now() - start,
          size_after: 0,
          rows_read: Math.max(1, results.length),
          rows_written: 0,
          last_row_id: 0,
          changed_db: false,
          changes: 0,
        },
      };
    }

    const info = stmt.run(...(this.boundValues as Array<string | number | bigint | Uint8Array | null>));
    const changes = Number(info.changes ?? 0);
    return {
      results: [],
      success: true,
      meta: {
        duration: performance.now() - start,
        size_after: 0,
        rows_read: 1,
        rows_written: Math.max(1, changes),
        last_row_id: Number(info.lastInsertRowid ?? 0),
        changed_db: changes > 0,
        changes,
      },
    };
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.all<T>();
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    const res = await this.all<Record<string, unknown>>();
    return (res.results ?? []).map((r) => Object.values(r) as unknown as T);
  }
}

export function createTestD1Database(options: { seed?: boolean } = { seed: true }): D1Database {
  const sqlite = new DatabaseSync(':memory:');
  const migrationSql = readFileSync(resolve(__dirname, '../migrations/0001_initial_schema.sql'), 'utf-8');
  sqlite.exec(migrationSql);

  if (options.seed !== false) {
    const seedSql = readFileSync(resolve(__dirname, './fixtures/test-seed.sql'), 'utf-8');
    sqlite.exec(seedSql);
  }

  const db = {
    prepare(query: string) {
      return new LocalD1PreparedStatement(sqlite, query) as unknown as D1PreparedStatement;
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const out: D1Result<T>[] = [];
      sqlite.exec('BEGIN');
      try {
        for (const s of statements) {
          out.push(await (s as unknown as LocalD1PreparedStatement).all<T>());
        }
        sqlite.exec('COMMIT');
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
      return out;
    },
    async exec(query: string): Promise<D1ExecResult> {
      const start = performance.now();
      sqlite.exec(query);
      return { count: 1, duration: performance.now() - start };
    },
    async dump(): Promise<ArrayBuffer> {
      return new ArrayBuffer(0);
    },
    withSession() {
      return db as unknown as D1DatabaseSession;
    },
  };

  return db as unknown as D1Database;
}
