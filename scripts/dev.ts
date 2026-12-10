/**
 * `pnpm dev`: everything the app needs, from one terminal.
 *
 * 1. Docker Desktop, started if it isn't running.
 * 2. Postgres and Redis. Migrations not yet applied are applied, after a backup in `reports/`.
 * 3. The worker and the ML service in Docker. The worker's image is brought up to date first
 *    if the code has changed since it was made.
 * 4. The API (reloads when its code changes) and the web app, in this terminal until Ctrl+C.
 *
 * The Docker services keep running after Ctrl+C, so the worker carries on with its queue.
 * `pnpm dev:stop` stops them.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IMAGE = 'memory-vault-api:local';
const BASE_IMAGE = 'memory-vault-api:base';
const SOURCE_LABEL = 'vault.source';
const API_PORT = 4000;
const WEB_PORT = 3000;

const dim = (text: string) => `\x1b[2m${text}\x1b[0m`;
const say = (text: string) => console.log(`${dim('›')} ${text}`);
const done = (text: string) => console.log(`\x1b[32m✓\x1b[0m ${text}`);
function fail(text: string, hint?: string, output?: string): never {
  if (output) console.error(dim(output.split('\n').slice(-30).join('\n')));
  console.error(`\n\x1b[31m✗\x1b[0m ${text}${hint ? `\n  ${hint}` : ''}`);
  process.exit(1);
}
const sleep = (ms: number) => new Promise((wake) => setTimeout(wake, ms));

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  return { ok: result.status === 0, stdout: (result.stdout ?? '').trim(), output };
}

/** Runs with its output shown, for steps worth watching (migrations, a full image build). */
function show(command: string, args: string[]): boolean {
  return spawnSync(command, args, { cwd: root, stdio: 'inherit' }).status === 0;
}

const compose = (...args: string[]) => run('docker', ['compose', '--profile', 'app', ...args]);
const psql = (sql: string) =>
  run('docker', ['compose', 'exec', '-T', 'postgres', 'psql', '-U', 'vault', '-d', 'vault', '-Atc', sql]);

function portFree(port: number): Promise<boolean> {
  return new Promise((answer) => {
    const server = createServer()
      .once('error', () => answer(false))
      .once('listening', () => server.close(() => answer(true)))
      .listen(port);
  });
}

async function waitForPort(port: number, seconds: number): Promise<boolean> {
  for (let tries = 0; tries < seconds * 2; tries++) {
    if (await portFree(port)) return true;
    await sleep(500);
  }
  return false;
}

const alreadyRunning = (what: string, port: number) =>
  fail(
    `Port ${port} is in use, so the ${what} can’t start.`,
    'Is pnpm dev (or the API or web app on its own) already running in another terminal? Stop it there with Ctrl+C, then run pnpm dev again.',
  );

// 0. Node, secrets, and nothing already running (checked before anything is changed)
if (Number(process.versions.node.split('.')[0]) < 24)
  fail(`This needs Node 24; this terminal has ${process.version}.`, 'Run: nvm use 24');
for (const file of ['.env', 'apps/api/.env'])
  if (!existsSync(join(root, file)))
    fail(`${file} is missing: the local secrets haven't been made yet.`, 'Run: pnpm secrets:init');
if (!(await portFree(WEB_PORT))) alreadyRunning('web app', WEB_PORT);

// 1. Docker
if (!run('docker', ['--version']).ok)
  fail('Docker isn’t installed.', 'Install Docker Desktop, then run pnpm dev again.');
const dockerRunning = () => run('docker', ['info', '--format', '{{.ServerVersion}}']).ok;
if (!dockerRunning()) {
  say('Starting Docker Desktop…');
  if (platform() === 'linux') run('systemctl', ['--user', 'start', 'docker-desktop']);
  else if (platform() === 'darwin') run('open', ['-a', 'Docker']);
  const deadline = Date.now() + 3 * 60_000;
  while (!dockerRunning()) {
    if (Date.now() > deadline)
      fail('Docker Desktop didn’t start within 3 minutes.', 'Open Docker Desktop, then run pnpm dev again.');
    await sleep(2000);
  }
}
done('Docker is running');
const apiContainerRunning = () =>
  compose('ps', '--status', 'running', '--services').stdout.split('\n').includes('api');
if (!apiContainerRunning() && !(await portFree(API_PORT))) alreadyRunning('API', API_PORT);

// 2. Database and Redis, then migrations (after a backup)
say('Starting Postgres and Redis…');
const data = compose('up', '-d', '--wait', 'postgres', 'redis');
if (!data.ok) fail('Postgres or Redis didn’t start.', 'See the messages above.', data.output);

