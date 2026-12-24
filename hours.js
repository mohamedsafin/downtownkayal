// Opening hours. Times are India time (IST, UTC+5:30), "HH:MM" 24-hour. A closing time earlier than the
// opening time means the shop closes after midnight (e.g. 17:30 to 01:00).
const IST = 5.5 * 3600_000;
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
export const validTime = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(t));

// "17:30" -> "5:30 PM"
export function niceTime(t) {
  const m = toMin(t), h = Math.floor(m / 60), mm = m % 60;
  return `${h % 12 || 12}${mm ? ':' + String(mm).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

// { open, text } for the customer site, and whether orders are taken right now.
// s.is_open is the shop's own on/off switch; hours apply on top when s.hours_enabled.
export function shopStatus(s, now = Date.now()) {
  const hoursText = `${niceTime(s.open_time)} – ${niceTime(s.close_time)}`;
  if (!s.is_open) return { open: false, text: 'Closed right now', hoursText };
  if (!s.hours_enabled) return { open: true, text: 'Open now', hoursText };
  const t = new Date(now + IST); // read with getUTC* = India clock
  const day = t.getUTCDay(), min = t.getUTCHours() * 60 + t.getUTCMinutes();
  const o = toMin(s.open_time), c = toMin(s.close_time), overnight = c <= o;
  const closedDay = (d) => s.closed_days.includes(((d % 7) + 7) % 7);
  // open if inside today's hours, or inside the after-midnight part of yesterday's hours
  const inToday = !closedDay(day) && (overnight ? min >= o : min >= o && min < c);
  const inYesterday = overnight && !closedDay(day - 1) && min < c;
  if (inToday || inYesterday) return { open: true, text: `Open now · until ${niceTime(s.close_time)}`, hoursText };
  // next opening
  for (let k = 0; k < 8; k++) {
    const d = day + k;
    if (closedDay(d) || (k === 0 && min >= o)) continue;
    const when = k === 0 ? '' : k === 1 ? 'tomorrow ' : DAYS[d % 7] + ' ';
    return { open: false, text: `Closed · opens ${when}${niceTime(s.open_time)}`, hoursText };
  }
  return { open: false, text: 'Closed', hoursText };
}
