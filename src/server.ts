import { configSchema } from './auth/oauth.js';
import { mailStore } from './database/mail.js';
import { mailRouter } from './routes/mail.js';
import { z } from 'zod';
import { createApp } from './app.js';
import { connectDatabase } from './database/client.js';

const port = z.coerce.number().int().min(1).max(65535).parse(process.env.PORT || 3000);
const database = process.env.DATABASE_URL ? connectDatabase(process.env.DATABASE_URL) : undefined;
const config = configSchema.safeParse(process.env);
if (!config.success) console.warn("Почта отключена. Проверьте", config.error.issues.map(i => i.path.join(".")).join(", "));
const mail = database && config.success ? mailRouter(mailStore(database.db), config.data) : undefined;
const app = createApp(database && (() => database.pool.query("SELECT 1")), mail);
const server = app.listen(port, '127.0.0.1', () => {
  console.log(`http://localhost:${port}`);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => void database?.pool.end()));
}