const migrations = readdirSync(join(root, 'apps/api/prisma/migrations'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const fresh = psql("SELECT to_regclass('public._prisma_migrations') IS NULL").stdout === 't';
const applied = new Set(
  fresh
    ? []
    : psql(
        'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
      ).stdout.split('\n'),
);
const pending = migrations.filter((name) => !applied.has(name));
if (pending.length > 0) {
  if (!fresh) {
    mkdirSync(join(root, 'reports'), { recursive: true });
    let backup = join('reports', `db-before-${pending[0]}.dump`);
    if (existsSync(join(root, backup)))
      backup = backup.replace('.dump', `-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}.dump`);
    say(`${pending.length} database migration(s) to apply; backing up the database to ${backup} first…`);
    const file = openSync(join(root, backup), 'w', 0o600);
    const dump = spawnSync(
      'docker',
      ['compose', 'exec', '-T', 'postgres', 'pg_dump', '-U', 'vault', '-d', 'vault', '-Fc'],
      { cwd: root, stdio: ['ignore', file, 'pipe'], encoding: 'utf8' },
    );
    closeSync(file);
    if (dump.status !== 0 || statSync(join(root, backup)).size < 1024)
      fail('The database backup failed, so no migration was applied.', undefined, dump.stderr);
    done(`Backed up the database (${(statSync(join(root, backup)).size / 1e6).toFixed(1)} MB)`);
  }
  say(`Applying ${pending.join(', ')}…`);
  if (!show('pnpm', ['--filter', '@memory-vault/api', 'run', 'db:migrate']))
    fail(
      'A migration failed.',
      fresh ? undefined : 'The database backup from just before it is in reports/.',
    );
}
done('The database is up to date');

// The API here needs a Prisma client that matches the schema.
const schema = join(root, 'apps/api/prisma/schema.prisma');
const client = join(root, 'apps/api/src/generated/prisma/client.ts');
if (!existsSync(client) || statSync(schema).mtimeMs > statSync(client).mtimeMs) {
  const generated = run('pnpm', ['--filter', '@memory-vault/api', 'run', 'db:generate']);
  if (!generated.ok) fail('Couldn’t generate the database client.', undefined, generated.output);
}

// 3. The worker's image: the code it runs is baked in, so remake it when the code has changed.
function sourceFingerprint(): string {
  const listed = run('git', [
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'packages',
    'apps/api',
    'apps/cli',
    'docker/api-refresh.Dockerfile',
  ]);
  const hash = createHash('sha256');
  for (const file of listed.stdout.split('\0').filter(Boolean).sort()) {
    const path = join(root, file);
    if (existsSync(path)) hash.update(file).update('\0').update(readFileSync(path)).update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

const imageExists = (image: string) => run('docker', ['image', 'inspect', image]).ok;
const fingerprint = sourceFingerprint();
const baked = run('docker', [
  'image',
  'inspect',
  IMAGE,
  '--format',
  `{{ index .Config.Labels "${SOURCE_LABEL}" }}`,
]);
if (!baked.ok || baked.stdout !== fingerprint) {
  if (!imageExists(BASE_IMAGE)) {
    if (!imageExists(IMAGE)) {
      say('Building the worker’s image for the first time (downloads its packages; can take a while)…');
      if (!show('docker', ['compose', '--profile', 'app', 'build', 'api']))
        fail('The worker’s image didn’t build.', 'See the messages above.');
    }
    run('docker', ['tag', IMAGE, BASE_IMAGE]);
  }
  say('The worker’s code has changed since its image was made; updating the image (about a minute)…');
  const started = Date.now();
  const built = run('docker', [
    'build',
    '--file',
    'docker/api-refresh.Dockerfile',
    '--build-arg',
    `BASE=${BASE_IMAGE}`,
    '--label',
    `${SOURCE_LABEL}=${fingerprint}`,
    '--tag',
    IMAGE,
    '.',
  ]);
  if (!built.ok) fail('Couldn’t update the worker’s image.', undefined, built.output);
  done(`Updated the worker’s image (${Math.round((Date.now() - started) / 1000)} s)`);
}

// The ML service and the worker. The API runs here instead of in its container, so stop that.
say('Starting the ML service and the worker…');
const background = compose('up', '-d', 'ml', 'worker');
if (!background.ok) fail('The ML service or the worker didn’t start.', undefined, background.output);
if (apiContainerRunning()) {
  say('Stopping the API container: the API runs here instead, and reloads when its code changes.');
  compose('stop', 'api');
}
// Earlier versions of the worker's image, no longer used by any container.
run('docker', ['image', 'prune', '--force', '--filter', `label=${SOURCE_LABEL}`]);
done('Postgres, Redis, the ML service and the worker are running in Docker');

// 4. The API and the web app, here (Docker can take a moment to let go of the API's port)
if (!(await waitForPort(API_PORT, 15))) alreadyRunning('API', API_PORT);
if (!(await portFree(WEB_PORT))) alreadyRunning('web app', WEB_PORT);

console.log(
  `\n  Web app  http://localhost:${WEB_PORT}\n  API      http://localhost:${API_PORT}\n  ${dim('Ctrl+C stops both. The Docker services keep running; pnpm dev:stop stops them.')}\n`,
);
const apps = spawn(
  join(root, 'node_modules/.bin/turbo'),
  ['run', 'dev', '--filter=@memory-vault/api', '--filter=@memory-vault/web'],
  { cwd: root, stdio: 'inherit' },
);
// Ctrl+C reaches turbo too; wait for it to stop the API and the web app.
process.on('SIGINT', () => {});
process.on('SIGTERM', () => apps.kill('SIGTERM'));
apps.on('exit', (code) => process.exit(code ?? 0));
