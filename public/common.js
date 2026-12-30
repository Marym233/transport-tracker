// Small helpers shared by every screen.
export const $ = (id) => document.getElementById(id);

// The first question is always "is it really coming?", so the labels answer it.
export const LABELS = { live: 'On its way', timetable: 'Not confirmed', waiting: 'Not set off yet', ghost: 'May not be coming', lost: 'Signal lost', cancelled: 'Cancelled' };

// Text always goes in as text, never as HTML, so nothing in a feed can run.
export function make(tag, className, ...content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.append(...content.filter((item) => item !== null && item !== undefined));
  return element;
}

export function makeButton(className, text, onClick) {
  const button = make('button', className, text);
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

export async function ask(path, query = {}) {
  let response;
  try { response = await fetch(`${path}?${new URLSearchParams(query)}`); } catch { throw new Error('Can’t reach the app. Check your internet connection.'); }
  if (response.status === 429) throw new Error('The app is very busy. Try again in a minute.');
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(body?.error ?? 'Something went wrong. Try again in a minute.');
  // Time spent waiting in a cache on the way here counts towards its age too.
  if ('ageSeconds' in body) body.ageSeconds += Number(response.headers.get('Age')) || 0;
  return body;
}

export function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
export function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private window */ }
}

export function agoText(seconds) {
  if (seconds < 5) return 'just now';
  if (seconds < 90) return `${seconds} seconds ago`;
  return `${Math.floor(seconds / 60)} min ago`;
}
/** Redraws, then puts keyboard focus back on the same button. */
export function keepFocus(container, redraw) {
  const { activeElement } = document;
  const same = container.contains(activeElement) && activeElement.tagName === 'BUTTON' ? activeElement.textContent : null;
  redraw();
  if (same !== null && !activeElement.isConnected) [...container.querySelectorAll('button')].find((button) => button.textContent === same)?.focus();
}
export const distanceText = (metres) => (metres < 1000 ? `${Math.round(metres / 10) * 10} m` : `${(metres / 1000).toFixed(1)} km`);
