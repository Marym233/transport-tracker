// Every time in the app is "minutes since midnight at the start of the train's
// day", in Irish time. A train that runs past midnight simply goes above 1440.

const DAY = 1440;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "09:36:30" -> 576.5. Empty -> null. */
export function toMinutes(text) {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text ?? '');
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]) + Number(match[3] ?? 0) / 60;
}

/** Moves a time next to `reference`, so 00:10 on a 23:40 train becomes 24:10. */
export function near(minutes, reference) {
  if (minutes === null || reference === null) return minutes;
  if (minutes - reference < -DAY / 2) return minutes + DAY;
  if (minutes - reference > DAY / 2) return minutes - DAY;
  return minutes;
}

/** 576.5 -> "09:36" */
export function toClock(minutes) {
  if (minutes === null) return null;
  const whole = ((Math.floor(minutes) % DAY) + DAY) % DAY;
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
}

/** "23 Dec 2026" -> "2026-12-23" */
export function toIsoDate(feedDate) {
  const match = /^(\d{1,2}) (\w{3})\w* (\d{4})$/.exec((feedDate ?? '').trim());
  const month = match ? MONTHS.indexOf(match[2].toLowerCase()) + 1 : 0;
  if (!month) return null;
  return `${match[3]}-${String(month).padStart(2, '0')}-${match[1].padStart(2, '0')}`;
}

/** "2026-12-23" -> "23 dec 2026", the way Irish Rail wants it. */
export function toFeedDate(isoDate) {
  const [year, month, day] = isoDate.split('-');
  return `${day} ${MONTHS[Number(month) - 1]} ${year}`;
}

export function addDays(isoDate, days) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The date and time in Ireland, wherever this code is running. */
export function irishNow(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Dublin', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(date).map((part) => [part.type, part.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute) + Number(parts.second) / 60,
  };
}

/** Minutes from the start of `trainDate` until `now`. */
export function minutesInto(trainDate, now) {
  const days = (Date.parse(`${now.date}T00:00:00Z`) - Date.parse(`${trainDate}T00:00:00Z`)) / 86400000;
  return days * DAY + now.minutes;
}
