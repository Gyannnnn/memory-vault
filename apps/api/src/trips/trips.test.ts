import { createHash } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AlbumList, AlbumSummary, AssetPage } from '@memory-vault/shared';
import { bearer, createHarness, signUp, type Harness, type SignedInUser } from '../../test/helpers';
import { newId, withUser } from '../db';
import { savePlaces } from '../places/geonames';
import { originalKey } from '../storage/keys';
import { detectTrips, refreshTrips, tripMonths, tripName, type Moment } from './trips';

const BURLA = { lat: 21.5, lon: 83.87 };
const PURI = { lat: 19.81, lon: 85.83 };
const KORAPUT = { lat: 18.81, lon: 82.71 };
const SAMBALPUR = { lat: 21.47, lon: 83.97 }; // 11 km from Burla: still home

let sequence = 0;
const at = (day: string, hour = 10) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00Z`);
function moment(
  when: Date,
  where: { lat: number; lon: number } | null,
  camera: string | null = 'SM-G990B2',
  placeId: number | null = null,
): Moment {
  sequence += 1;
  return {
    id: `m${sequence}`,
    at: when,
    lat: where?.lat ?? null,
    lon: where?.lon ?? null,
    placeId,
    camera,
  };
}
const byTime = (moments: Moment[]) => [...moments].sort((a, b) => a.at.getTime() - b.at.getTime());

describe('detectTrips', () => {
  it('finds a run of photos far from home, with the same camera’s unlocated photos', () => {
    const trip = [
      moment(at('2026-02-27', 9), PURI),
      moment(at('2026-02-27', 15), PURI),
      moment(at('2026-02-28', 8), PURI),
      moment(at('2026-02-28', 12), null), // location off, same phone
      moment(at('2026-02-28', 13), null, null), // a forwarded image: no camera
      moment(at('2026-02-28', 14), null, 'iPhone 12'), // someone else's camera
      moment(at('2026-03-01', 7), PURI),
    ];
    const moments = byTime([
      moment(at('2026-02-20'), BURLA),
      moment(at('2026-02-26', 20), null), // the evening before: not during the trip
      ...trip,
      moment(at('2026-03-02', 18), SAMBALPUR),
    ]);
    const trips = detectTrips(moments, BURLA);
    expect(trips).toHaveLength(1);
    expect(trips[0]!.assetIds).toEqual([trip[0]!.id, trip[1]!.id, trip[2]!.id, trip[3]!.id, trip[6]!.id]);
    expect(trips[0]!.start).toEqual(at('2026-02-27', 9));
    expect(trips[0]!.end).toEqual(at('2026-03-01', 7));
  });

  it('splits on a long gap or a photo at home, and skips runs too small to be trips', () => {
    const run = (day: string, where: { lat: number; lon: number }, count: number) =>
      Array.from({ length: count }, (_, index) => moment(at(day, 8 + index), where));
    const moments = byTime([
      ...run('2025-11-20', KORAPUT, 3),
      ...run('2025-11-25', KORAPUT, 2), // quiet days in between, but no photo at home: same trip
      ...run('2025-12-06', KORAPUT, 5), // 11 days later (over a week): a second trip
      moment(at('2025-12-06', 20), BURLA),
      ...run('2025-12-07', KORAPUT, 5), // after a photo at home: a third
      ...run('2026-01-10', PURI, 4), // only 4: not a trip
      moment(at('2026-02-01'), PURI), // 1 located + 4 unlocated: not a trip
      ...Array.from({ length: 4 }, (_, index) => moment(at('2026-02-01', 12 + index), null)),
      moment(at('2026-03-01'), { lat: 0, lon: 0 }), // a broken GPS fix isn't "away"
    ]);
    const trips = detectTrips(moments, BURLA);
    expect(trips.map((trip) => [trip.start.toISOString().slice(0, 10), trip.assetIds.length])).toEqual([
      ['2025-11-20', 5],
      ['2025-12-06', 5],
      ['2025-12-07', 5],
    ]);
  });

  it('names trips after the one or two places most of it was in', () => {
    expect(tripMonths(at('2026-02-27'), at('2026-02-28'))).toBe('Feb 2026');
    expect(tripMonths(at('2026-02-27'), at('2026-03-01'))).toBe('Feb – Mar 2026');
    expect(tripMonths(at('2025-12-30'), at('2026-01-02'))).toBe('Dec 2025 – Jan 2026');
    const names = new Map([
      [1, 'Kurmūr'],
      [2, 'Damonojodi'],
      [3, 'Koraput'],
    ]);
    const trip = (places: [number, number][]) => ({
      start: at('2025-12-06'),
      end: at('2025-12-08'),
      assetIds: [],
      places: places.map(([id, count]) => ({ id, count })),
    });
    expect(
      tripName(
        trip([
          [1, 327],
          [2, 135],
          [3, 32],
        ]),
        names,
      ),
    ).toBe('Kurmūr & Damonojodi · Dec 2025');
    expect(
      tripName(
        trip([
          [1, 90],
          [3, 10],
        ]),
        names,
      ),
    ).toBe('Kurmūr · Dec 2025');
    expect(tripName(trip([]), names)).toBe('Trip · Dec 2025');
  });
});

let harness: Harness;
let alice: SignedInUser;
let bob: SignedInUser;
const api = () => request(harness.app);
const as = (user: SignedInUser) => ({
  get: (path: string) => api().get(path).set(bearer(user.accessToken)),
  post: (path: string, body?: object) => api().post(path).set(bearer(user.accessToken)).send(body),
  put: (path: string, body: object) => api().put(path).set(bearer(user.accessToken)).send(body),
  patch: (path: string, body: object) => api().patch(path).set(bearer(user.accessToken)).send(body),
  delete: (path: string) => api().delete(path).set(bearer(user.accessToken)),
});

const PLACES = { burla: 1, puri: 2, koraput: 3 } as const;

/** A photo taken at `when` (wall-clock), at a place or with no location. */
async function photo(user: SignedInUser, when: Date, where: keyof typeof PLACES | null): Promise<string> {
  const id = newId();
  const sha256 = createHash('sha256').update(id).digest('hex');
  const coords = where && { burla: BURLA, puri: PURI, koraput: KORAPUT }[where];
  await withUser(harness.ctx.db, user.userId, async (tx) => {
    await tx.asset.create({
      data: {
        id,
        userId: user.userId,
        sha256,
        sizeBytes: 1000n,
        mimeType: 'image/jpeg',
        kind: 'photo',
        extension: 'jpg',
        originalName: `${id}.jpg`,
        s3Key: originalKey(user.userId, sha256, 'jpg'),
        status: 'verified',
        verifiedAt: new Date(),
        takenAt: when,
        takenAtOffsetMinutes: 0,
        processedAt: new Date(),
        cameraModel: 'SM-G990B2',
        gpsLatitude: coords?.lat ?? null,
        gpsLongitude: coords?.lon ?? null,
      },
    });
    if (where) await tx.$executeRaw`UPDATE assets SET place_id = ${PLACES[where]} WHERE id = ${id}::uuid`;
  });
  return id;
}

const albumsOf = async (user: SignedInUser) => (await as(user).get('/v1/albums')).body as AlbumList;

describe('trip albums', () => {
  const puri: string[] = [];
  const koraput: string[] = [];
  let puriTrip: AlbumSummary;

  beforeAll(async () => {
    harness = await createHarness();
    await harness.reset();
    alice = await signUp(harness, 'alice@example.com');
    bob = await signUp(harness, 'bob@example.com');
    const place = (id: number, name: string, where: { lat: number; lon: number }) => ({
      id,
      name,
      asciiName: name,
      latitude: where.lat,
      longitude: where.lon,
      countryCode: 'IN',
      countryName: 'India',
      admin1Name: 'Odisha',
      population: 10_000,
    });
    await savePlaces(harness.owner, [
      place(PLACES.burla, 'Burla', BURLA),
      place(PLACES.puri, 'Puri', PURI),
      place(PLACES.koraput, 'Koraput', KORAPUT),
    ]);
    // Home is where most photos are: 8 in Burla.
    for (let day = 1; day <= 8; day += 1)
      await photo(alice, at(`2026-01-${String(day).padStart(2, '0')}`), 'burla');
    for (let hour = 8; hour < 14; hour += 1) puri.push(await photo(alice, at('2026-02-27', hour), 'puri'));
    puri.push(await photo(alice, new Date('2026-02-27T10:30:00Z'), null)); // location off
    for (let hour = 8; hour < 13; hour += 1)
      koraput.push(await photo(alice, at('2025-12-06', hour), 'koraput'));
    await photo(bob, at('2026-02-27', 9), 'puri');
  });

  afterAll(() => harness.close());

  it('finds trips from home, newest first, as albums of their photos', async () => {
    expect(await refreshTrips(harness.ctx, alice.userId)).toMatchObject({
      home: 'Burla',
      trips: 2,
      created: 2,
    });
    const list = await albumsOf(alice);
    expect(list.home).toMatchObject({ place: { id: PLACES.burla, name: 'Burla' }, chosen: false });
    expect(list.albums).toEqual([]);
    expect(list.trips.map((trip) => [trip.name, trip.count, trip.kind])).toEqual([
      ['Puri · Feb 2026', 7, 'trip'],
      ['Koraput · Dec 2025', 5, 'trip'],
    ]);
    puriTrip = list.trips[0]!;
    expect(puriTrip.trip).toEqual({ start: '2026-02-27T08:00:00.000', end: '2026-02-27T13:00:00.000' });
    const items = (await as(alice).get(`/v1/assets?album=${puriTrip.id}`)).body as AssetPage;
    expect(items.items.map((item) => item.id).sort()).toEqual([...puri].sort());
    // Bob's one photo in Puri isn't a trip, and he never sees Alice's.
    expect((await albumsOf(bob)).trips).toEqual([]);
    expect((await as(bob).get(`/v1/albums/${puriTrip.id}`)).status).toBe(404);
  });

  it('keeps ids and your name when trips are found again, and photos are only changed by the job', async () => {
    await as(alice).patch(`/v1/albums/${puriTrip.id}`, { name: 'Beach weekend' }).expect(200);
    puri.push(await photo(alice, at('2026-02-28', 9), 'puri'));
    expect(await refreshTrips(harness.ctx, alice.userId)).toMatchObject({ created: 0, updated: 2 });
    const again = (await albumsOf(alice)).trips[0]!;
    expect(again).toMatchObject({ id: puriTrip.id, name: 'Beach weekend', count: 8 });
    expect((await as(alice).post(`/v1/albums/${puriTrip.id}/items`, { assetIds: [koraput[0]] })).status).toBe(
      400,
    );
    expect(
      (await as(alice).post(`/v1/albums/${puriTrip.id}/items/remove`, { assetIds: [puri[0]] })).status,
    ).toBe(400);
  });

  it('remembers a deleted trip so it isn’t made again', async () => {
    const koraputTrip = (await albumsOf(alice)).trips[1]!;
    await as(alice).delete(`/v1/albums/${koraputTrip.id}`).expect(204);
    await refreshTrips(harness.ctx, alice.userId);
    expect((await albumsOf(alice)).trips.map((trip) => trip.name)).toEqual(['Beach weekend']);
    expect((await as(alice).get(`/v1/albums/${koraputTrip.id}`)).status).toBe(404);
  });

  it('moves home, and keeps a renamed trip that no longer happened as an album', async () => {
    // From Puri, Puri is home: the Puri trip is gone, Burla days are a trip, and so is Koraput
    // (but that one was deleted).
    const list = (await as(alice).put('/v1/trips/home', { placeId: PLACES.puri }).expect(200))
      .body as AlbumList;
    expect(list.home).toMatchObject({ place: { name: 'Puri' }, chosen: true });
    expect(list.trips.map((trip) => trip.name)).toEqual(['Burla · Jan 2026']);
    expect(list.albums.map((album) => [album.id, album.name, album.kind, album.count])).toEqual([
      [puriTrip.id, 'Beach weekend', 'album', 8],
    ]);
    // Back to the place with the most photos.
    const back = (await as(alice).put('/v1/trips/home', { placeId: null }).expect(200)).body as AlbumList;
    expect(back.home).toMatchObject({ place: { name: 'Burla' }, chosen: false });
    expect(back.trips.map((trip) => trip.name)).toEqual(['Puri · Feb 2026']);
    expect((await as(alice).put('/v1/trips/home', { placeId: 999_999 })).status).toBe(400);
    // Row-level security: Alice's setting is hers alone.
    expect(await withUser(harness.ctx.db, alice.userId, (tx) => tx.userSettings.count())).toBe(1);
    expect(await withUser(harness.ctx.db, bob.userId, (tx) => tx.userSettings.count())).toBe(0);
    expect(await harness.ctx.db.userSettings.count()).toBe(0);
  });
});
