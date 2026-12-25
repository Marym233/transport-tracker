// Reads Irish Rail's public feed and turns its XML into plain objects.
// https://api.irishrail.ie/realtime/
import { near, toFeedDate, toIsoDate, toMinutes } from './time.js';

const BASE = 'https://api.irishrail.ie/realtime/realtime.asmx';
const TIMEOUT_MS = 10000;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (text) => text.replace(/&(#\d+|#x[\da-f]+|\w+);/gi, (whole, name) => {
  if (name[0] !== '#') return ENTITIES[name] ?? whole;
  return String.fromCodePoint(name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
});

/** The feed is flat: a list of records, each a list of simple fields. */
export function parseRecords(xml, recordName) {
  // During faults a server can answer 200 with an error page. Don't mistake
  // that for "there are no trains".
  if (!xml.includes('<ArrayOf')) throw new Error('Irish Rail sent something that is not train data');
  const records = xml.match(new RegExp(`<${recordName}>[\\s\\S]*?</${recordName}>`, 'g')) ?? [];
  return records.map((record) => {
    const fields = {};
    for (const [, name, value] of record.matchAll(/<(\w+)>([^<]*)<\/\1>/g)) fields[name] = decode(value).trim();
    return fields;
  });
}

/** One train's journey on one day: every point it passes, in order. */
export function parseJourney(xml) {
  const rows = parseRecords(xml, 'objTrainMovements');
  if (!rows.length) return null;
  rows.sort((a, b) => Number(a.LocationOrder) - Number(b.LocationOrder));

  const first = rows[0];
  const start = toMinutes(first.ScheduledDeparture);
  let previous = start;
  const points = rows.map((row, index) => {
    const isFirst = index === 0;
    const isLast = index === rows.length - 1;
    // The feed writes 00:00:00 for "no arrival at the first stop" and "no
    // departure from the last", so those must not be read as midnight.
    const scheduledArrival = isFirst ? null : near(toMinutes(row.ScheduledArrival), previous);
    const scheduledDeparture = isLast ? null : near(toMinutes(row.ScheduledDeparture), previous);
    const scheduled = scheduledArrival ?? scheduledDeparture;
    previous = scheduled ?? previous;
    return {
      code: row.LocationCode,
      name: row.LocationFullName || row.LocationCode,
      // O origin, S stop, T passes without stopping, D destination,
      // C cancelled (not in Irish Rail's documentation, seen in the data).
      type: row.LocationType,
      scheduled,
      scheduledDeparture,
      arrived: near(toMinutes(row.Arrival), scheduled),
      departed: near(toMinutes(row.Departure), scheduled),
    };
  });
  return {
    code: first.TrainCode, date: toIsoDate(first.TrainDate),
    origin: first.TrainOrigin, destination: first.TrainDestination,
    start, points,
  };
}

/** The trains Irish Rail lists for a station. */
export function parseStationBoard(xml) {
  return parseRecords(xml, 'objStationData').map((row) => {
    const isOrigin = row.Locationtype === 'O';
    const isDestination = row.Locationtype === 'D';
    const originTime = toMinutes(row.Origintime);
    const pick = (arrival, departure) => near(toMinutes(isOrigin ? departure : arrival), originTime);
    return {
      code: row.Traincode, date: toIsoDate(row.Traindate),
      origin: row.Origin, destination: row.Destination,
      direction: row.Direction, type: row.Traintype,
      isDestination,
      scheduled: pick(row.Scharrival, row.Schdepart),
      expected: pick(row.Exparrival, row.Expdepart),
      lastLocation: row.Lastlocation || null,
    };
  });
}

export function parseStations(xml) {
  // Some stations, such as Adamstown, have several codes. Show them once.
  const byName = new Map();
  for (const { StationCode: code, StationDesc: name } of parseRecords(xml, 'objStation')) {
    const station = byName.get(name) ?? { code, name, codes: [] };
    if (!station.codes.includes(code)) station.codes.push(code);
    byName.set(name, station);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

async function get(operation, query, fetcher) {
  const response = await fetcher(`${BASE}/${operation}?${new URLSearchParams(query)}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Irish Rail answered with error ${response.status}`);
  return response.text();
}

export function irishRail(fetcher = fetch) {
  return {
    stations: async () => parseStations(await get('getAllStationsXML', {}, fetcher)),
    board: async (station, minutes) => parseStationBoard(
      await get('getStationDataByCodeXML_WithNumMins', { StationCode: station, NumMins: minutes }, fetcher)),
    journey: async (train, date) => parseJourney(
      await get('getTrainMovementsXML', { TrainId: train, TrainDate: toFeedDate(date) }, fetcher)),
  };
}
