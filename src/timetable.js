// Turns the national timetable (GTFS) into small files the app can read fast.
import { addDays } from './time.js';

export const SHARDS = 256;
export const DAYS = 14;
const MODES = { 0: 'luas', 2: 'train', 3: 'bus' };

/** Which of the small files holds this stop or pattern. */
export function shardOf(id) {
  let hash = 0;
  for (const letter of String(id)) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
  return hash % SHARDS;
}

export function splitCsv(line) {
  if (!line.includes('"')) return line.split(',');
  const cells = [];
  let cell = ''; let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const letter = line[i];
    if (quoted && letter === '"' && line[i + 1] === '"') { cell += '"'; i += 1; }
    else if (letter === '"') quoted = !quoted;
    else if (letter === ',' && !quoted) { cells.push(cell); cell = ''; }
    else cell += letter;
  }
  cells.push(cell);
  return cells;
}

async function* rows(lines) {
  let columns = null;
  for await (const line of lines) {
    if (!columns) { columns = splitCsv(line.replace(/^\uFEFF/, '')); continue; }
    if (!line) continue;
    const cells = splitCsv(line);
    yield Object.fromEntries(columns.map((name, index) => [name, cells[index] ?? '']));
  }
}

const compact = (isoDate) => isoDate.replaceAll('-', '');

/** For each service, a number whose bits say which of the next days it runs. */
async function runningDays(zip, firstDate) {
  const dates = Array.from({ length: DAYS }, (_, index) => addDays(firstDate, index));
  const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const services = new Map();
  for await (const row of rows(zip.lines('calendar.txt'))) {
    let bits = 0;
    dates.forEach((date, index) => {
      const weekday = weekdays[new Date(`${date}T00:00:00Z`).getUTCDay()];
      if (row[weekday] === '1' && compact(date) >= row.start_date && compact(date) <= row.end_date) bits |= 1 << index;
    });
    services.set(row.service_id, bits);
  }
  // Exceptions: 1 adds a day, such as a special event. 2 removes one, such as a holiday.
  const position = new Map(dates.map((date, index) => [compact(date), index]));
  for await (const row of rows(zip.lines('calendar_dates.txt'))) {
    if (!position.has(row.date)) continue;
    const bit = 1 << position.get(row.date);
    const bits = services.get(row.service_id) ?? 0;
    services.set(row.service_id, row.exception_type === '1' ? bits | bit : bits & ~bit);
  }
  return services;
}

const toMinute = (time) => {
  const [hours, minutes] = time.split(':');
  return Number(hours) * 60 + Number(minutes);
};

/**
 * @param zip        from openZip
 * @param firstDate  first day to include, "2026-12-30"
 * @returns the small files' contents. A departure is
 *   [minute, days, route, headsign, trip id, place in the pattern, pattern]
 */
export async function convertTimetable(zip, firstDate) {
  const companies = {};
  for await (const row of rows(zip.lines('agency.txt'))) companies[row.agency_id] = row.agency_name.split(' – ').at(-1);

  const routes = []; const routeIndex = new Map();
  for await (const row of rows(zip.lines('routes.txt'))) {
    const mode = MODES[row.route_type];
    if (!mode) continue;
    routeIndex.set(row.route_id, routes.length);
    routes.push({ id: row.route_id, name: row.route_short_name || row.route_long_name, company: row.agency_id, mode });
  }

  const services = await runningDays(zip, firstDate);
  const headsigns = []; const headsignIndex = new Map();
  const trips = new Map();
  for await (const row of rows(zip.lines('trips.txt'))) {
    const route = routeIndex.get(row.route_id);
    const days = services.get(row.service_id) ?? 0;
    if (route === undefined || !days) continue;
    if (!headsignIndex.has(row.trip_headsign)) { headsignIndex.set(row.trip_headsign, headsigns.length); headsigns.push(row.trip_headsign); }
    trips.set(row.trip_id, { route, days, headsign: headsignIndex.get(row.trip_headsign), calls: [] });
  }

  const columns = {};
  let header = true; let lastId = null; let trip = null;
  for await (const line of zip.lines('stop_times.txt')) {
    if (header) { splitCsv(line.replace(/^\uFEFF/, '')).forEach((name, index) => { columns[name] = index; }); header = false; continue; }
    // Millions of lines, and most are for days we skip. So check the trip first.
    const id = line.slice(0, line.indexOf(','));
    if (id !== lastId) { lastId = id; trip = trips.get(id); }
    if (!trip) continue;
    const cells = splitCsv(line);
    trip.calls.push({
      stop: cells[columns.stop_id], sequence: Number(cells[columns.stop_sequence]),
      minute: toMinute(cells[columns.departure_time] || cells[columns.arrival_time]),
      boards: cells[columns.pickup_type] !== '1',
    });
  }

  const departures = new Map(); const patterns = []; const patternIndex = new Map();
  for (const [id, { route, days, headsign, calls }] of trips) {
    calls.sort((a, b) => a.sequence - b.sequence);
    const start = calls[0]?.minute;
    const key = calls.map((call) => `${call.stop}:${call.sequence}:${call.minute - start}`).join('|');
    if (!patternIndex.has(key)) {
      patternIndex.set(key, patterns.length);
      patterns.push(calls.map((call) => [call.stop, call.sequence, call.minute - start]));
    }
    calls.forEach((call, place) => {
      if (!call.boards || place === calls.length - 1) return; // nobody can get on here
      if (!departures.has(call.stop)) departures.set(call.stop, []);
      departures.get(call.stop).push([call.minute, days, route, headsign, id, place, patternIndex.get(key)]);
    });
  }

  // Which kinds of transport use each stop, so a search can be narrowed.
  const modes = new Map();
  for (const { route, calls } of trips.values()) {
    for (const { stop } of calls) {
      if (!modes.has(stop)) modes.set(stop, new Set());
      modes.get(stop).add(routes[route].mode);
    }
  }
  const stops = {};
  for await (const row of rows(zip.lines('stops.txt'))) {
    if (modes.has(row.stop_id)) stops[row.stop_id] = [row.stop_code, row.stop_name, Number(Number(row.stop_lat).toFixed(5)), Number(Number(row.stop_lon).toFixed(5))];
  }

  // Where most services from a stop go. It shows which side of the road it's on.
  const towards = (stop) => {
    const counts = new Map();
    for (const [, , , headsign] of departures.get(stop) ?? []) counts.set(headsign, (counts.get(headsign) ?? 0) + 1);
    const [most] = [...counts].sort((a, b) => b[1] - a[1]);
    return most ? headsigns[most[0]] : '';
  };

  const stopShards = Array.from({ length: SHARDS }, () => ({}));
  for (const [stop, list] of departures) stopShards[shardOf(stop)][stop] = list.sort((a, b) => a[0] - b[0]);
  // Positions are stored with each pattern, so one small file answers "how far".
  const patternShards = Array.from({ length: SHARDS }, () => ({}));
  patterns.forEach((pattern, index) => {
    patternShards[shardOf(index)][index] = pattern.map(([stop, sequence, after]) => [sequence, ...(stops[stop]?.slice(2) ?? [null, null]), after]);
  });

  return {
    index: { firstDate, days: DAYS, companies, routes, headsigns },
    stops: Object.entries(stops).map(([id, stop]) => [id, ...stop, [...modes.get(id)].sort().join(' '), towards(id)]),
    stopShards, patternShards, trips: trips.size,
  };
}
