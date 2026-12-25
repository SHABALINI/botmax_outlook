import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const options = {
  start: ['-l', 'data/postgres.log', '-w', 'start'],
  stop: ['-m', 'fast', '-w', 'stop'],
  status: ['status'],
};
const action = process.argv[2];
if (!Object.hasOwn(options, action)) throw new Error('Укажите start, stop или status');

const bin = process.env.PG_BINDIR || spawnSync('pg_config', ['--bindir'], { encoding: 'utf8' }).stdout?.trim();
const args = ['-D', 'data/postgres', ...options[action]];
const run = command => spawnSync(command, args, { stdio: 'inherit' });
let result = run(bin ? join(bin, 'pg_ctl') : 'pg_ctl');
if (bin && !process.env.PG_BINDIR && result.error?.code === 'ENOENT') result = run('pg_ctl');
if (result.error) console.error('Не удалось запустить pg_ctl. Проверьте PATH и PG_BINDIR.', result.error.code);
process.exitCode = result.status ?? 1;
