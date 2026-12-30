import test from 'node:test';
import assert from 'node:assert/strict';
import { convertTimetable, shardOf, splitCsv } from '../src/timetable.js';
import { parseLive } from '../src/nta.js';
import { BadStop, createTransit } from '../src/transit.js';

// A made-up town. Stops A to D are about 1 km apart, going north.
const FILES = {
  'agency.txt': ['\uFEFFagency_id,agency_name', '1,Dublin Bus'],
  'routes.txt': ['route_id,agency_id,route_short_name,route_long_name,route_type', 'r4,1,4,,3', 'boat,1,B,,4'],
  'calendar.txt': ['service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date',
    'daily,1,1,1,1,1,1,1,20260101,20271231', 'monday,1,0,0,0,0,0,0,20260101,20271231'],
  'calendar_dates.txt': ['service_id,date,exception_type', 'daily,20261231,2'],
  'trips.txt': ['route_id,service_id,trip_id,trip_headsign', 'r4,daily,t1,"Town, North"', 'r4,daily,late,Night bus', 'r4,monday,mon,Monday only',
    ...[1, 2, 3, 4, 5].map((n) => `r4,daily,other${n},Elsewhere`)],
  'stop_times.txt': ['trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type',
    ...['t1,10:00:00', 'late,24:20:00', 'mon,10:01:00'].flatMap((start) => {
      const [id, time] = start.split(','); const [hour, minute] = time.split(':').map(Number);
      return ['A', 'B', 'C', 'D'].map((stop, index) => {
        const at = `${hour}:${String(minute + index * 5).padStart(2, '0')}:00`;
        return `${id},${at},${at},${stop},${index + 1},0`;
      });
    })],
  'stops.txt': ['stop_id,stop_code,stop_name,stop_lat,stop_lon', ...['A', 'B', 'C', 'D'].map((id, index) => `${id},${index + 1},Stop ${id},${53.3 + index * 0.009},-6.26`)],
};
const zip = { lines: (name) => FILES[name] };
const made = await convertTimetable(zip, '2026-12-30');

const read = async (name) => {
  if (name === 'index.json.gz') return made.index;
  if (name === 'stops.json.gz') return made.stops;
  const [kind, number] = name.replace('.json.gz', '').split('/');
  return (kind === 'stops' ? made.stopShards : made.patternShards)[number];
};
const NOW = 1_800_000_000;
const header = { timestamp: String(NOW - 20) };
const trip = (id, date = '20261230') => ({ trip_id: id, start_date: date, route_id: 'r4' });
const position = (latitude, secondsOld = 40, id = 't1') => ({ vehicle: { trip: trip(id), position: { latitude, longitude: -6.26 }, timestamp: String(NOW - secondsOld) } });
const others = [1, 2, 3, 4, 5].map((n) => ({ trip_update: { trip: trip(`other${n}`), stop_time_update: [] } }));

const tracked = [1, 2, 3, 4, 5].map((n) => position(53.3, 40, `other${n}`));

function at(clockTime, { updates = [], vehicles = [], date = '2026-12-30', live = true, feedHeader = header } = {}) {
  const [hours, minutes] = clockTime.split(':').map(Number);
  return createTransit({
    read, now: () => ({ date, minutes: hours * 60 + minutes }), clock: () => NOW * 1000,
    live: live ? async () => parseLive({ header: feedHeader, entity: [...others, ...updates] }, { header: feedHeader, entity: [...tracked, ...vehicles] }) : null,
  });
}
const first = async (transit, stop = 'C') => (await transit.board(stop)).services[0];

test('reads quoted cells', () => assert.deepEqual(splitCsv('a,"b, ""c""",d'), ['a', 'b, "c"', 'd']));

test('keeps only days a service runs, and skips other kinds of transport', () => {
  assert.equal(made.index.routes.length, 1);
  const [, days] = made.stopShards[shardOf('A')].A.find((row) => row[4] === 't1');
  assert.equal(days & 0b111, 0b101); // runs on the 30th, not the 31st, then again
  assert.equal(made.stopShards[shardOf('D')].D, undefined); // nobody boards at the last stop
});

test('without a key, times are only planned', async () => {
  const board = await at('10:02', { live: false }).board('C');
  assert.equal(board.live, 'off');
  assert.equal(board.services.length, 1); // not the Monday bus
  assert.deepEqual([board.services[0].label, board.services[0].dueIn, board.services[0].destination], ['timetable', 8, 'Town, North']);
});

test('a bus sending its position is on its way, with distance and age', async () => {
  const bus = await first(at('10:03', { updates: [{ trip_update: { trip: trip('t1'), stop_time_update: [{ stop_sequence: 2, departure: { delay: 180 } }] } }], vehicles: [position(53.303)] }));
  assert.equal(bus.label, 'live');
  assert.equal(bus.expected, '10:13');
  assert.equal(bus.position.stopsAway, 2);
  assert.ok(Math.abs(bus.position.metres - 1668) < 10);
  assert.equal(bus.position.secondsOld, 40);
});

