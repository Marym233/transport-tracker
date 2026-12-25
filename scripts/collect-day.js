// Downloads past journeys and saves what the app needs:
//   npm run collect -- 2026-12-23 2026-12-24
// The first date teaches it which places record trains. The second is the
// replay day. They differ on purpose: judging a day using that same day would
// be marking our own homework.
import { writeFile } from 'node:fs/promises';
import { inBatches } from '../src/cache.js';
import { measureCoverage, trackedPlaces } from '../src/coverage.js';
import { irishRail } from '../src/irishrail.js';

const [learnDate, replayDate] = process.argv.slice(2);
if (![learnDate, replayDate].every((date) => /^\d{4}-\d\d-\d\d$/.test(date ?? ''))) {
  console.error('Usage: npm run collect -- 2026-12-23 2026-12-24');
  process.exit(1);
}

// The feed can't list a past day's trains, so try the ranges codes fall in.
const RANGES = [['E', 100, 130], ['E', 200, 255], ['E', 800, 835], ['E', 900, 950], ['A', 200, 225], ['P', 600, 630], ['D', 300, 325]];
const codes = RANGES.flatMap(([letter, from, to]) => Array.from({ length: to - from + 1 }, (_, i) => letter + (from + i)));

const feed = irishRail();
let failed = 0;
const collect = async (date) => (await inBatches(codes, 4, async (code) => {
  try { return await feed.journey(code, date); } catch { failed += 1; return null; }
})).filter(Boolean);

const learn = await collect(learnDate);
const replay = await collect(replayDate);
// Saving a half-finished download would quietly make the labels worse.
if (failed) { console.error(`${failed} downloads failed, so nothing was saved. Try again.`); process.exit(1); }
if (!learn.length || !replay.length) { console.error('No trains found on one of those days, so nothing was saved.'); process.exit(1); }

const save = (name, value) => writeFile(new URL(`../data/${name}`, import.meta.url), `${JSON.stringify(value)}\n`);
const places = measureCoverage(learn);
await save('coverage.json', { date: learnDate, trains: learn.length, places });
await save('replay.json', { date: replayDate, journeys: replay });
await save('stations.json', await feed.stations());
console.log(`${learnDate}: ${learn.length} trains, ${trackedPlaces(places).size} of ${Object.keys(places).length} places reliably tracked`);
console.log(`${replayDate}: ${replay.length} trains saved for replay`);
