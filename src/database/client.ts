import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { z } from 'zod';
import * as schema from './schema.js';

export function connectDatabase(url: string) {
  if (!z.url({ protocol: /^postgres(ql)?$/ }).safeParse(url).success) {
    throw new Error('Некорректный DATABASE_URL');
  }
  const pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 3000, query_timeout: 3000 });
  pool.on('error', () => console.error('Потеряно соединение с PostgreSQL'));
  return { pool, db: drizzle(pool, { schema }) };
}
