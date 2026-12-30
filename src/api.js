// Answers the app's questions. It knows nothing about web servers: a request
// goes in as plain data and an answer comes out. In step 2 the same function
// can sit behind AWS Lambda without changes.
import { createCache, inBatches } from './cache.js';
import { judge } from './labels.js';
import { addDays, irishNow, minutesInto, toClock, toMinutes } from './time.js';

const SECOND = 1000;
const WINDOW = 60;        // minutes ahead shown on the board
const HISTORY_DAYS = 7;
const SAME_TRAIN = 15;    // minutes the start time may differ between days
const AT_ONCE = 4;

class BadRequest extends Error {}

export function createApi({ feed, stations, tracked, replay, now = irishNow, clock = Date.now }) {
  const cached = createCache({ clock });
  const byCode = new Map(stations.map((station) => [station.code, station]));
  const stopAt = (journey, { codes }) => journey.points.findIndex((point) => codes.includes(point.code) && point.type !== 'T');

  const journeyFor = (train, date) => {
    const past = date < now().date;
    return cached(`journey ${train} ${date}`, past ? 6 * 3600 * SECOND : 45 * SECOND, () => feed.journey(train, date));
  };

  const checkStation = (code) => {
    if (!byCode.has(code)) throw new BadRequest('Unknown station.');
    return byCode.get(code);
  };

  function row(train, verdict, scheduled, expected, minutesNow) {
    const showExpected = verdict.label === 'live' || verdict.label === 'lost';
    const best = showExpected ? expected : scheduled;
    return {
      train: train.code, date: train.date, origin: train.origin, destination: train.destination,
      label: verdict.label, reason: verdict.reason,
      scheduled: toClock(scheduled),
      expected: showExpected ? toClock(expected) : null,
      late: showExpected ? Math.round(expected - scheduled) : null,
      dueIn: Math.floor(best - minutesNow),
      lastSeen: verdict.seen ? {
        name: verdict.seen.name, departed: verdict.seen.departed,
        minutesAgo: Math.max(0, Math.floor(minutesNow - verdict.seen.at)),
      } : null,
    };
  }
  const byTime = (a, b) => a.dueIn - b.dueIn || a.train.localeCompare(b.train);

  async function liveBoard(station) {
    const { value: listed, at } = await cached(`board ${station.code}`, 20 * SECOND, async () =>
      (await inBatches(station.codes, AT_ONCE, (code) => feed.board(code, WINDOW))).flat());
    const time = now();
    const rows = await inBatches(listed.filter((train) => !train.isDestination && train.scheduled !== null), AT_ONCE, async (train) => {
      const minutesNow = minutesInto(train.date, time);
      let verdict;
      try {
        verdict = judge((await journeyFor(train.code, train.date)).value, station.codes, minutesNow, tracked);
      } catch {
        // One missing journey must not blank the whole board.
        verdict = { label: 'timetable', reason: 'Tracking for this train could not be loaded just now.' };
      }
      if (verdict.passed) return null;
      return row(train, verdict, train.scheduled, train.expected ?? train.scheduled, minutesNow);
    });
    return { mode: 'live', name: station.name, date: time.date, time: toClock(time.minutes),
      ageSeconds: Math.max(0, Math.round((clock() - at) / SECOND)), trains: rows.filter(Boolean).sort(byTime) };
  }

  /** Rebuilds a past board using only what had been recorded by that minute. */
  function replayBoard(station, clockTime) {
    const minutesNow = toMinutes(clockTime);
    if (minutesNow === null || minutesNow >= 1440) throw new BadRequest('Time must look like 08:30.');
    const trains = [];
    for (const journey of replay.journeys) {
      const at = stopAt(journey, station);
      if (at < 0 || at === journey.points.length - 1) continue;
      const { scheduled } = journey.points[at];
      const verdict = judge(journey, station.codes, minutesNow, tracked);
      if (verdict.passed) continue;
      // The saved predictions were final ones, made with hindsight. So carry
      // forward the delay at the last sighting instead.
      const expected = Math.max(scheduled + Math.max(0, verdict.seen?.late ?? 0), verdict.seen ? minutesNow : 0);
      const due = verdict.seen ? expected : scheduled;
      if (due < minutesNow - 15 || scheduled > minutesNow + WINDOW) continue;
      trains.push(row(journey, verdict, scheduled, expected, minutesNow));
    }
    return { mode: 'replay', name: station.name, date: replay.date, time: toClock(minutesNow), trains: trains.sort(byTime) };
  }

  /** How late the same train was at this station on recent days. */
  async function history(train, date, station) {
    const today = (replay?.date === date && replay.journeys.find((journey) => journey.code === train))
      || (await journeyFor(train, date)).value;
    if (!today) return { days: [], typical: null };
    const dates = Array.from({ length: HISTORY_DAYS }, (_, index) => addDays(date, -index - 1));
    const days = await inBatches(dates, AT_ONCE, async (day) => {
      let journey;
      try { journey = (await journeyFor(train, day)).value; } catch { return { date: day, result: 'unavailable' }; }
      if (!journey) return { date: day, result: 'did not run' };
      // Codes are reused, so the same code can be a different train.
      const same = journey.origin === today.origin && journey.destination === today.destination
        && Math.abs(journey.start - today.start) <= SAME_TRAIN;
      if (!same) return { date: day, result: 'different train' };
      const stop = journey.points[stopAt(journey, station)];
      if (!stop) return { date: day, result: 'did not stop here' };
      const [actual, planned] = stop.arrived !== null && stop.scheduled !== null && stop !== journey.points[0]
        ? [stop.arrived, stop.scheduled] : [stop.departed, stop.scheduledDeparture];
      if (actual === null || planned === null) return { date: day, result: stop.type === 'C' ? 'cancelled' : 'not recorded' };
      return { date: day, result: 'recorded', late: Math.round(actual - planned) };
    });
    const late = days.filter((day) => day.result === 'recorded').map((day) => day.late).sort((a, b) => a - b);
    const middle = Math.floor(late.length / 2);
    // Fewer than three days is an anecdote, not a pattern.
    const typical = late.length < 3 ? null
      : Math.round(late.length % 2 ? late[middle] : (late[middle - 1] + late[middle]) / 2);
    return { days, typical };
  }

  async function answer(path, query) {
    if (path === '/api/stations') return { stations, replayDate: replay?.date ?? null };
    if (path === '/api/board') {
      const station = checkStation(query.station);
      return query.replay ? replayBoard(station, query.replay) : liveBoard(station);
    }
    if (path === '/api/history') {
      if (!/^[A-Z]\d{1,4}$/.test(query.train ?? '')) throw new BadRequest('Unknown train.');
      if (!/^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(query.date ?? '')) throw new BadRequest('Unknown date.');
      return history(query.train, query.date, checkStation(query.station));
    }
    return null;
  }

  // Seconds that an answer may be shared between people.
  const shareFor = (path, query) => (path === '/api/board' && !query.replay ? 15 : path === '/api/history' ? 600 : 3600);

  return async function handle(path, query = {}) {
    try {
      const body = await answer(path, query);
      return body ? { status: 200, body, maxAge: shareFor(path, query) } : { status: 404, body: { error: 'Not found.' } };
    } catch (error) {
      if (error instanceof BadRequest) return { status: 400, body: { error: error.message } };
      console.error(error);
      return { status: 502, body: { error: 'Irish Rail’s live feed isn’t answering. Try again in a minute.' } };
    }
  };
}
