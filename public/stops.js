// The Bus, Luas and Journey screens.
import { $, LABELS, agoText, ask, distanceText, keepFocus, load, make, makeButton, save } from './common.js';

const SHOWN = 12;
const NEAR_METRES = 1000;
const MODE_NAMES = { bus: 'Bus', luas: 'Luas', train: 'Train' };
const loaded = {};
let turn = 0; // so a slow old answer can't replace a newer one

const metresBetween = (a, b) => {
  const across = (b.longitude - a.longitude) * Math.cos(a.latitude * Math.PI / 180);
  return Math.hypot(b.latitude - a.latitude, across) * 111195;
};

/** Every stop for a screen, loaded once. Searching then happens on the phone. */
async function stopsFor(mode) {
  const source = mode === 'luas' ? 'luas' : 'all';
  loaded[source] ??= (source === 'luas'
    ? ask('/api/luas/stops').then(({ stops }) => stops.map((stop) => ({ ...stop, id: stop.code, code: '', modes: 'luas' })))
    : ask('/api/stops').then(({ stops }) => stops.map(([id, code, name, latitude, longitude, modes, towards]) => ({ id, code, name, latitude, longitude, modes, towards }))));
  try {
    const stops = await loaded[source];
    return mode === 'bus' ? stops.filter((stop) => stop.modes.includes('bus')) : stops;
  } catch (error) { delete loaded[source]; throw error; }
}

