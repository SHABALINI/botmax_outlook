import { recalculateCategories } from './message-categories.js';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { connectDatabase } from './client.js';

const url = process.argv.includes('--test-db') ? process.env.TEST_DATABASE_URL : process.env.DATABASE_URL;
const { db, pool } = connectDatabase(url ?? '');
try {
  await migrate(db, { migrationsFolder: 'drizzle' });
  console.log('Пересчитано категорий:', await recalculateCategories(db));
  console.log('Миграции PostgreSQL применены');
} catch (error) {
  console.error('Ошибка миграции PostgreSQL', error instanceof Error ? error.name : '');
  process.exitCode = 1;
} finally {
  await pool.end();
}
