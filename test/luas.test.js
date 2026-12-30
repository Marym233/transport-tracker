import test from 'node:test';
import assert from 'node:assert/strict';
import { createLuas, parseForecast } from '../src/luas.js';
import { createRouter } from '../src/router.js';

// Real order of stops, but evenly spaced: about 2 minutes apart.
const ORDER = ['TPT', 'SDK', 'MYS', 'GDK', 'BUS', 'ABB', 'JER', 'FOU', 'SMI', 'MUS', 'HEU'];
const stopsXml = `<stops>${ORDER.map((code, index) => `<stop abrev="${code}" lat="53.3" long="${-6.2 - index * 0.0074}">${code === 'GDK' ? 'George&apos;s Dock' : code}</stop>`).join('')}<stop abrev="CON" lat="53.301" long="-6.223">Connolly</stop></stops>`;
const forecast = (trams) => `<stopInfo><message>All fine</message><direction name="Outbound">${trams.map(([due, to]) => `<tram dueMins="${due}" destination="${to}" />`).join('')}</direction><direction name="Inbound"><tram dueMins="" destination="No trams forecast" /></direction></stopInfo>`;

function luas(lists, broken = []) {
  return createLuas({ fetcher: async (url) => {
    const code = /stop=(\w+)/.exec(url)?.[1];
    if (broken.includes(code)) return { ok: false, status: 500 };
    return { ok: true, text: async () => (code ? forecast(lists[code] ?? []) : stopsXml) };
  } });
}

test('reads a forecast, and treats "no trams" as none', () => {
  const { directions, message } = parseForecast(forecast([['DUE', 'Tallaght'], ['7', 'Saggart']]));
  assert.deepEqual(directions, { Outbound: [{ due: 0, destination: 'Tallaght' }, { due: 7, destination: 'Saggart' }], Inbound: [] });
  assert.equal(message, 'All fine');
  assert.throws(() => parseForecast('<html>busy</html>'));
});

test('a tram is on its way when it has left the stops before', async () => {
  const [tram] = (await luas({ HEU: [['5', 'Tallaght']], MUS: [['3', 'Tallaght']], SMI: [['1', 'Tallaght']] }).board('HEU')).services;
  assert.deepEqual([tram.label, tram.stopsAway, tram.reason], ['live', 2, 'Between FOU and SMI. 2 stops before yours.']);
});

test('a tram still listed at its first stop has not set off', async () => {
  const lists = Object.fromEntries(ORDER.map((code, index) => [code, [[String(4 + index * 2), 'Tallaght']]]));
  assert.equal((await luas(lists).board('HEU')).services[0].label, 'waiting');
});

test('a tram nobody can account for is not called on its way', async () => {
  assert.equal((await luas({ HEU: [['20', 'Tallaght']] }).board('HEU')).services[0].label, 'timetable');
});

test('a missing answer is not proof that a tram has left', async () => {
  assert.equal((await luas({ HEU: [['1', 'Tallaght']] }, ['MUS']).board('HEU')).services[0].label, 'timetable');
});

test('a stop missing from the list of stops does not break the board', async () => {
  const xml = stopsXml.replace(/<stop abrev="CON".*?<\/stop>/, '');
  const broken = createLuas({ fetcher: async (url) => ({ ok: true, text: async () => (url.includes('stop=') ? forecast([['9', 'Tallaght']]) : xml) }) });
  assert.equal((await broken.board('HEU')).services.length, 1);
});

test('two trams are never matched to the same one', async () => {
  const { services } = await luas({ HEU: [['3', 'Tallaght'], ['5', 'Tallaght']], MUS: [['3', 'Tallaght']] }).board('HEU');
  assert.deepEqual(services.map(({ stopsAway }) => stopsAway), [0, 1]);
});

test('the router checks stops and hides inner errors', async () => {
  const handle = createRouter({ trains: async () => ({ status: 404 }), transit: {}, luas: { board: async () => { throw new Error('secret'); } } });
  assert.equal((await handle('/api/luas', { stop: '../x' })).status, 400);
  const failed = await handle('/api/luas', { stop: 'HEU' });
  assert.equal(failed.status, 502);
  assert.doesNotMatch(failed.body.error, /secret/);
  assert.equal((await handle('/api/constructor')).status, 404);
});
