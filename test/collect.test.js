import test from 'node:test';
import assert from 'node:assert/strict';
import { createCollector } from '../src/collect.js';
import { changedRows, parsePositions } from '../src/positions.js';

const train = (code, status, message) => `<objTrainPositions><TrainStatus>${status}</TrainStatus><TrainLatitude>53.1</TrainLatitude>
  <TrainLongitude>-6.8</TrainLongitude><TrainCode>${code}</TrainCode><TrainDate>30 Dec 2026</TrainDate><PublicMessage>${message}</PublicMessage></objTrainPositions>`;
const feed = (...trains) => `<ArrayOfObjTrainPositions>${trains.join('')}</ArrayOfObjTrainPositions>`;
// Real messages from 30 December 2026.
const running = train('A226', 'R', 'A226\\n19:00 - Dublin Heuston to Cork (13 mins late)\\nDeparted Newbridge next stop Portlaoise');
const early = train('A728', 'R', 'A728\\n19:35 - Dublin Heuston to Galway (-7 mins late)\\nArrived Inchicore Advance Starter next stop Portarlington');
const finished = train('E111', 'T', 'E111\\n18:03 - Malahide to Greystones(6 mins late)\\nTERMINATED Greystones at 19:36');
const waiting = train('E927', 'N', 'E927\\nGreystones to Howth\\nExpected Departure 19:46');
const AT = '2026-12-30T19:40:00Z';

test('reads real messages', () => {
  const [a, b, c, d] = parsePositions(feed(running, early, finished, waiting));
  assert.deepEqual([a.train, a.date, a.status, a.journey, a.late, a.event],
    ['A226', '2026-12-30', 'running', 'Dublin Heuston to Cork', 13, 'Departed Newbridge next stop Portlaoise']);
  assert.equal(b.late, -7);
  assert.deepEqual([c.status, c.journey, c.late], ['finished', 'Malahide to Greystones', 6]);
  assert.deepEqual([d.status, d.late], ['not started', null]);
});

test('an unknown position is empty, not 0, 0', () => {
  const [known] = parsePositions(feed(running));
  const [unknown] = parsePositions(feed(running.replace('53.1', '0').replace('-6.8', '0')));
  assert.deepEqual([known.latitude, known.longitude], [53.1, -6.8]);
  assert.deepEqual([unknown.latitude, unknown.longitude], [null, null]);
});

test('keeps rows for 90 days and skips trains that have not started', () => {
  const rows = changedRows(parsePositions(feed(running, waiting)), new Map(), AT);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].item.trackedId, 'rail#2026-12-30#A226');
  assert.equal(rows[0].item.expiresAt, Date.parse('2027-03-30T19:40:00Z') / 1000);
});

test('saves only what changed', async () => {
  let xml = feed(running, early);
  const saved = [];
  const collect = createCollector({ fetchXml: async () => xml, writeBatch: async (items) => { saved.push(...items); return []; } });
  assert.deepEqual(await collect(AT), { listed: 2, saved: 2 });
  assert.deepEqual(await collect('2026-12-30T19:41:00Z'), { listed: 2, saved: 0 });
  xml = feed(running.replace('13 mins', '14 mins'), early);
  assert.deepEqual(await collect('2026-12-30T19:42:00Z'), { listed: 2, saved: 1 });
  assert.equal(saved.at(-1).late, 14);
});

test('retries only the rows DynamoDB hands back', async () => {
  const sizes = [];
  const many = Array.from({ length: 30 }, (_, i) => running.replaceAll('A226', `A${300 + i}`));
  const collect = createCollector({
    fetchXml: async () => feed(...many), wait: async () => {},
    writeBatch: async (items) => { sizes.push(items.length); return sizes.length === 1 ? items.slice(0, 3) : []; },
  });
  assert.equal((await collect(AT)).saved, 30);
  assert.deepEqual(sizes, [25, 3, 5]);
});

test('a failed save is reported and tried again next time', async () => {
  let broken = true;
  const collect = createCollector({ fetchXml: async () => feed(running), wait: async () => {}, writeBatch: async (items) => (broken ? items : []) });
  await assert.rejects(collect(AT), /1 rows could not be saved/);
  broken = false;
  assert.equal((await collect(AT)).saved, 1);
});
