import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { Command } from 'commander';
import qrcode from 'qrcode-terminal';
import { emailSchema, passwordSchema } from '@memory-vault/shared';
import { AuthService } from '../auth/service';
import { runRestoreDrill, pendingChecks } from '../continuity/drill';
import { closeContext, createContext, createRedis } from '../context';
import { createDb, newId, Prisma, withUser } from '../db';
import { env } from '../env';
import { geocodeAllAssets, parsePlaces, readGeonames, savePlaces } from '../places/geonames';
import { runCatalogExport, runDatabaseBackup, runIntegrityCheck } from '../workers/maintenance';
import { clusterPeople } from '../people/cluster';
import { refreshTrips } from '../trips/trips';
import { createJobs } from '../workers/queues';
import { rebuildIndex } from '../workers/rebuild';

async function ask(question: string, options: { hidden?: boolean } = {}): Promise<string> {
  let muted = false;
  const output = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      if (!muted) process.stdout.write(chunk);
      callback();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  const pending = rl.question(question);
  muted = Boolean(options.hidden);
  const answer = await pending;
  rl.close();
  if (options.hidden) process.stdout.write('\n');
  return answer.trim();
}

async function withAuth<T>(work: (auth: AuthService) => Promise<T>): Promise<T> {
  const context = await createContext(env());
  try {
    return await work(new AuthService(context));
  } finally {
    await closeContext(context);
  }
}

function printRecoveryCodes(codes: string[]): void {
  console.log('\nRecovery codes — print these and keep them somewhere safe and offline.');
  console.log('Each works once and lets you in even without your password, phone or email.\n');
  codes.forEach((code, index) => console.log(`  ${String(index + 1).padStart(2)}. ${code}`));
  console.log('\nThey are shown only now.\n');
}

const program = new Command().name('vault-admin').description('Memory Vault administration');

program
  .command('create-user')
  .description('Create an account with password, authenticator app and recovery codes')
  .action(async () => {
    const email = emailSchema.parse(await ask('Email: '));
    const displayName = (await ask('Display name: ')) || email;
    const systemZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const timezone = (await ask(`Time zone for photos without one [${systemZone}]: `)) || systemZone;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    } catch {
      throw new Error(`Unknown time zone ${timezone}; use an IANA name like Asia/Kolkata`);
    }
    const password = await ask('Password (12+ characters): ', { hidden: true });
    passwordSchema.parse(password);
    if ((await ask('Repeat password: ', { hidden: true })) !== password)
      throw new Error('Passwords do not match');

    await withAuth(async (auth) => {
      const { userId, totpSecret, totpUri } = await auth.createUser({
        email,
        displayName,
        password,
        timezone,
      });
      console.log('\nScan this with your authenticator app (e.g. Aegis, 2FAS, Google Authenticator):\n');
      qrcode.generate(totpUri, { small: true });
      console.log(`Or enter the key manually: ${totpSecret.match(/.{1,4}/g)!.join(' ')}\n`);
      for (let attempt = 1; ; attempt += 1) {
        try {
          await auth.confirmTotp(userId, await ask('6-digit code from the app: '));
          break;
        } catch (error) {
          if (attempt >= 5) throw error;
          console.log(error instanceof Error ? error.message : String(error));
        }
      }
      printRecoveryCodes(await auth.generateRecoveryCodes(userId));
      console.log(`Account ${email} is ready. Sign in from the CLI with: pnpm vault login`);
    });
  });

program
  .command('recovery-codes')
  .description('Replace all recovery codes for an account (old ones stop working)')
  .argument('<email>')
  .action(async (rawEmail: string) => {
    const email = emailSchema.parse(rawEmail);
    await withContext(async (context) => {
      const user = await context.db.user.findUniqueOrThrow({ where: { email } });
      printRecoveryCodes(await new AuthService(context).generateRecoveryCodes(user.id));
    });
  });

async function withContext<T>(
  work: (context: Awaited<ReturnType<typeof createContext>>) => Promise<T>,
): Promise<T> {
  const context = await createContext(env());
  try {
    return await work(context);
  } finally {
    await closeContext(context);
  }
}

