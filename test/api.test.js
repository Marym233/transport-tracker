import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../src/api.js';
import { createCache, inBatches } from '../src/cache.js';

const stations = [{ code: 'AAA', name: 'Alpha', codes: ['AAA'] }, { code: 'BBB', name: 'Beta', codes: ['BBB', 'BB2'] }];
const point = (code, scheduled, actual = null) => ({ code, name: code, type: 'S', scheduled, scheduledDeparture: scheduled, arrived: actual, departed: actual });
const journey = (extra = {}) => ({ code: 'E1', date: '2027-01-05', origin: 'Alpha', destination: 'Beta', start: 600, points: [point('AAA', 600, 602), point('BBB', 620), point('CCC', 640)], ...extra });
const listed = { code: 'E1', date: '2027-01-05', origin: 'Alpha', destination: 'Beta', isDestination: false, scheduled: 620, expected: 623 };
const api = (feed, extra = {}) => createApi({ feed, stations, tracked: new Set(), replay: null, now: () => ({ date: '2027-01-05', minutes: 610 }), ...extra });

test('builds a live board', async () => {
  const { status, body } = await api({ board: async (code) => (code === 'BB2' ? [listed] : []), journey: async () => journey() })('/api/board', { station: 'BBB' });
  assert.equal(status, 200);
  const [train] = body.trains;
  assert.deepEqual([train.label, train.scheduled, train.expected, train.late, train.dueIn, train.lastSeen.minutesAgo], ['live', '10:20', '10:23', 3, 13, 8]);
});

test('without a live position, it never shows a predicted time', async () => {
  const { body } = await api({ board: async (code) => (code === 'BB2' ? [listed] : []), journey: async () => null })('/api/board', { station: 'BBB' });
  assert.deepEqual([body.trains[0].label, body.trains[0].expected, body.trains[0].late], ['timetable', null, null]);
});

test('one failed journey does not break the board', async () => {
  const { status, body } = await api({ board: async () => [listed], journey: async () => { throw new Error('down'); } })('/api/board', { station: 'BBB' });
  assert.equal(status, 200);
  assert.equal(body.trains[0].label, 'timetable');
});

test('hides trains that have gone or that end here', async () => {
  const { body } = await api({ board: async () => [{ ...listed, isDestination: true }, listed], journey: async () => journey() })('/api/board', { station: 'AAA' });
  assert.equal(body.trains.length, 0);
});

test('reports a feed failure and bad questions', async (t) => {
  t.mock.method(console, 'error', () => {});
  const handle = api({ board: async () => { throw new Error('secret detail'); } });
  const failed = await handle('/api/board', { station: 'AAA' });
  assert.equal(failed.status, 502);
  assert.doesNotMatch(failed.body.error, /secret/);
  assert.equal((await handle('/api/board', { station: '../x' })).status, 400);
  assert.equal((await handle('/api/history', { station: 'AAA', train: 'E1&x', date: '2027-01-05' })).status, 400);
  assert.equal((await handle('/api/nothing')).status, 404);
});

test('history only compares the same train', async () => {
  const days = {
    '2027-01-05': journey(),
    '2027-01-04': journey({ points: [point('AAA', 600, 601), point('BBB', 620, 624), point('CCC', 640)] }),
    '2027-01-03': journey({ start: 900 }),
    '2027-01-02': journey({ origin: 'Gamma' }),
    '2027-01-01': journey({ points: [point('AAA', 600, 601), point('BBB', 620), point('CCC', 640)] }),
  };
  const { body } = await api({ journey: async (_, date) => days[date] ?? null })('/api/history', { train: 'E1', date: '2027-01-05', station: 'BBB' });
  assert.deepEqual(body.days.slice(0, 5).map((day) => day.late ?? day.result), [4, 'different train', 'different train', 'not recorded', 'did not run']);
  assert.equal(body.typical, null); // one day isn't a pattern
});

test('the cache shares calls, expires, and forgets failures', async () => {
  let time = 0; let calls = 0;
  const cached = createCache({ clock: () => time });
  const load = async () => ++calls;
  await Promise.all([cached('a', 10, load), cached('a', 10, load)]);
  assert.equal(calls, 1);
  time = 10;
  assert.equal((await cached('a', 10, load)).value, 2);
  await assert.rejects(cached('b', 10, async () => { throw new Error('no'); }));
  assert.equal((await cached('b', 10, async () => 'ok')).value, 'ok');
});

test('batches keep order and respect the limit', async () => {
  let running = 0; let most = 0;
  const result = await inBatches([1, 2, 3, 4, 5], 2, async (n) => {
    most = Math.max(most, ++running);
    await new Promise((resolve) => setTimeout(resolve, 1));
    running -= 1;
    return n * 2;
  });
  assert.deepEqual(result, [2, 4, 6, 8, 10]);
  assert.equal(most, 2);
});
