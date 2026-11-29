import type { AppContext } from '../context';
import { newId, withUser, type Tx } from '../db';
import { badRequest } from '../http/errors';
import { MEDIA, visible } from '../library/browse';

/** Photos further than this from home are "away". */
export const AWAY_KM = 100;
/**
 * A photo at home ends a trip at once; without one, a week with no photo away ends it too
 * (you may have come home and taken none). Shorter limits cut long stays into pieces: in the
 * owner's library, two months away in 2025 with quiet days became ten "trips" at 36 hours.
 */
export const MAX_GAP_HOURS = 7 * 24;
/** A trip needs this many photos and videos in all… */
export const MIN_ITEMS = 5;
/** …of which at least this many have a location (one stray photo isn't a trip). */
export const MIN_LOCATED = 2;

export interface Moment {
  id: string;
  /** Wall-clock time (assets.local_at). */
  at: Date;
  lat: number | null;
  lon: number | null;
  placeId: number | null;
  camera: string | null;
}

export interface DetectedTrip {
  start: Date;
  end: Date;
  assetIds: string[];
  /** Places of the located photos, most photos first. */
  places: { id: number; count: number }[];
}

/** Great-circle distance in km (haversine). */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}

const located = (moment: Moment): moment is Moment & { lat: number; lon: number } =>
  moment.lat !== null && moment.lon !== null && !(moment.lat === 0 && moment.lon === 0);

/**
 * Trips in a library, oldest first. A trip is a run of located photos all more than
 * AWAY_KM from home, ended by a photo at home or a gap over MAX_GAP_HOURS, plus the
 * unlocated photos taken during it on a camera the trip's located photos came from (the
 * same phone with location off, not a forwarded WhatsApp image). `moments` must be in
 * time order.
 */
export function detectTrips(
  moments: Moment[],
  home: { lat: number; lon: number },
  { maxGapHours = MAX_GAP_HOURS }: { maxGapHours?: number } = {},
): DetectedTrip[] {
  const runs: Moment[][] = [];
  let run: Moment[] = [];
  const close = () => {
    if (run.length) runs.push(run);
    run = [];
  };
  for (const moment of moments) {
    if (!located(moment)) continue;
    if (distanceKm(home.lat, home.lon, moment.lat, moment.lon) <= AWAY_KM) {
      close();
      continue;
    }
    const last = run.at(-1);
    if (last && moment.at.getTime() - last.at.getTime() > maxGapHours * 3_600_000) close();
    run.push(moment);
  }
  close();

  const trips: DetectedTrip[] = [];
  for (const steps of runs) {
    if (steps.length < MIN_LOCATED) continue;
    const start = steps[0]!.at;
    const end = steps.at(-1)!.at;
    const cameras = new Set(steps.map((step) => step.camera).filter((camera) => camera !== null));
    const inRun = new Set(steps.map((step) => step.id));
    const assetIds = moments
      .filter(
        (moment) =>
          inRun.has(moment.id) ||
          (!located(moment) &&
            moment.camera !== null &&
            cameras.has(moment.camera) &&
            moment.at >= start &&
            moment.at <= end),
      )
      .map((moment) => moment.id);
    if (assetIds.length < MIN_ITEMS) continue;
    const counts = new Map<number, number>();
    for (const step of steps)
      if (step.placeId !== null) counts.set(step.placeId, (counts.get(step.placeId) ?? 0) + 1);
    const places = [...counts]
      .map(([id, count]) => ({ id, count }))
      .sort((a, b) => b.count - a.count || a.id - b.id);
    trips.push({ start, end, assetIds, places });
  }
  return trips;
}

const MONTH = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' });
const MONTH_YEAR = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** "Feb 2026", "Feb – Mar 2026" or "Dec 2025 – Jan 2026". */
export function tripMonths(start: Date, end: Date): string {
  const sameYear = start.getUTCFullYear() === end.getUTCFullYear();
  if (sameYear && start.getUTCMonth() === end.getUTCMonth()) return MONTH_YEAR.format(start);
  return `${sameYear ? MONTH.format(start) : MONTH_YEAR.format(start)} – ${MONTH_YEAR.format(end)}`;
}