program
  .command('integrity')
  .description('Check that every database record has its S3 object and every original in S3 is recorded')
  .action(async () => {
    const report = await withContext((context) => runIntegrityCheck(context));
    for (const user of report.users) {
      console.log(
        `${user.userId}: ${user.assetsInDatabase} recorded, ${user.objectsInS3} in S3, ${user.missingInS3.length} missing, ${user.sizeMismatches.length} size mismatches, ${user.unrecordedInS3.length} unrecorded`,
      );
    }
    console.log(
      report.healthy ? 'Healthy.' : 'Problems found; details saved under system/integrity/ in the bucket.',
    );
    process.exitCode = report.healthy ? 0 : 1;
  });

program
  .command('backup')
  .description('Dump the database and upload it to S3 now')
  .action(async () => {
    console.log((await withContext((context) => runDatabaseBackup(context))).join('\n'));
  });

program
  .command('catalog')
  .description('Export the catalogue of every file and its locations to S3 now')
  .action(async () => {
    console.log((await withContext((context) => runCatalogExport(context))).join('\n'));
  });

program
  .command('rebuild-index')
  .description("Rebuild a user's library index from S3 alone (after losing the database)")
  .requiredOption('--user-id <uuid>', 'the user id from the bucket prefix users/<uuid>/')
  .option('--email <email>', 'create the account with this email if it does not exist yet')
  .action(async (options: { userId: string; email?: string }) => {
    await withContext(async (context) => {
      const exists = await context.db.user.findUnique({ where: { id: options.userId } });
      if (!exists) {
        if (!options.email) throw new Error('The account does not exist; pass --email to create it');
        const password = await ask('New password (12+ characters): ', { hidden: true });
        passwordSchema.parse(password);
        const auth = new AuthService(context);
        const { totpSecret, totpUri } = await auth.createUser({
          email: emailSchema.parse(options.email),
          displayName: options.email,
          password,
          userId: options.userId,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        });
        qrcode.generate(totpUri, { small: true });
        console.log(`Authenticator key: ${totpSecret}`);
        await auth.confirmTotp(options.userId, await ask('6-digit code from the app: '));
        printRecoveryCodes(await auth.generateRecoveryCodes(options.userId));
      }
      const jobs = createJobs(context.redis);
      try {
        const result = await rebuildIndex({ ...context, jobs }, options.userId, (message) =>
          console.log(message),
        );
        console.log(`Adopted ${result.adopted} originals and restored ${result.locations} locations.`);
        console.log(
          `Restored ${result.locked.folders} locked folders with ${result.locked.files} files` +
            (result.locked.skipped.length
              ? `; ${result.locked.skipped.length} objects could not be read.`
              : '.'),
        );
      } finally {
        await jobs.close();
      }
    });
  });

program
  .command('load-places')
  .description('Load GeoNames place names (CC BY 4.0) and name the place of every photo with GPS')
  .option(
    '--from <dir>',
    'read cities1000.zip, admin1CodesASCII.txt and countryInfo.txt from this folder instead of downloading',
  )
  .action(async (options: { from?: string }) => {
    const config = env();
    if (!config.DATABASE_MIGRATE_URL)
      throw new Error('DATABASE_MIGRATE_URL is needed: places are written by the owner role');
    console.log(
      options.from ? `Reading GeoNames files from ${options.from}` : 'Downloading GeoNames (about 10 MB)…',
    );
    const files = await readGeonames(options.from);
    const places = parsePlaces(files.cities, files.admin1, files.countries);
    console.log(`Saving ${places.length.toLocaleString()} places…`);
    const owner = createDb(config.DATABASE_MIGRATE_URL);
    try {
      await savePlaces(owner, places);
      const { withGps, placed } = await geocodeAllAssets(owner);
      console.log(
        `Done. ${placed.toLocaleString()} of ${withGps.toLocaleString()} files with GPS now have a place name.`,
      );
    } finally {
      await owner.$disconnect();
    }
  });

program
  .command('geocode')
  .description('Name the place of every photo with GPS from the loaded places (no download)')
  .action(async () => {
    const config = env();
    if (!config.DATABASE_MIGRATE_URL) throw new Error('DATABASE_MIGRATE_URL is needed');
    const owner = createDb(config.DATABASE_MIGRATE_URL);
    try {
      const [loaded] = await owner.$queryRaw<{ count: number }[]>`SELECT count(*)::int AS count FROM places`;
      if (!loaded?.count) throw new Error('No places loaded yet: run `pnpm vault-admin load-places` first');
      const { withGps, placed } = await geocodeAllAssets(owner);
      console.log(
        `${placed.toLocaleString()} of ${withGps.toLocaleString()} files with GPS have a place name.`,
      );
    } finally {
      await owner.$disconnect();
    }
  });

