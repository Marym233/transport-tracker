// Downloads the national timetable and makes the app's timetable files:
//   npm run timetable
//   npm run timetable -- some-file.zip    uses a copy you already have
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { irishNow } from '../src/time.js';
import { convertTimetable } from '../src/timetable.js';
import { openZip } from '../src/unzip.js';

const SOURCE = 'https://www.transportforireland.ie/transitData/Data/GTFS_All.zip';
const folder = fileURLToPath(new URL('../data/timetable/', import.meta.url));
const work = await mkdtemp(join(tmpdir(), 'timetable-'));
try {
  let zipPath = process.argv[2];
  if (!zipPath) {
    console.log('Downloading the national timetable (about 150 MB)...');
    zipPath = join(work, 'all.zip');
    const response = await fetch(SOURCE);
    if (!response.ok) throw new Error(`The download failed with error ${response.status}`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(zipPath));
  }
  const result = await convertTimetable(await openZip(zipPath), irishNow().date);
  if (result.stops.length < 1000) throw new Error(`Only ${result.stops.length} stops found, so the old files were kept`);

  const next = `${folder.replace(/[\\/]$/, '')}-next`;
  await rm(next, { recursive: true, force: true });
  await mkdir(join(next, 'stops'), { recursive: true });
  await mkdir(join(next, 'patterns'));
  let bytes = 0;
  const save = async (name, value) => {
    const packed = gzipSync(JSON.stringify(value));
    bytes += packed.length;
    await writeFile(join(next, name), packed);
  };
  await save('index.json.gz', result.index);
  await save('stops.json.gz', result.stops);
  for (const [number, shard] of result.stopShards.entries()) await save(`stops/${number}.json.gz`, shard);
  for (const [number, shard] of result.patternShards.entries()) await save(`patterns/${number}.json.gz`, shard);
  // Swap only when everything is ready, so a failure keeps the old files.
  await rm(folder, { recursive: true, force: true });
  await rename(next, folder);
  console.log(`${result.stops.length} stops, ${result.index.routes.length} routes, ${result.trips} trips from ${result.index.firstDate} for ${result.index.days} days, ${(bytes / 1e6).toFixed(1)} MB`);
} finally { await rm(work, { recursive: true, force: true }); }
