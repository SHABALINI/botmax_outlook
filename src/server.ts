import { configSchema } from './auth/oauth.js';
import { mailStore } from './database/mail.js';
import { mailRouter } from './routes/mail.js';
import { z } from 'zod';
import { createMiniApp, miniConfig } from './mini-app.js';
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
const servers = [server];
if (process.env.MAX_MINI_ORIGIN) {
  const mini = miniConfig.safeParse(process.env);
  const demo = config.success && config.data.PUBLIC_BASE_URL;
  if (database && config.success && mini.success && (!demo || mini.data.MAX_MINI_ORIGIN !== new URL(demo).origin)) {
    const api = createMiniApp(database.db, config.data, mini.data);
    const listener = api.listen(3002, '127.0.0.1', error => {
      if (error) console.error('Порт API Mini App недоступен.');
      else console.log('API Mini App слушает loopback на порту 3002.');
    });
    servers.push(listener);
  } else {
    console.warn('API Mini App выключен. Проверьте отдельный HTTPS origin, секрет прокси, MAX и настройки Gmail.');
  }
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await Promise.all(servers.map(s => new Promise<void>(resolve => s.close(() => resolve()))));
    await database?.pool.end();
  });
}
