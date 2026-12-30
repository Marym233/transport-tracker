// The thin AWS part of the app's API. src/api.js does the thinking.
import { readFile } from 'node:fs/promises';
import { createApi } from '../src/api.js';
import { trackedPlaces } from '../src/coverage.js';
import { irishRail } from '../src/irishrail.js';

const json = async (name) => JSON.parse(await readFile(new URL(`../data/${name}`, import.meta.url), 'utf8'));
const handle = createApi({
  feed: irishRail(),
  stations: await json('stations.json'),
  tracked: trackedPlaces((await json('coverage.json')).places),
  replay: await json('replay.json'),
});

export async function handler(event) {
  const { status, body, maxAge } = await handle(event.rawPath, event.queryStringParameters ?? {});
  return {
    statusCode: status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      // CloudFront keeps and shares the answer this long. Phones never keep it.
      'Cache-Control': maxAge ? `public, max-age=0, s-maxage=${maxAge}` : 'no-store',
    },
    body: JSON.stringify(body),
  };
}