/** "Puri · Feb – Mar 2026": the one or two places most of it was in. */
export function tripName(trip: DetectedTrip, placeNames: Map<number, string>): string {
  const total = trip.places.reduce((sum, place) => sum + place.count, 0);
  const names = trip.places
    .filter((place, index) => index === 0 || place.count >= total * 0.25)
    .slice(0, 2)
    .map((place) => placeNames.get(place.id))
    .filter((name): name is string => Boolean(name));
  const unique = [...new Set(names)];
  return `${unique.length ? unique.join(' & ') : 'Trip'} · ${tripMonths(trip.start, trip.end)}`;
}

interface HomeRow {
  id: number;
  name: string;
  admin1: string | null;
  country: string | null;
  lat: number;
  lon: number;
  chosen: boolean;
}

/** The home the owner chose, or else the place with the most of their photos. */
export async function homeOf(tx: Tx, userId: string): Promise<HomeRow | null> {
  const [row] = await tx.$queryRaw<HomeRow[]>`
    SELECT p.id, p.name, p.admin1_name AS admin1, p.country_name AS country,
           p.latitude AS lat, p.longitude AS lon, true AS chosen
    FROM user_settings s JOIN places p ON p.id = s.home_place_id
    WHERE s.user_id = ${userId}::uuid
    UNION ALL
    (SELECT p.id, p.name, p.admin1_name, p.country_name, p.latitude, p.longitude, false
     FROM assets a JOIN places p ON p.id = a.place_id
     WHERE ${visible(userId)} AND ${MEDIA}
     GROUP BY p.id ORDER BY count(*) DESC, p.id LIMIT 1)
    LIMIT 1`;
  return row ?? null;
}

export interface TripsSummary {
  /** Null when no photo has a place yet (then there are no trips). */
  home: string | null;
  trips: number;
  created: number;
  updated: number;
  /** Trips that no longer happened (their photos were trashed, or home moved). */
  removed: number;
  /** Renamed trips that no longer happened, kept as ordinary albums. */
  keptAsAlbums: number;
}

interface TripRow {
  id: string;
  trip_start: Date;
  trip_end: Date;
  name_kept: boolean;
  dismissed: boolean;
}

/**
 * Finds the trips in one person's library and brings their trip albums up to date. A trip
 * album found again keeps its id (matched by the most time in common), so links, covers and
 * names you gave survive; one you deleted stays deleted.
 */
