// Reads the National Transport Authority's live bus feed (GTFS-Realtime).
// It needs a free key: https://developer.nationaltransport.ie/

const BASE = 'https://api.nationaltransport.ie/gtfsr/v2';
const seconds = (value) => (value === undefined || value === null || value === '' ? null : Number(value));
const isoDate = (date) => (/^\d{8}$/.test(date ?? '') ? `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}` : null);

/** Joins both answers into one entry per trip and day. */
export function parseLive(updates, vehicles) {
  if (!Array.isArray(updates?.entity) || !Array.isArray(vehicles?.entity)) throw new Error('The NTA sent something that is not live bus data');
  const trips = new Map();
  const entry = (trip) => {
    const key = `${isoDate(trip.start_date)} ${trip.trip_id}`;
    if (!trips.has(key)) trips.set(key, { route: trip.route_id, cancelled: false, calls: [], position: null });
    return trips.get(key);
  };
  for (const { trip_update: update } of updates.entity) {
    if (!update?.trip?.trip_id) continue;
    const live = entry(update.trip);
    live.cancelled = update.trip.schedule_relationship === 'CANCELED';
    live.calls = (update.stop_time_update ?? []).map((call) => ({
      sequence: Number(call.stop_sequence),
      delay: seconds(call.departure?.delay) ?? seconds(call.arrival?.delay),
      skipped: call.schedule_relationship === 'SKIPPED',
    })).sort((a, b) => a.sequence - b.sequence);
  }
  for (const { vehicle } of vehicles.entity) {
    const { latitude, longitude } = vehicle?.position ?? {};
    if (!vehicle?.trip?.trip_id || !latitude || !longitude) continue;
    entry(vehicle.trip).position = { latitude, longitude, at: seconds(vehicle.timestamp) };
  }
  const made = [updates, vehicles].map((feed) => seconds(feed.header?.timestamp)).filter(Boolean);
  return { madeAt: made.length ? Math.min(...made) : null, trips };
}

export function ntaFeed(key, fetcher = fetch) {
  const get = async (name) => {
    const response = await fetcher(`${BASE}/${name}?format=json`, { headers: { 'x-api-key': key }, signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`The NTA answered with error ${response.status}`);
    return response.json();
  };
  return async () => parseLive(...await Promise.all([get('TripUpdates'), get('Vehicles')]));
}

/** Seconds late at a stop: the last known delay carries forward along the route. */
export function delayAt(calls, sequence) {
  let delay = null;
  for (const call of calls) {
    if (call.sequence > sequence) break;
    if (call.delay !== null) delay = call.delay;
  }
  return delay;
}

/** Straight-line metres between two places. */
export function metresBetween(latitude1, longitude1, latitude2, longitude2) {
  const radians = Math.PI / 180;
  const a = Math.sin((latitude2 - latitude1) * radians / 2) ** 2
    + Math.cos(latitude1 * radians) * Math.cos(latitude2 * radians) * Math.sin((longitude2 - longitude1) * radians / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