const plain = (text) => text.normalize('NFD').replace(/[\u0300-\u036f’']/g, '').toLowerCase();
function search(stops, text) {
  const words = plain(text).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const found = stops.filter((stop) => words.every((word) => plain(`${stop.name} ${stop.code}`).includes(word)));
  // Exact stop numbers first, then names that start with what was typed.
  const rank = (stop) => (stop.code === text.trim() ? 0 : plain(stop.name).startsWith(words[0]) ? 1 : 2);
  return found.sort((a, b) => rank(a) - rank(b) || a.name.length - b.name.length || a.name.localeCompare(b.name));
}

// app.js refreshes the open screen and shows how old its times are.
const askForTimes = () => dispatchEvent(new Event('refresh-now'));
const stopText = (stop) => [stop.name, stop.code && `stop ${stop.code}`].filter(Boolean).join(' · ');

/** A search box with a list of matching stops. */
function stopPicker({ label, mode, onPick, value = '' }) {
  const box = make('div', 'picker');
  const id = `picker-${label.replace(/\W/g, '')}-${mode}`;
  const input = make('input');
  Object.assign(input, { id, type: 'search', autocomplete: 'off', value, placeholder: mode === 'luas' ? 'Stop name' : 'Stop name or number' });
  const title = make('label', '', label);
  title.htmlFor = id;
  const results = make('ul', 'results');
  const note = make('p', 'note');
  note.setAttribute('role', 'status');

  const show = (stops, away) => {
    results.replaceChildren(...stops.slice(0, 8).map((stop) => {
      const kinds = mode === 'any' ? stop.modes.split(' ').map((kind) => MODE_NAMES[kind]).join(', ') : '';
      const extra = [stop.towards && `towards ${stop.towards}`, kinds, away && distanceText(away.get(stop))].filter(Boolean).join(' · ');
      return make('li', '', makeButton('result', stopText(stop) + (extra ? ` · ${extra}` : ''), () => {
        input.value = stop.name;
        results.replaceChildren();
        note.textContent = '';
        onPick(stop);
      }));
    }));
  };
  input.addEventListener('input', async () => {
    const text = input.value;
    try {
      const found = search(await stopsFor(mode), text);
      if (input.value !== text) return;
      show(found);
      note.textContent = text.trim() && !found.length ? 'No stops match that.' : '';
    } catch (error) { note.textContent = error.message; }
  });
  // Your location is used here on the phone, and never sent anywhere.
  const near = makeButton('quiet', 'Near me', () => {
    if (!navigator.geolocation) { note.textContent = 'This device can’t share its location.'; return; }
    note.textContent = 'Finding you…';
    navigator.geolocation.getCurrentPosition(async ({ coords }) => {
      try {
        const away = new Map((await stopsFor(mode)).map((stop) => [stop, metresBetween(coords, stop)]));
        const close = [...away.keys()].filter((stop) => away.get(stop) <= NEAR_METRES).sort((a, b) => away.get(a) - away.get(b));
        show(close, away);
        note.textContent = close.length ? '' : 'No stops within 1 km.';
      } catch (error) { note.textContent = error.message; }
    }, () => { note.textContent = 'Couldn’t get your location. Check that it’s allowed.'; }, { timeout: 10000, maximumAge: 60000 });
  });
  box.append(title, make('div', 'row', input, near), results, note);
  return box;
}

function dueText({ label, dueIn, scheduled }) {
  if (label === 'cancelled') return 'Cancelled';
  if (label === 'ghost') return `${dueIn < 0 ? 'Was due' : 'Due'} ${scheduled}`;
  return dueIn <= 0 ? 'Due' : `${dueIn} min`;
}

/** One bus, tram or train: how long, and the evidence that it's coming. */
function serviceCard(service, { stopName, saved, onSave, onLive }) {
  const card = make('li', service.label === 'live' ? 'coming' : '');
  const name = service.mode === 'luas' ? service.destination : `${service.route} · ${service.destination}`;
  card.append(make('div', 'top', make('span', 'where', name), make('span', 'due', dueText(service))));
  card.append(make('span', `badge ${service.label}`, LABELS[service.label]));

  const { position } = service;
  const facts = [service.reason];
  if (position) {
    facts.unshift(`${position.stopsAway === 0 ? 'Yours is its nearest stop' : `${position.stopsAway} ${position.stopsAway === 1 ? 'stop' : 'stops'} away`}, about ${distanceText(position.metres)} in a straight line.`);
    if (position.secondsOld !== null) facts.push(`Position from ${agoText(position.secondsOld)}.`);
  }
  card.append(make('p', 'reason', facts.join(' ')));

  const details = [stopName];
  if (service.scheduled) details.push(service.expected && service.expected !== service.scheduled ? `${service.scheduled}, now ${service.expected}` : `${service.scheduled} planned`);
  if (service.board) {
    const walk = (place) => (place.walkMinutes ? ` (${place.walkMinutes} min walk)` : '');
    details.length = 0;
    details.push(`Get on at ${stopText(service.board)}${walk(service.board)} at ${service.expected ?? service.scheduled}`,
      `Get off at ${stopText(service.alight)}${walk(service.alight)} about ${service.arrives}`, `${service.stops} ${service.stops === 1 ? 'stop' : 'stops'}, ${service.rideMinutes} min`);
  }
  if (service.company) details.push(service.company);
  card.append(make('p', 'times', details.filter(Boolean).join(' · ')));

  const actions = make('div', 'actions');
  if (onSave) {
    const star = makeButton('quiet', saved ? '★ Saved' : `☆ Save ${service.mode === 'luas' ? 'this direction' : service.route}`, onSave);
    star.setAttribute('aria-pressed', String(Boolean(saved)));
    actions.append(star);
  }
  if (onLive) actions.append(makeButton('quiet', 'Is it on its way?', onLive));
  const link = (href, text) => {
    const anchor = make('a', 'quiet', text);
    Object.assign(anchor, { href, target: '_blank', rel: 'noopener noreferrer' });
    actions.append(anchor);
  };
  if (position) link(`https://www.openstreetmap.org/?mlat=${position.latitude}&mlon=${position.longitude}#map=16/${position.latitude}/${position.longitude}`, 'See it on a map');
  if (service.company === 'JJ Kavanagh') link('https://jjkavanagh.ie/download-the-app/', 'Track on JJ Kavanagh’s app');
  if (actions.childElementCount) card.append(actions);
  return card;
}

const liveNote = (live) => (live === 'off' ? 'Live bus tracking isn’t connected yet, so these are planned times.'
  : live === 'down' ? 'Live tracking isn’t working just now, so these are planned times.' : '');

/** The Bus and Luas screens: everything coming to your saved stops. */
function stopsScreen(mode, page) {
  const key = `stops-${mode}`;
  const routesKey = `routes-${mode}`;
  let stops = load(key, []);
  let routes = load(routesKey, []);
  let peek = null;         // a stop being looked at but not saved
  let only = 'all';        // all, live, saved
  let boards = new Map();
  let opened = null;

  const picker = stopPicker({ label: `Find a ${MODE_NAMES[mode]} stop`, mode, onPick: (stop) => show(stop) });
  const chips = make('div', 'chips');
  const filters = make('div', 'chips');
  const note = make('p', 'note');
  const list = make('ul', 'services');
  // Once stops are saved, the search folds away so the times come first.
  const finder = make('details', 'finder', make('summary', '', 'Find another stop'), picker);
  finder.open = !stops.length;
  page.replaceChildren(chips, finder, filters, note, list);

  const listed = () => (peek && !stops.some((stop) => stop.id === peek.id) ? [peek, ...stops] : stops);
  const routeKey = (stop, service) => `${stop.id}|${mode === 'luas' ? service.direction : service.route}|${mode === 'luas' ? '' : service.destination}`;

  function toggleStop(stop) {
    stops = stops.some((item) => item.id === stop.id) ? stops.filter((item) => item.id !== stop.id)
      : [...stops, { id: stop.id, code: stop.code, name: stop.name }];
    save(key, stops);
    draw();
  }

  const draw = () => keepFocus(page, redraw);
  function redraw() {
    const all = listed();
    if (opened && !all.some((stop) => stop.id === opened)) opened = null;
    const chosen = opened ? all.filter((stop) => stop.id === opened) : all;
    const chip = (text, pressed, onClick) => {
      const button = makeButton('chip', text, onClick);
      button.setAttribute('aria-pressed', String(pressed));
      return button;
    };
    chips.replaceChildren(...(all.length > 1 ? [chip('All stops', !opened, () => { opened = null; draw(); })] : []),
      ...all.map((stop) => chip(stopText(stop), opened === stop.id || all.length === 1, () => { opened = stop.id; draw(); })));
    if (chosen.length === 1) {
      const isSaved = stops.some((stop) => stop.id === chosen[0].id);
      chips.append(makeButton('quiet', isSaved ? '★ Remove this stop' : '☆ Save this stop', () => toggleStop(chosen[0])));
    }

    const rows = chosen.flatMap((stop) => (boards.get(stop.id)?.services ?? []).map((service) => ({ stop, service, saved: routes.includes(routeKey(stop, service)) })));
    const wanted = rows.filter(({ service, saved }) => only === 'all' || (only === 'live' ? service.label === 'live' : saved))
      .sort((a, b) => a.service.dueIn - b.service.dueIn);
    filters.replaceChildren(...(rows.length ? [
      chip('Everything', only === 'all', () => { only = 'all'; draw(); }),
      chip('On their way', only === 'live', () => { only = 'live'; draw(); }),
      chip('★ Saved', only === 'saved', () => { only = 'saved'; draw(); }),
    ] : []));

    const errors = chosen.map((stop) => boards.get(stop.id)?.error).filter(Boolean);
    const messages = chosen.map((stop) => boards.get(stop.id)).filter(Boolean);
    note.textContent = errors[0] ?? (!all.length ? 'Search for a stop, then tap ☆ to keep it here.'
      : messages.length < chosen.length ? 'Loading…'
        : !rows.length ? 'Nothing is due here soon.'
          : !wanted.length ? (only === 'live' ? 'Nothing is confirmed as on its way right now.' : 'None of your saved ones are due soon.')
            : messages.map(({ live, message }) => liveNote(live) || message).find(Boolean) ?? '');
    list.replaceChildren(...wanted.slice(0, SHOWN).map(({ stop, service, saved }) => serviceCard(service, {
      stopName: chosen.length > 1 ? stop.name : '', saved,
      onSave: () => {
        const id = routeKey(stop, service);
        routes = routes.includes(id) ? routes.filter((item) => item !== id) : [...routes, id];
        save(routesKey, routes);
        // A saved bus is no use without its stop.
        if (routes.includes(id) && !stops.some((item) => item.id === stop.id)) toggleStop(stop);
        draw();
      },
    })));
  }

  function look(stop) { peek = stop; opened = stop.id; only = 'all'; finder.open = false; }
  function show(stop) { look(stop); draw(); askForTimes(); }

  async function refresh() {
    const mine = ++turn;
    const path = mode === 'luas' ? '/api/luas' : '/api/departures';
    const answers = await Promise.all(listed().map(async (stop) => {
      try { return [stop.id, { ...await ask(path, { stop: stop.id }), at: Date.now() }]; } catch (error) { return [stop.id, { error: error.message, services: [] }]; }
    }));
    if (mine !== turn) return null;
    boards = new Map(answers);
    draw();
    const ages = answers.filter(([, board]) => !board.error).map(([, board]) => board.ageSeconds);
    return ages.length ? Math.max(...ages) : null;
  }
  return { draw, refresh, look };
}

/** Goes from a journey option to that stop's own screen. */
async function openLive({ mode, board }) {
  let stop = board;
  if (mode === 'luas') {
    // The timetable and the Luas feed use different stop names, so match by place.
    const place = (await stopsFor('any')).find(({ id }) => id === board.id);
    [stop] = (await stopsFor('luas')).toSorted((a, b) => metresBetween(place, a) - metresBetween(place, b));
  }
  dispatchEvent(new CustomEvent('open-stop', { detail: { mode, stop } }));
}

/** The Journey screen: from here to there, with every direct way to go. */
function journeyScreen(page) {
  let trip = load('journey', { from: null, to: null });
  let trips = load('journeys', []);
  let answer = null;
  const saved = make('div', 'chips');
  const pickers = make('div');
  const note = make('p', 'note');
  const list = make('ul', 'services');
  page.replaceChildren(saved, pickers, note, list);
  const keyOf = ({ from, to }) => `${from?.id}>${to?.id}`;
  const small = ({ id, code, name }) => ({ id, code, name });

  function setTrip(next) {
    trip = next;
    save('journey', trip);
    answer = null;
    drawPickers();
    draw();
    askForTimes();
  }
  function drawPickers() {
    pickers.replaceChildren(
      stopPicker({ label: 'From', mode: 'any', value: trip.from?.name, onPick: (stop) => setTrip({ ...trip, from: small(stop) }) }),
      stopPicker({ label: 'To', mode: 'any', value: trip.to?.name, onPick: (stop) => setTrip({ ...trip, to: small(stop) }) }),
      makeButton('quiet', '⇅ Swap', () => setTrip({ from: trip.to, to: trip.from })),
    );
  }
  const draw = () => keepFocus(page, redraw);
  function redraw() {
    const isSaved = trips.some((item) => keyOf(item) === keyOf(trip));
    saved.replaceChildren(...trips.map((item) => {
      const button = makeButton('chip', `${item.from.name} → ${item.to.name}`, () => setTrip(item));
      button.setAttribute('aria-pressed', String(keyOf(item) === keyOf(trip)));
      return button;
    }));
    if (trip.from && trip.to) {
      saved.append(makeButton('quiet', isSaved ? '★ Remove this journey' : '☆ Save this journey', () => {
        trips = isSaved ? trips.filter((item) => keyOf(item) !== keyOf(trip)) : [...trips, trip];
        save('journeys', trips);
        draw();
      }));
    }
    list.replaceChildren(...(answer?.services ?? []).slice(0, SHOWN).map((service) => serviceCard(
      { ...service, route: service.mode === 'bus' ? service.route : `${MODE_NAMES[service.mode]} ${service.mode === 'luas' ? service.route : ''}`.trim(), mode: 'any',
        reason: service.label !== 'timetable' || service.mode === 'bus' ? service.reason
          : service.mode === 'luas' ? 'This is the planned time. Tap below to check the trams themselves.' : 'This is the planned time. The Trains tab shows live ones.' },
      { onLive: service.mode === 'train' ? null : () => openLive(service) })));
    note.textContent = !trip.from || !trip.to ? 'Choose where you’re getting on and where you’re going.'
      : !answer ? 'Loading…' : answer.error ?? (answer.services.length ? 'Direct options in the next 90 minutes, earliest arrival first. '
        + (answer.live === 'on' ? '' : 'These are planned times. Check the Luas or Trains tab for live ones.')
        : 'No direct service in the next 90 minutes. Journeys with a change aren’t included yet.');
  }
  async function refresh() {
    if (!trip.from || !trip.to) return null;
    const mine = ++turn;
    let next;
    try { next = await ask('/api/journey', { from: trip.from.id, to: trip.to.id }); } catch (error) { next = { error: error.message, services: [] }; }
    if (mine !== turn) return null;
    answer = next;
    draw();
    return next.error ? null : next.ageSeconds;
  }
  drawPickers();
  return { draw, refresh };
}

const screens = {};
/** Opens a screen and returns what refreshes it. */
export function openScreen(name, stop) {
  const page = $(`${name}-page`);
  screens[name] ??= name === 'journey' ? journeyScreen(page) : stopsScreen(name, page);
  if (stop) screens[name].look?.(stop);
  screens[name].draw();
  return screens[name].refresh;
}
export const closeScreen = () => { turn += 1; };
