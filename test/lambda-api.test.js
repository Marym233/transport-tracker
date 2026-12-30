import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { handler } from '../lambda/api.js';

test('answers an AWS request, and says how long to share it', async () => {
  const stations = await handler({ rawPath: '/api/stations' });
  assert.equal(stations.statusCode, 200);
  assert.ok(JSON.parse(stations.body).stations.length > 100);

  const board = await handler({ rawPath: '/api/board', queryStringParameters: { station: 'PERSE', replay: '06:45' } });
  const ghost = JSON.parse(board.body).trains.find((train) => train.train === 'E801');
  assert.equal(ghost.label, 'ghost');
  assert.match(board.headers['Cache-Control'], /max-age=0, s-maxage=3600/);
});

test('mistakes are never shared', async () => {
  const wrong = await handler({ rawPath: '/api/board', queryStringParameters: { station: 'nope' } });
  assert.deepEqual([wrong.statusCode, wrong.headers['Cache-Control']], [400, 'no-store']);
});

test('every file the page and its offline copy need exists', async () => {
  const page = async (name) => readFile(new URL(`../public/${name}`, import.meta.url), 'utf8');
  const [html, worker, manifest] = await Promise.all(['index.html', 'sw.js', 'manifest.webmanifest'].map(page));
  const listed = /FILES = \[(.*?)\]/.exec(worker)[1].matchAll(/'\/([^']+)'/g);
  const names = [...html.matchAll(/(?:href|src)="\/([^"]+)"/g), ...listed].map((match) => match[1]);
  names.push(...JSON.parse(manifest).icons.map((icon) => icon.src.slice(1)));
  await Promise.all(names.map(page)); // fails if one is missing
});
