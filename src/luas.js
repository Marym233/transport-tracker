// Luas times, and whether each tram is really on its way.
//
// The public feed gives minutes, not positions. But a tram leaves a stop's
// list once it has passed. So we follow each tram back up the line, stop by
// stop. Where it disappears is where it is. If it can be followed back to
// where it starts, it hasn't set off yet.
import { createCache, inBatches } from './cache.js';
import { metresBetween } from './nta.js';

const BASE = 'https://luasforecasts.rpa.ie/xml/get.ashx?encrypt=false&action=';
const SECOND = 1000;
const LOOK_BACK = 14;      // stops to follow a tram back
const METRES_A_MINUTE = 330;
const TOLERANCE = 2.5;     // minutes a forecast may differ from the expected gap

// Each list is in the order that trams travel.
const RED_WEST = ['TPT', 'SDK', 'MYS', 'GDK', 'BUS', 'ABB', 'JER', 'FOU', 'SMI', 'MUS', 'HEU', 'JAM', 'FAT', 'RIA', 'SUI', 'GOL', 'DRI', 'BLA', 'BLU', 'KYL', 'RED', 'KIN', 'BEL'];
const TALLAGHT = ['COO', 'HOS', 'TAL'];
const SAGGART = ['FET', 'CVN', 'CIT', 'FOR', 'SAG'];
const GREEN_SOUTH_END = ['DAW', 'STS', 'HAR', 'CHA', 'RAN', 'BEE', 'COW', 'MIL', 'WIN', 'DUN', 'BAL', 'KIL', 'STI', 'SAN', 'CPK', 'GLE', 'GAL', 'LEO', 'BAW', 'CCK', 'LAU', 'CHE', 'BRI'];
const GREEN_NORTH_END = ['PAR', 'DOM', 'BRD', 'GRA', 'PHI', 'CAB', 'BRO'];
const reversed = (list) => [...list].reverse();
const PATHS = {
  Outbound: [
    [...RED_WEST, ...TALLAGHT], [...RED_WEST, ...SAGGART], ['CON', 'BUS'],
    [...reversed(GREEN_NORTH_END), 'MAR', 'TRY', ...GREEN_SOUTH_END],
  ],
  Inbound: [
    [...reversed(TALLAGHT), ...reversed(RED_WEST)], [...reversed(SAGGART), 'BEL'], ['BUS', 'CON'],
    [...reversed(GREEN_SOUTH_END), 'WES', 'OGP', 'OUP', ...GREEN_NORTH_END],
  ],
};
export const LUAS_CODES = new Set([...PATHS.Outbound, ...PATHS.Inbound].flat());

/** The stops trams can come from, for each stop and direction. */
const before = Object.fromEntries(Object.entries(PATHS).map(([direction, paths]) => {
  const map = new Map();
  for (const path of paths) {
    path.forEach((code, index) => {
      if (!index) return;
      if (!map.has(code)) map.set(code, new Set());
      map.get(code).add(path[index - 1]);
    });
  }
  return [direction, map];
}));

