// Answers "what is coming to this stop?" and "how do I get from here to
// there?", and says how far each time can be believed.
import { createCache, inBatches } from './cache.js';
import { delayAt, metresBetween } from './nta.js';
import { shardOf } from './timetable.js';
import { addDays, irishNow, minutesInto, toClock } from './time.js';

const SECOND = 1000;
const WINDOW = 90;          // minutes ahead
const GHOST_AFTER = 10;     // minutes after it should have set off
const GHOST_KEEP = 10;      // minutes a missing service stays listed after its time
const LATEST = 60;          // how late a tracked service may be and still be listed
const FRESH_POSITION = 300; // seconds before a position is too old to trust
const FRESH_FEED = 300;
const ENOUGH_TRACKED = 5;   // vehicles a company must be tracking before silence counts
const SAME_PLACE = 150;     // metres
const WALK_METRES = 400;    // how far from the chosen places to look for stops
const WALK_SPEED = 75;      // metres a minute, allowing for corners and crossings

export class BadStop extends Error {}

/**
 * @param read  reads one of the timetable's small files, by name
 * @param live  returns the live feed, or null when there is no key yet
 */
export function createTransit({ read, live = null, now = irishNow, clock = Date.now }) {
  const cached = createCache({ clock, limit: 150 });
  const file = async (name) => (await cached(name, 3600 * SECOND, () => read(name))).value;
  const stops = () => file('stops.json.gz');
  const lookups = async () => (await cached('lookups', 3600 * SECOND, async () => {
    const list = await stops();
    return { byId: new Map(list.map((stop) => [stop[0], stop])), byPlace: new Map(list.map((stop) => [`${stop[3]},${stop[4]}`, stop])) };
  })).value;
  const describe = ([id, code, name]) => ({ id, code, name });

  async function findStop(id) {
    const stop = (await lookups()).byId.get(id);
    if (!stop) throw new BadStop('Unknown stop.');
    return stop;
  }

  // If the NTA refuses a request, keep the last answer (its age is checked
  // below) and wait a minute before asking again.
  let lastFeed = null;
  async function fetchLive() {
    try { lastFeed = await live(); } catch (error) { console.error(error.message); }
    return lastFeed;
  }

  async function liveNow() {
    if (!live) return { state: 'off', trips: new Map() };
    const { value } = await cached('live', 60 * SECOND, fetchLive);
    const age = value?.madeAt ? Math.max(0, Math.round(clock() / SECOND - value.madeAt)) : null;
    // An old feed must not be shown as live, or used to call a bus missing.
    if (age === null || age > FRESH_FEED) return { state: 'down', trips: new Map() };
    return { state: 'on', age, trips: value.trips };
  }

  /** How many vehicles of each company are sending their position. */
  function countTracked(trips, routes) {
    const companyOf = new Map(routes.map((route) => [route.id, route.company]));
    const counts = new Map();
    for (const { route, position } of trips.values()) {
      if (!position) continue;
      const company = companyOf.get(route);
      if (company) counts.set(company, (counts.get(company) ?? 0) + 1);
    }
    return counts;
  }

  /** @param onRoute  minutes into its route the bus should be by now */
  function locate(position, points, place, onRoute) {
    const away = points.map(([, latitude, longitude]) =>
      (latitude === null ? Infinity : metresBetween(position.latitude, position.longitude, latitude, longitude)));
    // Some routes pass the same place twice. Then the time says which one it is.
    const closest = Math.min(...away) + SAME_PLACE;
    let nearest = -1;
    away.forEach((metres, index) => {
      if (metres > closest) return;
      if (nearest < 0 || Math.abs(points[index][3] - onRoute) < Math.abs(points[nearest][3] - onRoute)) nearest = index;
    });
    return {
      stopsAway: place - nearest, metres: Math.round(away[place]), atStart: nearest === 0 && away[0] < SAME_PLACE,
      secondsOld: position.at === null ? null : Math.max(0, Math.round(clock() / SECOND - position.at)),
      latitude: position.latitude, longitude: position.longitude,
    };
  }

  /**
   * Only a real position counts as "on its way". A predicted time doesn't:
   * companies send those for buses that nobody can find.
   */
  function judge({ trip, points, place, minute, minutesNow }, companyTracked, feedOn) {
    const sequence = points[place][0];
    if (trip?.cancelled) return { label: 'cancelled', reason: 'This trip has been cancelled.' };
    if (trip?.calls.some((call) => call.sequence === sequence && call.skipped)) return { label: 'cancelled', reason: 'It is skipping this stop.' };

    const setOff = minute - points[place][3];
    const delay = trip ? delayAt(trip.calls, sequence) : null;
    const expected = delay === null && !trip?.position ? undefined : minute + (delay ?? 0) / 60;
    if (trip?.position) {
      const position = locate(trip.position, points, place, minutesNow - setOff - (delay ?? 0) / 60);
      if (position.stopsAway < 0) return { gone: true };
      if (position.secondsOld === null || position.secondsOld > FRESH_POSITION) return { label: 'lost', expected, position, reason: 'It has stopped sending its position.' };
      if (position.atStart) return { label: 'waiting', expected, position, reason: `The bus is at its first stop. It ${minutesNow < setOff ? 'is' : 'was'} due to leave at ${toClock(setOff)}.` };
      return { label: 'live', expected, position, reason: 'It is sending its position.' };
    }
    if (companyTracked && minutesNow < setOff) return { label: 'waiting', expected, reason: `It’s due to leave its first stop at ${toClock(setOff)}.` };
    if (companyTracked && minutesNow >= setOff + GHOST_AFTER) {
      return { label: 'ghost', expected, reason: delay === null ? 'It should be on the road by now, but no bus is sending its position.' : 'A time is predicted, but no bus is sending its position.' };
    }
    if (companyTracked) return { label: 'timetable', expected, reason: 'It should have just set off, but no bus is sending its position yet.' };
    return { label: 'timetable', expected, reason: feedOn ? 'This company isn’t sending live positions right now. This is the planned time.' : 'No live information. This is the planned time.' };
  }

  /** Everything leaving these stops soon, with the evidence for each time. */
  async function departures(stopIds, context) {
    const { index, feed, time, tracked } = context;
    const found = [];
    await inBatches(stopIds, 8, async (stopId) => {
      const shard = await file(`stops/${shardOf(stopId)}.json.gz`);
      // After midnight, last night's services still run, so look at both days.
      for (const date of [addDays(time.date, -1), time.date]) {
        const day = Math.round((Date.parse(date) - Date.parse(index.firstDate)) / 86400000);
        if (day < 0 || day >= index.days) continue;
        const minutesNow = minutesInto(date, time);
        for (const [minute, days, route, headsign, id, place, pattern] of shard[stopId] ?? []) {
          if (!(days & (1 << day)) || minute > minutesNow + WINDOW || minute < minutesNow - LATEST) continue;
          const trip = feed.trips.get(`${date} ${id}`);
          if (!trip && minute < minutesNow - GHOST_KEEP) continue;
          found.push({ stopId, id: `${date} ${id}`, minute, minutesNow, place, pattern, trip, route: index.routes[route], destination: index.headsigns[headsign] });
        }
      }
    });
    const patterns = new Map();
    await inBatches([...new Set(found.map((service) => service.pattern))], 8, async (number) => {
      patterns.set(number, (await file(`patterns/${shardOf(number)}.json.gz`))[number]);
    });

    return found.flatMap((service) => {
      service.points = patterns.get(service.pattern);
      const verdict = judge(service, (tracked.get(service.route.company) ?? 0) >= ENOUGH_TRACKED, context.feed.state === 'on');
      if (verdict.gone) return [];
      const known = verdict.expected !== undefined;
      const best = known ? verdict.expected : service.minute;
      // With only a planned time, it has gone once that time has passed.
      const grace = verdict.label === 'ghost' ? GHOST_KEEP : 0;
      if (!verdict.position && best < service.minutesNow - grace) return [];
      return [{
        service, best,
        shown: {
          id: service.id, mode: service.route.mode, route: service.route.name, destination: service.destination,
          company: index.companies[service.route.company], label: verdict.label, reason: verdict.reason,
          scheduled: toClock(service.minute), expected: known ? toClock(best) : null,
          late: known ? Math.round(best - service.minute) : null,
          dueIn: known ? Math.max(0, Math.floor(best - service.minutesNow)) : Math.floor(best - service.minutesNow),
          position: verdict.position ?? null,
        },
      }];
    });
  }

  async function context() {
    const [index, feed] = await Promise.all([file('index.json.gz'), liveNow()]);
    const time = now();
    // An empty list would wrongly look like "no buses".
    if (time.date >= addDays(index.firstDate, index.days)) throw new BadStop('The saved timetable has run out. It needs to be downloaded again.');
    return { index, feed, time, tracked: countTracked(feed.trips, index.routes) };
  }
  const about = ({ feed, time }) => ({ time: toClock(time.minutes), live: feed.state, ageSeconds: feed.age ?? 0 });

  async function board(stopId) {
    const stop = await findStop(stopId);
    const found = await context();
    const services = (await departures([stopId], found)).map(({ shown }) => shown);
    services.sort((a, b) => a.dueIn - b.dueIn || a.route.localeCompare(b.route));
    return { stop: describe(stop), ...about(found), services };
  }

  /** Direct services between two places, using any stop a short walk away. */
  async function journey(fromId, toId) {
    const [from, to] = await Promise.all([findStop(fromId), findStop(toId)]);
    if (metresBetween(from[3], from[4], to[3], to[4]) <= WALK_METRES) throw new BadStop('Those two places are a short walk apart.');
    const { byId, byPlace } = await lookups();
    const nearby = (await stops()).filter((stop) => metresBetween(from[3], from[4], stop[3], stop[4]) <= WALK_METRES).map((stop) => stop[0]);
    const found = await context();

    const best = new Map(); // one entry per trip, using the stops with least walking
    for (const { service, best: leaves, shown } of await departures(nearby, found)) {
      const { points, place } = service;
      let alight = null;
      for (let index = place + 1; index < points.length; index += 1) {
        if (points[index][1] === null) continue;
        const metres = metresBetween(to[3], to[4], points[index][1], points[index][2]);
        if (metres <= WALK_METRES && (!alight || metres < alight.metres)) alight = { index, metres };
      }
      if (!alight) continue;
      const boardAt = byId.get(service.stopId);
      const walkFrom = metresBetween(from[3], from[4], boardAt[3], boardAt[4]);
      const walking = walkFrom + alight.metres;
      if (Math.ceil(walkFrom / WALK_SPEED) > leaves - service.minutesNow) continue; // it would be gone
      if (best.has(shown.id) && best.get(shown.id).walking <= walking) continue;
      const rides = points[alight.index][3] - points[place][3];
      const minutes = (metres) => Math.ceil(metres / WALK_SPEED);
      const [, latitude, longitude] = points[alight.index];
      best.set(shown.id, {
        walking, done: leaves - service.minutesNow + rides + minutes(alight.metres),
        shown: {
          ...shown, rideMinutes: rides, arrives: toClock(leaves + rides), stops: alight.index - place,
          board: { ...describe(boardAt), walkMinutes: minutes(walkFrom) },
          alight: { ...describe(byPlace.get(`${latitude},${longitude}`) ?? to), walkMinutes: minutes(alight.metres) },
        },
      });
    }
    const services = [...best.values()].sort((a, b) => a.done - b.done).map(({ shown }) => shown);
    return { from: describe(from), to: describe(to), ...about(found), services };
  }

  return { stops, board, journey };
}
