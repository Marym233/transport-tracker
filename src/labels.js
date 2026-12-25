// Decides how far a train time can be trusted. This is the heart of the app.
// No network and no clock in here: the same input always gives the same answer,
// which is what makes it testable.

/** A point must be this overdue before its silence means anything. */
export const OVERDUE_MINUTES = 10;
/** One silent point could be a faulty sensor. Two is a pattern. */
export const SILENT_POINTS = 2;

const seenAt = (point, now) => {
  const times = [point.departed, point.arrived].filter((time) => time !== null && time <= now);
  return times.length ? Math.max(...times) : null;
};

/** The last place the train was recorded, and how late it was there. */
export function lastSeen(journey, now) {
  let latest = null;
  journey.points.forEach((point, index) => {
    const at = seenAt(point, now);
    if (at === null) return;
    const departed = point.departed !== null && point.departed <= now;
    const planned = departed && point.scheduledDeparture !== null ? point.scheduledDeparture : point.scheduled;
    latest = { index, name: point.name, at, departed, late: at - planned };
  });
  // Sitting at the first station before leaving is not "running early".
  if (latest && !latest.departed && latest.index === 0) latest.late = 0;
  return latest;
}

/**
 * @param journey  from parseJourney, or null when the feed has none
 * @param codes    the station's codes (some stations have several)
 * @param now      minutes since the start of the train's day
 * @param tracked  Set of places that normally do record trains
 */
export function judge(journey, codes, now, tracked) {
  if (!journey) return { label: 'timetable', reason: 'Irish Rail has no tracking for this train.' };

  const at = journey.points.findIndex((point) => codes.includes(point.code) && point.type !== 'T');
  const stop = journey.points[at];
  if (stop?.type === 'C' && seenAt(stop, now) === null) {
    return { label: 'cancelled', reason: 'Irish Rail has marked this stop as cancelled.' };
  }

  const seen = lastSeen(journey, now);
  const passed = Boolean(stop) && (
    (stop.departed !== null && stop.departed <= now)
    || (at === journey.points.length - 1 && stop.arrived !== null && stop.arrived <= now)
    || (seen !== null && seen.index > at));

  // Places after the last sighting that normally record trains, where this one
  // should already have been, even allowing for how late it was running.
  const delay = Math.max(0, seen?.late ?? 0);
  const silent = journey.points.filter((point, index) =>
    index > (seen?.index ?? -1) && point.type !== 'C' && tracked.has(point.code)
    && point.scheduled !== null && point.scheduled + delay + OVERDUE_MINUTES <= now);

  if (seen) {
    const facts = { seen, passed };
    if (silent.length >= SILENT_POINTS) {
      return { ...facts, label: 'lost', reason: `Not recorded since ${seen.name}, though it should have passed ${silent.length} more tracked points.` };
    }
    return { ...facts, label: 'live', reason: `${seen.departed ? 'Left' : 'At'} ${seen.name}.` };
  }
  if (silent.length >= SILENT_POINTS) {
    return { label: 'ghost', passed, reason: `Should have passed ${silent.length} tracked points, but none has recorded it.` };
  }
  if (now < journey.start) return { label: 'timetable', passed, reason: `Not due to leave ${journey.origin} yet.` };
  return { label: 'timetable', passed, reason: 'No live position. This is the planned time.' };
}