program
  .command('transcode-backfill')
  .description('Queue streaming versions for every video that has none (laptop copies first, newest first)')
  .option('--dry-run', 'only count what would be queued')
  .option('--limit <count>', 'queue at most this many (e.g. 1 to try it out first)', (value) => {
    const count = Number(value);
    if (!Number.isInteger(count) || count < 1) throw new Error('--limit must be a positive whole number');
    return count;
  })
  .action(async (options: { dryRun?: boolean; limit?: number }) => {
    const config = env();
    if (!config.DATABASE_MIGRATE_URL) throw new Error('DATABASE_MIGRATE_URL is needed (all users)');
    const owner = createDb(config.DATABASE_MIGRATE_URL);
    try {
      const videos = await owner.$queryRaw<
        { id: string; user_id: string; size_bytes: bigint; duration_ms: number | null; local: boolean }[]
      >`
        SELECT a.id, a.user_id, a.size_bytes, a.duration_ms,
               EXISTS (SELECT 1 FROM asset_origins o WHERE o.asset_id = a.id AND o.source_id LIKE 'laptop:%') AS local
        FROM assets a
        WHERE a.kind = 'video' AND a.status = 'verified' AND a.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM derivatives d WHERE d.asset_id = a.id AND d.variant LIKE 'hls-%')
        ORDER BY local DESC, a.local_at DESC, a.id DESC`;
      const local = videos.filter((video) => video.local);
      const hours = videos.reduce((sum, video) => sum + (video.duration_ms ?? 0), 0) / 3_600_000;
      const gigabytes = (rows: typeof videos) =>
        (rows.reduce((sum, video) => sum + Number(video.size_bytes), 0) / 1024 ** 3).toFixed(1);
      console.log(
        `${videos.length.toLocaleString()} videos without streaming versions (${hours.toFixed(1)} hours of video):`,
      );
      console.log(
        `  ${local.length.toLocaleString()} with a laptop copy (${gigabytes(local)} GB, read locally)`,
      );
      console.log(
        `  ${(videos.length - local.length).toLocaleString()} without (${gigabytes(videos.filter((video) => !video.local))} GB, downloaded from S3 unless staged with \`vault phone stage-pending --for streams\`)`,
      );
      if (options.dryRun || videos.length === 0) return;
      const redis = createRedis(config.REDIS_URL);
      const jobs = createJobs(redis);
      try {
        const queued = videos.slice(0, options.limit ?? videos.length);
        for (const video of queued)
          await jobs.transcode(
            { userId: video.user_id, assetId: video.id },
            { priority: video.local ? 2 : 3 },
          );
        console.log(
          `Queued ${queued.length.toLocaleString()}. The worker makes one at a time, at low priority.`,
        );
      } finally {
        await jobs.close();
        redis.disconnect();
      }
    } finally {
      await owner.$disconnect();
    }
  });

program
  .command('motion-backfill')
  .description('Queue the playable clip for every motion photo that has none')
  .action(async () => {
    const config = env();
    if (!config.DATABASE_MIGRATE_URL) throw new Error('DATABASE_MIGRATE_URL is needed (all users)');
    const owner = createDb(config.DATABASE_MIGRATE_URL);
    const redis = createRedis(config.REDIS_URL);
    const jobs = createJobs(redis);
    try {
      const photos = await owner.$queryRaw<{ id: string; user_id: string }[]>`
        SELECT a.id, a.user_id FROM assets a
        WHERE a.kind = 'photo' AND a.is_motion_photo AND a.status = 'verified' AND a.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM derivatives d WHERE d.asset_id = a.id AND d.variant = 'motion')`;
      for (const photo of photos) await jobs.motion({ userId: photo.user_id, assetId: photo.id });
      console.log(`Queued ${photos.length.toLocaleString()} motion photos (ahead of the video backlog).`);
    } finally {
      await jobs.close();
      redis.disconnect();
      await owner.$disconnect();
    }
  });