test('an old position is never called on its way', async () => {
  assert.equal((await first(at('10:08', { vehicles: [position(53.309, 900)] }))).label, 'lost');
});

test('a bus that has passed your stop is not shown', async () => {
  assert.equal(await first(at('10:09', { vehicles: [position(53.327)] })), undefined);
});

test('a bus nobody is tracking may not be coming', async () => {
  assert.equal((await first(at('10:09'))).label, 'timetable'); // it only set off 9 minutes ago
  assert.equal((await first(at('10:10'))).label, 'ghost');
});

test('silence means nothing when the feed itself is old or broken', async () => {
  const old = await at('10:10', { feedHeader: { timestamp: String(NOW - 900) } }).board('C');
  assert.deepEqual([old.live, old.services[0].label], ['down', 'timetable']);
});

test('a predicted time without a bus is never called on its way', async () => {
  const updates = [{ trip_update: { trip: trip('t1'), stop_time_update: [{ stop_sequence: 1, departure: { delay: 60 } }] } }];
  assert.equal((await first(at('09:50', { updates }))).label, 'waiting'); // not due to set off until 10:00
  const phantom = await first(at('10:10', { updates }));
  assert.deepEqual([phantom.label, phantom.expected], ['ghost', '10:11']);
});

test('nothing is claimed about a company that sends no positions', async () => {
  const { services } = await createTransit({
    read, now: () => ({ date: '2026-12-30', minutes: 590 }), clock: () => NOW * 1000,
    live: async () => parseLive({ header, entity: [] }, { header, entity: [] }),
  }).board('C');
  assert.equal(services[0].label, 'timetable');
  assert.match(services[0].reason, /isn’t sending live positions/);
});

test('a bus parked at its first stop has not set off', async () => {
  assert.equal((await first(at('09:58', { vehicles: [position(53.3)] }))).label, 'waiting');
});

test('a route that passes a place twice uses the time to tell which', async () => {
  // Out and back: the last stop is beside the first.
  const files = { ...FILES, 'stops.txt': FILES['stops.txt'].map((line) => (line.startsWith('D,') ? 'D,4,Stop D,53.3,-6.26' : line)) };
  const loop = await convertTimetable({ lines: (name) => files[name] }, '2026-12-30');
  const parts = { 'index.json.gz': loop.index, 'stops.json.gz': loop.stops };
  const board = (minutes) => createTransit({
    read: async (name) => parts[name] ?? loop[name.startsWith('stops') ? 'stopShards' : 'patternShards'][Number(/\d+/.exec(name)[0])],
    now: () => ({ date: '2026-12-30', minutes }), clock: () => NOW * 1000,
    live: async () => parseLive({ header, entity: [] }, { header, entity: [position(53.3)] }),
  }).board('C');
  assert.equal((await board(600)).services[0].position.stopsAway, 2);
  assert.equal((await board(614)).services.length, 0);
});

test('a refused request is not repeated for a minute, and keeps fresh data', async () => {
  let calls = 0; let time = NOW * 1000;
  const transit = createTransit({
    read, now: () => ({ date: '2026-12-30', minutes: 603 }), clock: () => time,
    live: async () => { calls += 1; if (calls > 1) throw new Error('429'); return parseLive({ header, entity: [] }, { header, entity: [] }); },
  });
  await transit.board('C');
  time += 61000;
  assert.equal((await transit.board('C')).live, 'on');
  await transit.board('C');
  assert.equal(calls, 2);
});

test('cancelled trips and skipped stops are cancelled', async () => {
  const cancelled = { trip_update: { trip: { ...trip('t1'), schedule_relationship: 'CANCELED' } } };
  const skipped = { trip_update: { trip: trip('t1'), stop_time_update: [{ stop_sequence: 3, schedule_relationship: 'SKIPPED' }] } };
  for (const update of [cancelled, skipped]) assert.equal((await first(at('10:03', { updates: [update] }))).label, 'cancelled');
});

test('says so when the timetable has run out, instead of "no buses"', async () => {
  await assert.rejects(at('10:00', { date: '2027-01-13', live: false }).board('C'), /run out/);
  assert.ok(await at('10:00', { date: '2027-01-12', live: false }).board('C'));
});

test('finds last night’s bus after midnight', async () => {
  const bus = await first(at('00:22', { date: '2026-12-31', live: false }));
  assert.deepEqual([bus.destination, bus.dueIn, bus.scheduled], ['Night bus', 8, '00:30']);
});

test('a journey says where to get on and off, and only goes forwards', async () => {
  const transit = at('09:50', { live: false });
  const { services } = await transit.journey('A', 'C');
  assert.equal(services.length, 1);
  assert.deepEqual([services[0].board.name, services[0].alight.name, services[0].rideMinutes, services[0].arrives], ['Stop A', 'Stop C', 10, '10:10']);
  assert.equal((await transit.journey('C', 'A')).services.length, 0);
  assert.equal(made.stops[0].at(-1), 'Town, North');
  await assert.rejects(transit.journey('A', 'A'), BadStop);
  await assert.rejects(transit.board('nope'), BadStop);
});
