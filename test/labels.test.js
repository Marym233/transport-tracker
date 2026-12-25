import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { measureCoverage, trackedPlaces } from '../src/coverage.js';
import { judge } from '../src/labels.js';
import { toMinutes } from '../src/time.js';

const data = async (name) => JSON.parse(await readFile(new URL(`../data/${name}`, import.meta.url), 'utf8'));
const replay = await data('replay.json');
const tracked = trackedPlaces((await data('coverage.json')).places);
const train = (code) => replay.journeys.find((journey) => journey.code === code);
const at = toMinutes;

// A made-up train: leaves A at 100, then a stop every 5 minutes.
const everywhere = new Set(['A', 'B', 'C', 'D', 'E', 'F']);
const line = (recorded = {}, types = {}) => ({ code: 'T1', origin: 'A', start: 100,
  points: [...everywhere].map((code, index) => ({ code, name: code, type: types[code] ?? 'S',
    scheduled: 100 + index * 5, scheduledDeparture: 100 + index * 5, arrived: null, departed: recorded[code] ?? null })) });

test('REAL: E801 on 24 Dec 2026 was never recorded, so it becomes a possible ghost', () => {
  assert.equal(judge(train('E801'), ['PERSE'], at('06:05'), tracked).label, 'timetable'); // not due out yet
  assert.equal(judge(train('E801'), ['PERSE'], at('06:15'), tracked).label, 'timetable'); // too soon to say
  assert.equal(judge(train('E801'), ['PERSE'], at('06:45'), tracked).label, 'ghost');
});

test('REAL: E802 the same morning was running normally', () => {
  assert.equal(judge(train('E802'), ['PERSE'], at('07:00'), tracked).label, 'live');
});

test('the future is never used', () => {
  const journey = line({ A: 100, B: 105, C: 110 });
  assert.equal(judge(journey, ['F'], 99, everywhere).label, 'timetable');
  assert.equal(judge(journey, ['F'], 106, everywhere).seen.name, 'B');
});

test('silence where nothing is ever recorded proves nothing', () => {
  assert.equal(judge(line(), ['F'], 125, new Set()).label, 'timetable');
  assert.equal(judge(line(), ['F'], 125, new Set(['A'])).label, 'timetable'); // one silent point isn't enough
  assert.equal(judge(line(), ['F'], 125, everywhere).label, 'ghost');
});

test('a train that goes quiet has lost its signal', () => {
  assert.equal(judge(line({ A: 100, B: 105 }), ['F'], 126, everywhere).label, 'lost');
});

test('a late train is given its delay before being called lost', () => {
  assert.equal(judge(line({ A: 120, B: 125 }), ['F'], 135, everywhere).label, 'live');
});

test('a cancelled stop is reported even while the train is moving', () => {
  assert.equal(judge(line({ A: 100 }, { F: 'C' }), ['F'], 102, everywhere).label, 'cancelled');
  assert.equal(judge(line({ A: 100 }, { F: 'C' }), ['C'], 102, everywhere).label, 'live');
});

test('a train that has gone is marked as passed', () => {
  assert.equal(judge(line({ A: 100, B: 105 }), ['B'], 106, everywhere).passed, true);
  assert.equal(judge(line({ A: 100, C: 110 }), ['B'], 111, everywhere).passed, true); // B itself missed it
  assert.equal(judge(line({ A: 100 }), ['B'], 104, everywhere).passed, false);
});

test('coverage ignores unrecorded trains, cancelled stops and small samples', () => {
  const counts = measureCoverage([line({ A: 1, B: 1 }), line({ A: 1, B: 1 }), line({ A: 1 }, { B: 'C' }), line()]);
  assert.deepEqual(counts.A, { trains: 3, recorded: 3 });
  assert.deepEqual(counts.B, { trains: 2, recorded: 2 });
  assert.deepEqual([...trackedPlaces(counts)], ['A']);
});