const decode = (text) => text.replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const attributes = (text) => Object.fromEntries([...text.matchAll(/(\w+)="([^"]*)"/g)].map(([, name, value]) => [name, decode(value)]));

export function parseLuasStops(xml) {
  const stops = [...xml.matchAll(/<stop ([^>]*)>([^<]*)<\/stop>/g)].map(([, details, name]) => {
    const { abrev, lat, long } = attributes(details);
    return { code: abrev, name: decode(name), latitude: Number(lat), longitude: Number(long) };
  });
  if (!stops.length) throw new Error('The Luas feed sent something that is not a list of stops');
  return stops;
}

export function parseForecast(xml) {
  if (!xml.includes('<stopInfo')) throw new Error('The Luas feed sent something that is not a forecast');
  const directions = {};
  for (const [, name, inside] of xml.matchAll(/<direction name="(\w+)">([\s\S]*?)<\/direction>/g)) {
    directions[name] = [...inside.matchAll(/<tram ([^>]*?)\/?>/g)].map(([, details]) => attributes(details))
      .filter(({ dueMins }) => /^(DUE|\d+)$/i.test(dueMins ?? ''))
      .map(({ dueMins, destination }) => ({ due: /due/i.test(dueMins) ? 0 : Number(dueMins), destination }));
  }
  return { message: decode(/<message>([^<]*)/.exec(xml)?.[1] ?? ''), directions };
}

/** Minutes a tram usually takes between two stops. */
const gapBetween = (a, b) => metresBetween(a.latitude, a.longitude, b.latitude, b.longitude) / METRES_A_MINUTE + 0.5;

/**
 * Pairs the trams listed at a stop with the same trams at the stop before.
 * Each tram can be used only once, and the closest pairs are made first.
 */
function pairTrams(here, earlier, gap) {
  const options = [];
  here.forEach((tram, index) => earlier.forEach((other, otherIndex) => {
    const difference = Math.abs(tram.due - other.due - gap);
    if (tram.destination === other.destination && difference <= TOLERANCE) options.push({ index, otherIndex, difference });
  }));
  options.sort((a, b) => a.difference - b.difference);
  const pairs = new Map(); const used = new Set();
  for (const { index, otherIndex } of options) {
    if (pairs.has(index) || used.has(otherIndex)) continue;
    pairs.set(index, otherIndex);
    used.add(otherIndex);
  }
  return pairs;
}

/**
 * Follows one tram back from a stop.
 * @param order      the tram's place in that stop's list
 * @param forecasts  Map of stop code to parsed forecast. Missing means unknown.
 */
export function traceTram(order, code, direction, forecasts, places) {
  const list = (stop) => forecasts.get(stop).directions[direction] ?? [];
  let at = code; let index = order;
  for (let stopsAway = 0; ; stopsAway += 1) {
    const { due } = list(at)[index];
    const found = { at, due, stopsAway };
    const earlier = [...(before[direction].get(at) ?? [])];
    if (!earlier.length) return { state: 'at start', ...found };
    if (stopsAway === LOOK_BACK) return { state: 'far', ...found };
    if (!places.has(at) || earlier.some((stop) => !forecasts.has(stop) || !places.has(stop))) return { state: 'unknown', ...found };

    // Where two branches join, treat both stops before as one list.
    const options = earlier.map((stop) => ({ stop, gap: gapBetween(places.get(stop), places.get(at)) }));
    const longest = Math.max(...options.map(({ gap }) => gap));
    const joined = options.flatMap(({ stop, gap }) => list(stop).map((tram, place) => ({ ...tram, due: tram.due + gap, stop, place })));
    const match = joined[pairTrams(list(at), joined, 0).get(index)];
    if (!match) {
      // Not listed further back. If it's also too many minutes off to be
      // between these stops, nothing shows that it has set off.
      const between = due <= longest + TOLERANCE;
      return { state: between ? 'between' : 'no sign', from: earlier.length === 1 ? earlier[0] : null, ...found };
    }
    at = match.stop; index = match.place;
  }
}

export function createLuas({ fetcher = fetch, clock = Date.now } = {}) {
  const cached = createCache({ clock });
  const get = async (query) => {
    const response = await fetcher(BASE + query, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`The Luas feed answered with error ${response.status}`);
    return response.text();
  };
  const stops = async () => (await cached('stops', 86400 * SECOND, async () =>
    parseLuasStops(await get('stops')).filter(({ code }) => LUAS_CODES.has(code)))).value;
  const forecast = (code) => cached(code, 15 * SECOND, async () => parseForecast(await get(`forecast&stop=${code}`)));

  function explain({ state, from, at, due, stopsAway }, name) {
    const far = stopsAway === 0 ? 'Yours is its next stop.' : `${stopsAway} ${stopsAway === 1 ? 'stop' : 'stops'} before yours.`;
    if (state === 'between') return { label: 'live', stopsAway, reason: `${from ? `Between ${name(from)} and ${name(at)}` : `Coming up to ${name(at)}`}. ${far}` };
    if (state === 'at start' && due === 0) return { label: 'waiting', stopsAway, reason: `Waiting at ${name(at)}. It should leave now.` };
    if (state === 'at start') return { label: 'waiting', stopsAway, reason: `It hasn’t left ${name(at)} yet.` };
    if (state === 'no sign') return { label: 'timetable', stopsAway, reason: 'Nothing shows that it has set off yet.' };
    if (state === 'far') return { label: 'timetable', stopsAway, reason: `More than ${LOOK_BACK} stops away, so not checked yet.` };
    return { label: 'timetable', stopsAway, reason: 'Couldn’t check where it is just now.' };
  }

  async function board(code) {
    const [list, { value: here, at }] = await Promise.all([stops(), forecast(code)]);
    const places = new Map(list.map((stop) => [stop.code, stop]));
    const name = (stop) => places.get(stop)?.name ?? stop;

    const upstream = new Set();
    for (const direction of Object.keys(PATHS)) {
      let edge = [code];
      for (let step = 0; step < LOOK_BACK; step += 1) {
        edge = edge.flatMap((stop) => [...(before[direction].get(stop) ?? [])]);
        edge.forEach((stop) => upstream.add(stop));
      }
    }
    const forecasts = new Map([[code, here]]);
    await inBatches([...upstream], 10, async (stop) => {
      try { forecasts.set(stop, (await forecast(stop)).value); } catch { /* left out, and reported as unknown */ }
    });

    const services = Object.entries(here.directions).flatMap(([direction, trams]) => trams.map((tram, order) => ({
      id: `${direction} ${tram.destination} ${order}`, mode: 'luas', route: 'Luas', destination: tram.destination, direction,
      dueIn: tram.due, ...explain(traceTram(order, code, direction, forecasts, places), name),
    }))).sort((a, b) => a.dueIn - b.dueIn);
    return { stop: { id: code, name: name(code) }, message: here.message, live: 'on', ageSeconds: Math.max(0, Math.round((clock() - at) / SECOND)), services };
  }

  return { stops, board };
}