export async function refreshTrips(
  ctx: Pick<AppContext, 'db' | 'logger'>,
  userId: string,
): Promise<TripsSummary> {
  const summary = await withUser(ctx.db, userId, async (tx): Promise<TripsSummary> => {
    const result: TripsSummary = {
      home: null,
      trips: 0,
      created: 0,
      updated: 0,
      removed: 0,
      keptAsAlbums: 0,
    };
    const home = await homeOf(tx, userId);
    const moments = home
      ? await tx.$queryRaw<Moment[]>`
          SELECT a.id, a.local_at AS at, a.gps_latitude AS lat, a.gps_longitude AS lon,
                 a.place_id AS "placeId", a.camera_model AS camera
          FROM assets a
          WHERE ${visible(userId)} AND ${MEDIA} AND a.local_at IS NOT NULL
          ORDER BY a.local_at, a.id`
      : [];
    const detected = home ? detectTrips(moments, home) : [];
    result.home = home?.name ?? null;
    result.trips = detected.length;

    const placeIds = [...new Set(detected.flatMap((trip) => trip.places.map((place) => place.id)))];
    const placeNames = new Map(
      (
        await tx.$queryRaw<{ id: number; name: string }[]>`
          SELECT id, name FROM places WHERE id = ANY(${placeIds}::int[])`
      ).map((place) => [place.id, place.name]),
    );

    const existing = await tx.$queryRaw<TripRow[]>`
      SELECT id, trip_start, trip_end, name_kept, dismissed_at IS NOT NULL AS dismissed
      FROM albums WHERE user_id = ${userId}::uuid AND kind = 'trip'`;
    const matched = new Set<string>();
    for (const trip of detected) {
      // The earlier trip album this is, if any: the one sharing the most time with it.
      let best: TripRow | undefined;
      let bestOverlap = -1;
      for (const row of existing) {
        if (matched.has(row.id)) continue;
        const overlap =
          Math.min(row.trip_end.getTime(), trip.end.getTime()) -
          Math.max(row.trip_start.getTime(), trip.start.getTime());
        if (overlap >= 0 && overlap > bestOverlap) {
          best = row;
          bestOverlap = overlap;
        }
      }
      const name = tripName(trip, placeNames);
      if (best) {
        matched.add(best.id);
        await tx.$executeRaw`
          UPDATE albums SET trip_start = ${trip.start}, trip_end = ${trip.end},
            name = CASE WHEN name_kept OR dismissed_at IS NOT NULL THEN name ELSE ${name} END
          WHERE id = ${best.id}::uuid`;
        if (best.dismissed) continue;
        await setItems(tx, userId, best.id, trip.assetIds);
        result.updated += 1;
      } else {
        const id = newId();
        await tx.$executeRaw`
          INSERT INTO albums (id, user_id, name, kind, trip_start, trip_end, updated_at)
          VALUES (${id}::uuid, ${userId}::uuid, ${name}, 'trip', ${trip.start}, ${trip.end}, now())`;
        await setItems(tx, userId, id, trip.assetIds);
        result.created += 1;
      }
    }

    // Trips that didn't happen after all: renamed ones become ordinary albums, others go.
    // (A trip you deleted stays, empty, so it isn't made again if it comes back.)
    const gone = existing.filter((row) => !matched.has(row.id) && !row.dismissed);
    const kept = gone.filter((row) => row.name_kept).map((row) => row.id);
    const dropped = gone.filter((row) => !row.name_kept).map((row) => row.id);
    if (kept.length)
      result.keptAsAlbums = await tx.$executeRaw`
        UPDATE albums SET kind = 'album', trip_start = NULL, trip_end = NULL, name_kept = false,
          updated_at = now()
        WHERE id = ANY(${kept}::uuid[])`;
    if (dropped.length)
      result.removed = await tx.$executeRaw`DELETE FROM albums WHERE id = ANY(${dropped}::uuid[])`;
    return result;
  });
  ctx.logger.info({ userId, ...summary }, 'trips found');
  return summary;
}

/** Makes the album hold exactly these assets. */
async function setItems(tx: Tx, userId: string, albumId: string, assetIds: string[]) {
  await tx.$executeRaw`
    DELETE FROM album_items WHERE album_id = ${albumId}::uuid AND asset_id <> ALL(${assetIds}::uuid[])`;
  await tx.$executeRaw`
    INSERT INTO album_items (album_id, asset_id, user_id)
    SELECT ${albumId}::uuid, unnest(${assetIds}::uuid[]), ${userId}::uuid
    ON CONFLICT DO NOTHING`;
}

/** Sets (or clears) home, then finds the trips again from there. */
export async function setHome(
  ctx: Pick<AppContext, 'db' | 'logger'>,
  userId: string,
  placeId: number | null,
): Promise<TripsSummary> {
  await withUser(ctx.db, userId, async (tx) => {
    if (placeId !== null && !(await tx.place.findUnique({ where: { id: placeId }, select: { id: true } })))
      throw badRequest('That place isn’t known');
    await tx.userSettings.upsert({
      where: { userId },
      create: { userId, homePlaceId: placeId },
      update: { homePlaceId: placeId },
    });
  });
  return refreshTrips(ctx, userId);
}
