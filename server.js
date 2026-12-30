// A small web server for your own computer. It serves the page and passes
// /api questions to src/router.js.
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { createApi } from './src/api.js';
import { trackedPlaces } from './src/coverage.js';
import { irishRail } from './src/irishrail.js';
import { createLuas } from './src/luas.js';
import { ntaFeed } from './src/nta.js';
import { createRouter } from './src/router.js';
import { createTransit } from './src/transit.js';

const file = (name) => readFile(new URL(`./data/${name}`, import.meta.url));
const json = async (name) => JSON.parse(await file(name));
const key = process.env.NTA_API_KEY;
const handle = createRouter({
  trains: createApi({
    feed: irishRail(),
    stations: await json('stations.json'),
    tracked: trackedPlaces((await json('coverage.json')).places),
    replay: await json('replay.json'),
  }),
  transit: createTransit({
    read: async (name) => JSON.parse(gunzipSync(await file(`timetable/${name}`))),
    live: key ? ntaFeed(key) : null,
  }),
  luas: createLuas(),
});

// Only files that were in public/ at the start can be served, so no address
// can reach the rest of the disk.
const TYPES = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', webmanifest: 'application/manifest+json',
};
const files = new Set(await readdir(new URL('./public/', import.meta.url)));
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'", 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
};

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const send = (status, type, body) => {
    response.writeHead(status, { ...HEADERS, 'Content-Type': type });
    response.end(body);
  };
  try {
    if (request.method !== 'GET') return send(405, 'text/plain', 'Only GET is allowed');
    if (url.pathname.startsWith('/api/')) {
      const { status, body } = await handle(url.pathname, Object.fromEntries(url.searchParams));
      return send(status, 'application/json; charset=utf-8', JSON.stringify(body));
    }
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!files.has(name)) return send(404, 'text/plain', 'Not found');
    return send(200, TYPES[name.split('.').at(-1)], await readFile(new URL(`./public/${name}`, import.meta.url)));
  } catch (error) {
    console.error(error);
    return send(500, 'text/plain', 'Something went wrong');
  }
});

const port = Number(process.env.PORT ?? 4600);
server.listen(port, '127.0.0.1', () => console.log(`Transport tracker: http://localhost:${port}${key ? '' : ' (no NTA key, so buses show planned times)'}`));
