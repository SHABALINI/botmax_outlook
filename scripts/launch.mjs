import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

function launch(command, args, env = process.env) {
  const child = spawn(command, args, { stdio: 'inherit', env });
  // Ctrl+C приходит всей группе терминала. Даём обработчику бота завершить очередь.
  process.once('SIGINT', () => {});
  process.once('SIGTERM', () => child.kill('SIGTERM'));
  child.once('error', error => {
    console.error('Не удалось запустить процесс:', error.code);
    process.exitCode = 1;
  });
  child.once('exit', code => { process.exitCode = code ?? 1; });
}

switch (process.argv[2]) {
  case 'bot': {
    const mini = process.argv.includes('--mini');
    // Node читает дополнительные CA при старте процесса, до загрузки .env.
    const args = process.argv.includes('--serve-mini')
      ? ['--env-file-if-exists=.env', 'dist/src/bot/run.js', '--mini', '--serve-mini']
      : ['--env-file=.env', '--import', 'tsx', 'src/bot/run.ts', ...(mini ? ['--mini'] : [])];
    launch(process.execPath, args, {
      ...process.env,
      ...((mini || process.argv.includes('--no-demo-link')) && { PUBLIC_BASE_URL: '' }),
      NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS || resolve('data/max-root.crt'),
    });
    break;
  }
  case 'tunnel':
    mkdirSync('data', { recursive: true });
    launch('ssh', ['-F', 'none', '-T', '-o', 'BatchMode=yes', '-o', 'PubkeyAuthentication=no',
      '-o', 'IdentityAgent=none', '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'UserKnownHostsFile=./data/demo_known_hosts', '-o', 'ConnectTimeout=12',
      '-o', 'ServerAliveInterval=30', '-o', 'ExitOnForwardFailure=yes',
      '-R', '80:127.0.0.1:3001', 'nokey@localhost.run']);
    break;
  default:
    throw new Error('Укажите bot или tunnel');
}
