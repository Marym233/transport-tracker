const REFRESH_MS = 30000;
const LABELS = { live: 'Live', timetable: 'Timetable only', ghost: 'Possible ghost', lost: 'Signal lost', cancelled: 'Cancelled' };
const $ = (id) => document.getElementById(id);
const open = new Map(); // train -> its loaded history, so a refresh keeps it open
let turn = 0;           // so a slow old answer can't replace a newer one
let updatedAt = null;
let live = false;

// Text always goes in as text, never as HTML, so nothing in the feed can run.
function make(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

async function ask(path, query = {}) {
  let response;
  try { response = await fetch(`${path}?${new URLSearchParams(query)}`); } catch { throw new Error('Can’t reach the app’s server. Is it still running?'); }
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

const remember = (code) => { try { localStorage.setItem('station', code); } catch { /* private window */ } };
const remembered = () => { try { return localStorage.getItem('station'); } catch { return null; } };
const lateText = (late) => late > 0 ? `${late} min late` : late < 0 ? `${-late} min early` : 'On time';
const dayText = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-IE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

function dueText(train) {
  if (train.label === 'cancelled') return 'Cancelled';
  if (train.label === 'ghost') return `${train.dueIn < 0 ? 'Was due' : 'Due'} ${train.scheduled}`;
  if (train.dueIn < 0) return 'Overdue';
  return train.dueIn === 0 ? 'Due' : `${train.dueIn} min`;
}

function showHistory(box, { days, typical }) {
  const usual = typical === null ? 'Not enough matching days to say what’s usual.'
    : typical === 0 ? 'Usually on time here.' : `Usually ${Math.abs(typical)} min ${typical > 0 ? 'late' : 'early'} here.`;
  const list = make('ul');
  for (const day of days) {
    const item = make('li');
    const result = day.result === 'recorded' ? lateText(day.late) : day.result[0].toUpperCase() + day.result.slice(1);
    item.append(make('span', '', dayText(day.date)), make('span', '', result));
    list.append(item);
  }
  box.replaceChildren(make('p', '', usual), list);
}

function trainCard(train, station) {
  const key = `${station} ${train.train} ${train.date}`;
  const card = make('li');
  const top = make('div', 'top');
  const due = make('span', 'due', dueText(train));
  top.append(make('span', 'where', train.destination), due);

  const times = make('p', 'times');
  if (train.expected && train.expected !== train.scheduled) {
    times.append(make('s', '', train.scheduled), `${train.expected} · ${lateText(train.late)}`);
  } else times.append(`${train.scheduled}${train.expected ? ' · On time' : ' planned'}`);
  times.append(` · from ${train.origin} · ${train.train}`);

  const ago = train.lastSeen ? ` Last recorded ${train.lastSeen.minutesAgo < 1 ? 'just now' : `${train.lastSeen.minutesAgo} min ago`}.` : '';
  const button = make('button', 'past', 'Recent days');
  button.type = 'button';
  const box = make('div', 'history');
  const setOpen = (isOpen) => { box.hidden = !isOpen; button.setAttribute('aria-expanded', String(isOpen)); };
  setOpen(open.has(key));
  if (open.get(key)) showHistory(box, open.get(key));
  button.addEventListener('click', async () => {
    if (!box.hidden) { open.delete(key); setOpen(false); return; }
    box.replaceChildren(make('p', '', 'Loading…'));
    setOpen(true);
    try {
      const history = await ask('/api/history', { train: train.train, date: train.date, station });
      open.set(key, history);
      showHistory(box, history);
    } catch (error) { box.replaceChildren(make('p', '', error.message)); }
  });
  card.append(top, times, make('span', `badge ${train.label}`, LABELS[train.label]), make('p', 'reason', train.reason + ago), button, box);
  return card;
}

function showAge() {
  if (!live || updatedAt === null) return;
  const seconds = Math.round((Date.now() - updatedAt) / 1000);
  $('status').textContent = seconds < 90 ? `Updated ${seconds} seconds ago` : `Updated ${Math.floor(seconds / 60)} min ago – these times are old`;
}

async function refresh() {
  const station = $('station').value;
  const replay = $('replay').checked;
  if (!station || (replay && !$('time').value)) return;
  const mine = ++turn;
  try {
    const board = await ask('/api/board', replay ? { station, replay: $('time').value } : { station });
    if (mine !== turn) return;
    $('error').hidden = true;
    $('title').textContent = board.name;
    document.title = `${board.name} trains`;
    live = board.mode === 'live';
    updatedAt = live ? Date.now() - board.ageSeconds * 1000 : null;
    if (live) showAge();
    else $('status').textContent = `Replay of ${dayText(board.date)} at ${board.time}. Not live.`;
    // Redrawing would drop keyboard focus, so put it back on the same button.
    const focused = [...document.querySelectorAll('.past')].indexOf(document.activeElement);
    $('trains').replaceChildren(...board.trains.map((train) => trainCard(train, station)));
    if (focused >= 0) document.querySelectorAll('.past')[focused]?.focus();
    $('empty').hidden = board.trains.length > 0;
    $('empty').textContent = live
      ? 'Irish Rail lists no trains from here in the next hour.'
      : 'No saved trains from here in that hour. The replay only covers DART, Cork, Drogheda and M3 Parkway trains.';
  } catch (error) {
    if (mine !== turn) return;
    // Old times stay on screen, and the "Updated" line shows their age.
    if (updatedAt === null) $('status').textContent = '';
    $('error').textContent = error.message;
    $('error').hidden = false;
  }
}

function change() {
  // Never leave one station's trains under another station's name.
  $('trains').replaceChildren();
  $('empty').hidden = true;
  $('error').hidden = true;
  $('title').textContent = $('station').selectedOptions[0]?.textContent ?? 'Train times';
  $('status').textContent = 'Loading…';
  live = false;
  updatedAt = null;
  refresh();
}

async function start() {
  try {
    const { stations, replayDate } = await ask('/api/stations');
    $('station').replaceChildren(...stations.map(({ code, name }) => new Option(name, code)));
    const saved = remembered();
    $('station').value = stations.some(({ code }) => code === saved) ? saved : 'CNLLY';
    $('station').disabled = false;
    if (replayDate) $('replay-label').textContent = `Replay ${dayText(replayDate)}`;
    else $('replay').closest('label').hidden = true;
  } catch (error) {
    $('status').textContent = '';
    $('error').textContent = error.message;
    $('error').hidden = false;
    return;
  }
  $('controls').addEventListener('submit', (event) => event.preventDefault());
  $('station').addEventListener('change', () => { remember($('station').value); change(); });
  $('replay').addEventListener('change', () => { $('replay-time').hidden = !$('replay').checked; change(); });
  $('time').addEventListener('change', change);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('replay').checked) refresh(); });
  setInterval(() => { if (!document.hidden && !$('replay').checked) refresh(); }, REFRESH_MS);
  setInterval(showAge, 1000);
  change();
}
start();