program
  .command('analyze-backfill')
  .description('Queue faces and text for every photo not analysed yet, newest first')
  .option('--dry-run', 'only count them')
  .option('--limit <n>', 'queue at most this many', (value) => Number.parseInt(value, 10))
  .action(async (options: { dryRun?: boolean; limit?: number }) => {
    const config = env();
    if (!config.DATABASE_MIGRATE_URL) throw new Error('DATABASE_MIGRATE_URL is needed (all users)');
    const owner = createDb(config.DATABASE_MIGRATE_URL);
    const redis = createRedis(config.REDIS_URL);
    const jobs = createJobs(redis);
    try {
      const photos = await owner.$queryRaw<{ id: string; user_id: string }[]>`
        SELECT a.id, a.user_id FROM assets a
        WHERE a.kind IN ('photo', 'raw') AND a.status = 'verified' AND a.deleted_at IS NULL AND a.analyzed_at IS NULL
          AND EXISTS (SELECT 1 FROM derivatives d WHERE d.asset_id = a.id AND d.variant = 'lg')
        ORDER BY a.local_at DESC NULLS LAST, a.id DESC
        ${options.limit ? Prisma.sql`LIMIT ${options.limit}` : Prisma.empty}`;
      if (options.dryRun) {
        console.log(`${photos.length.toLocaleString()} photos would be queued.`);
        return;
      }
      for (const photo of photos) await jobs.analyze({ userId: photo.user_id, assetId: photo.id });
      console.log(
        `Queued ${photos.length.toLocaleString()} photos, newest first. Then run \`pnpm vault-admin people-cluster\` (it also runs nightly).`,
      );
    } finally {
      await jobs.close();
      redis.disconnect();
      await owner.$disconnect();
    }
  });

program
  .command('people-cluster')
  .description('Group faces into people now (it also runs nightly)')
  .action(async () => {
    await withContext(async (context) => {
      const users = await context.db.user.findMany({
        where: { status: { not: 'deleted' } },
        select: { id: true },
      });
      for (const user of users) {
        const summary = await clusterPeople(context, user.id);
        console.log(
          `${summary.faces.toLocaleString()} faces grouped: ${summary.people.toLocaleString()} unnamed people (${summary.created} new, ${summary.removed} gone), ${summary.merged} groups joined someone you named, ${summary.combined} look-alike groups put together.`,
        );
      }
    });
  });

program
  .command('trips')
  .description('Find trips now and update their albums (it also runs nightly)')
  .action(async () => {
    await withContext(async (context) => {
      const users = await context.db.user.findMany({
        where: { status: { not: 'deleted' } },
        select: { id: true },
      });
      for (const user of users) {
        const summary = await refreshTrips(context, user.id);
        console.log(
          summary.home
            ? `Home: ${summary.home}. ${summary.trips.toLocaleString()} trips (${summary.created} new, ${summary.updated} updated, ${summary.removed} gone, ${summary.keptAsAlbums} kept as albums).`
            : 'No photos with a place yet, so no trips.',
        );
      }
    });
  });

program
  .command('restore-drill')
  .description(
    "Run the restore drill's automatic checks now: restore last night's backup into a scratch database, read the catalogue, download sample originals, read the integrity report",
  )
  .action(async () => {
    await withContext(async (context) => {
      const users = await context.db.user.findMany({
        where: { status: { not: 'deleted' } },
        select: { id: true, email: true },
      });
      for (const user of users) {
        const drillId = newId();
        await withUser(context.db, user.id, (tx) =>
          tx.restoreDrill.create({
            data: {
              id: drillId,
              userId: user.id,
              checks: pendingChecks() as unknown as Prisma.InputJsonArray,
            },
          }),
        );
        const status = await runRestoreDrill(context, user.id, drillId);
        const drill = await withUser(context.db, user.id, (tx) =>
          tx.restoreDrill.findUniqueOrThrow({ where: { id: drillId } }),
        );
        console.log(`${user.email}: ${status}`);
        for (const check of drill.checks as { id: string; status: string; detail: string | null }[])
          console.log(`  ${check.status.padEnd(7)} ${check.id}: ${check.detail ?? ''}`);
        console.log(
          "  Finish it in Settings › Backup & recovery › Restore drill to count it as this year's.",
        );
        if (status === 'failed') process.exitCode = 1;
      }
    });
  });

program.parseAsync().catch((error: unknown) => {
  console.error(`\nError: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
