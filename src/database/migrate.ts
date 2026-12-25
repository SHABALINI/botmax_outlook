import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { connectDatabase } from './client.js';

const { db, pool } = connectDatabase(process.env.DATABASE_URL ?? '');
try {
  await migrate(db, { migrationsFolder: 'drizzle' });
  console.log('Миграции PostgreSQL применены');
} catch (error) {
  console.error('Ошибка миграции PostgreSQL', error instanceof Error ? error.name : '');
  process.exitCode = 1;
} finally {
  await pool.end();
}
