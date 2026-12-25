// How often would the warnings have been wrong? Plays the replay day minute by
// minute and compares each warning with what really happened next.
//   npm run check-warnings
import { readFile } from 'node:fs/promises';
import { trackedPlaces } from '../src/coverage.js';
import { judge } from '../src/labels.js';
import { toClock } from '../src/time.js';

const json = async (name) => JSON.parse(await readFile(new URL(`../data/${name}`, import.meta.url), 'utf8'));
const { date, journeys } = await json('replay.json');
const tracked = trackedPlaces((await json('coverage.json')).places);
const minutes = {}; const warned = [];
for (const journey of journeys) {
  const end = journey.points.at(-1);
  const warnings = {};
  for (let now = journey.start; now <= end.scheduled + 30; now += 1) {
    const { label, passed } = judge(journey, [end.code], now, tracked);
    if (passed) break;
    minutes[label] = (minutes[label] ?? 0) + 1;
    if (label === 'ghost' || label === 'lost') warnings[label] ??= now;
  }
  for (const [label, now] of Object.entries(warnings)) {
    const seenLater = journey.points.some((point) => (point.arrived ?? 0) > now || (point.departed ?? 0) > now);
    warned.push(`${label.padEnd(5)} ${journey.code} ${journey.origin} > ${journey.destination} at ${toClock(now)}: ${seenLater ? 'WRONG or early, it was recorded later' : 'right, it was never recorded again'}`);
  }
}
console.log(`${date}: ${journeys.length} trains\nMinutes spent under each label:`, minutes, `\nWarnings given: ${warned.length}`);
for (const line of warned) console.log(`  ${line}`);
