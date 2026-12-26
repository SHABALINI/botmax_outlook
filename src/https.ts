import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { configuredMini } from './auth/mini-config.js';
import { configSchema } from './auth/oauth.js';
import { connectDatabase } from './database/client.js';
import { checkMini } from './https-check.js';
import { createMiniApp } from './mini-app.js';

const port = 3003;

export function registeredOrigin(line: string) {
  // Не ищем URL в баннерах, сообщениях о нагрузке или журналах запросов.
  try {
    const event = JSON.parse(line);
    if (event?.type === 'run.localhost.tunnel.registered' && typeof event.subject === 'string' &&
        /^[a-z0-9-]{1,63}\.(?:app\.)?lhr\.life$/.test(event.subject)) return 'https://' + event.subject;
  } catch { /* Служебный вывод OpenSSH. */ }
}

export function prepareRequest(req: IncomingMessage, host: string, secret: string) {
  const h = req.headers;
  // localhost.run добавляет значения к уже присланным. Цепочки и дубли запрещены.
  if (req.socket.remoteAddress !== '127.0.0.1' || req.headersDistinct.host?.length !== 1 ||
      h.host !== host || h['x-forwarded-host'] !== host || h['x-forwarded-proto'] !== 'https' ||
      typeof h['x-forwarded-for'] !== 'string' || !isIP(h['x-forwarded-for']) ||
      req.headersDistinct.forwarded?.length !== 1 || h.forwarded?.includes(',') ||
      h['x-mini-proxy'] !== undefined) return false;
  delete h.forwarded;
  h['x-mini-proxy'] = secret;
  delete h['x-forwarded-host'];
  return true;
}

async function run() {
  const config = configSchema.parse(process.env);
  if (!process.env.MAX_BOT_TOKEN?.trim() || process.env.MAX_MINI_ORIGIN) {
    console.error('Для временного HTTPS нужен MAX_BOT_TOKEN и пустой MAX_MINI_ORIGIN.');
    process.exitCode = 1;
    return;
  }
  const { db, pool } = connectDatabase(config.DATABASE_URL);
  const secret = randomBytes(32).toString('hex');
  let app: ReturnType<typeof createMiniApp> | undefined;
  let origin = '';
  let ready = false;
  const server = createServer({ requestTimeout: 30000, headersTimeout: 15000 }, (req, res) => {
    // Заголовки SSH-провайдера нужны для каждого запроса, включая ресурсы и API.
    res.setHeader("Connection", "close");
    if (!app || !prepareRequest(req, origin.slice(8), secret)) {
      res.writeHead(404, { 'Cache-Control': 'no-store' }).end();
      return;
    }
    // Не выводим URL, заголовки, данные запуска и содержимое писем.
    const stage = req.url?.split('?', 1)[0];
    if (ready && (stage === '/' || stage === '/assets/mail.js' || stage === '/api/auth/max' ||
        stage === '/api/auth/status' || stage === '/api/messages')) {
      const started = Date.now();
      res.once('finish', () => console.log('Mini App', stage, res.statusCode, Date.now() - started, 'мс'));
    }
    app(req, res);
  });
  try {
    await pool.query('SELECT binding_id FROM accounts, max_launches LIMIT 0');
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    // SSH не получает переменные окружения с ключами приложения или агент пользователя.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(path|systemroot|windir|temp|tmp|userprofile|home)$/i.test(key)));
    const target: string[] = [];
    if (process.env.MAIL_DNS_SERVER) {
      const resolver = new Resolver({ timeout: 3000, tries: 2 });
      resolver.setServers([process.env.MAIL_DNS_SERVER]);
      const [address] = await resolver.resolve4('localhost.run');
      if (!address || isIP(address) !== 4) throw new Error('Нет адреса localhost.run');
      // Даже при подключении по IP сверяем закреплённый ключ имени localhost.run.
      target.push('-o', 'HostName=' + address, '-o', 'HostKeyAlias=localhost.run');
    }
    const ssh = spawn('ssh', ['-F', 'none', ...target, '-T', '-o', 'BatchMode=yes', '-o', 'PubkeyAuthentication=no',
      '-o', 'IdentityAgent=none', '-o', 'StrictHostKeyChecking=yes', '-o', 'UpdateHostKeys=no',
      '-o', 'UserKnownHostsFile=./scripts/mini_known_hosts', '-o', 'GlobalKnownHostsFile=none',
      '-o', 'HostKeyAlgorithms=ssh-ed25519', '-o', 'ConnectTimeout=12', '-o', 'ExitOnForwardFailure=yes',
      '-o', 'ServerAliveInterval=20', '-o', 'ServerAliveCountMax=3',
      '-R', '80:127.0.0.1:' + port, 'nokey@localhost.run', '--', '--output', 'json',
      '--inject-http-proxy-headers'], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    const closed = once(ssh, 'close');
    let stopping = false;
    const stop = () => {
      stopping = true;
      ssh.kill();
    };
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
    const timeout = setTimeout(() => ssh.kill(), 150000);
    async function verify() {
      for (let attempt = 0; attempt < 5 && !stopping; attempt++) {
        try {
          await checkMini(origin);
          if (stopping || ssh.killed || ssh.exitCode !== null) return;
          clearTimeout(timeout);
          ready = true;
          console.log('HTTPS проверен. URL мини-приложения для кабинета MAX');
          console.log(origin);
          console.log('Добавьте в Google Cloud для тестового входа и удалите до остановки туннеля:');
          console.log(origin + '/auth/google/callback');
          console.log('Оставьте терминал открытым. Удалите URL из MAX перед остановкой туннеля.');
          return;
        } catch (error) {
          if (!stopping) console.warn(error instanceof Error && error.constructor === Error
            ? error.message : 'Ожидаю ответа HTTPS от временного домена…');
          await delay(2500);
        }
      }
      if (!stopping) console.error('HTTPS не прошёл проверку. Не добавляйте адрес в MAX.');
      ssh.kill();
    }
    const lines = createInterface({ input: ssh.stdout });
    lines.on('line', line => {
      const next = registeredOrigin(line);
      if (!next) {
        if (line.includes('"run.localhost.tunnel.registered"')) {
          console.error('Неизвестный формат адреса localhost.run.');
          ssh.kill();
        }
        return;
      }
      if (next === origin) return;
      const mini = configuredMini({ MAX_MINI_ORIGIN: next, MAX_MINI_PROXY_SECRET: secret,
        MAX_BOT_TOKEN: process.env.MAX_BOT_TOKEN }, config.PUBLIC_BASE_URL);
      if (!mini || origin) { ssh.kill(); return; }
      origin = next;
      app = createMiniApp(db, config, mini);
      console.log('Адрес получен, проверяю страницу и ограничения доступа…');
      void verify();
    });
    try {
      await closed;
      if (!stopping) throw new Error();
    } finally {
      clearTimeout(timeout);
      lines.close();
      if (origin) console.warn('Туннель закрыт. Уберите старый URL из MAX и Google Cloud.');
    }
  } finally {
    server.close();
    server.closeAllConnections();
    await pool.end();
  }
}

if (import.meta.main) {
  run().catch(() => {
    console.error('HTTPS недоступен. Проверьте .env, PostgreSQL, порт 3003, OpenSSH и доступ к localhost.run.');
    process.exitCode = 1;
  });
}
