// Turns one answer from Irish Rail's "current trains" list into rows to keep.
// That single answer covers every running train in the country.
import { parseRecords } from './irishrail.js';
import { toIsoDate } from './time.js';

const KEEP_DAYS = 90;
const STATUS = { N: 'not started', R: 'running', T: 'finished' };

// The message has several lines, separated by a backslash and an "n":
//   A226 / 19:00 - Dublin Heuston to Cork (13 mins late) / Departed Newbridge next stop Portlaoise
export function parsePositions(xml) {
  return parseRecords(xml, 'objTrainPositions').map((row) => {
    const [, journey = '', event = ''] = (row.PublicMessage ?? '').split('\\n').map((line) => line.trim());
    const late = /\((-?\d+) mins? late\)/.exec(journey);
    // The feed sends 0, 0 when it doesn't know where a train is.
    const latitude = Number(row.TrainLatitude) || null;
    const longitude = Number(row.TrainLongitude) || null;
    return {
      train: row.TrainCode, date: toIsoDate(row.TrainDate),
      status: STATUS[row.TrainStatus] ?? 'unknown',
      journey: journey.replace(/\s*\(-?\d+ mins? late\)/, '').replace(/^\d\d:\d\d - /, ''),
      late: late ? Number(late[1]) : null,
      event,
      latitude, longitude,
    };
  }).filter((position) => position.train && position.date);
}

/**
 * The rows worth writing: running or finished trains whose news has changed.
 * `remembered` only saves money. If it is lost, a few rows are written again,
 * and nothing goes missing.
 */
export function changedRows(positions, remembered, observedAt) {
  const expiresAt = Math.floor(Date.parse(observedAt) / 1000) + KEEP_DAYS * 86400;
  const rows = [];
  for (const position of positions) {
    if (position.status === 'not started') continue;
    const key = `${position.date}#${position.train}`;
    const news = `${position.status}|${position.late}|${position.event}`;
    if (remembered.get(key) === news) continue;
    const { train, date, ...details } = position;
    rows.push({ key, news, item: { trackedId: `rail#${key}`, observedAt, service: 'rail', train, date, ...details, expiresAt } });
  }
  return rows;
}
