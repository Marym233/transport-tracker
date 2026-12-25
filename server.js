// A small web server for your own computer. It serves the page and passes
// /api questions to src/api.js.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createApi } from './src/api.js';
import { trackedPlaces } from './src/coverage.js';
import { irishRail } from './src/irishrail.js';

const json = async (name) => JSON.parse(await readFile(new URL(`./data/${name}`, import.meta.url), 'utf8'));
const handle = createApi({
  feed: irishRail(),
  stations: await json('stations.json'),
  tracked: trackedPlaces((await json('coverage.json')).places),
  replay: await json('replay.json'),
});

// Only these files can be served, so no address can reach the rest of the disk.
const FILES = {
  '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'], '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'", 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
};

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const send = (status, type, body) => {
    response.writeHead(status, { ...HEADERS, 'Content-Type': `${type}; charset=utf-8` });
    response.end(body);
  };
  try {
    if (request.method !== 'GET') return send(405, 'text/plain', 'Only GET is allowed');
    if (url.pathname.startsWith('/api/')) {
      const { status, body } = await handle(url.pathname, Object.fromEntries(url.searchParams));
      return send(status, 'application/json', JSON.stringify(body));
    }
    const file = FILES[url.pathname];
    if (!file) return send(404, 'text/plain', 'Not found');
    return send(200, file[1], await readFile(new URL(`./public/${file[0]}`, import.meta.url)));
  } catch (error) {
    console.error(error);
    return send(500, 'text/plain', 'Something went wrong');
  }
});

const port = Number(process.env.PORT ?? 4600);
server.listen(port, '127.0.0.1', () => console.log(`Transport tracker: http://localhost:${port}`));
