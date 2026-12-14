'use strict';
// School calendar helpers. All calendar dates are local 'YYYY-MM-DD' strings in the configured time zone.
const { db, settings } = require('./db');

function localDate(d = new Date(), tz = settings().timezone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
const today = () => localDate();
function addDays(ds, n) {
  const d = new Date(ds + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function weekday(ds) { const w = new Date(ds + 'T12:00:00Z').getUTCDay(); return w === 0 ? 7 : w; }
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z'));

function loadCalendar() {
  return {
    s: settings(),
    months: db.prepare('SELECT * FROM months WHERE archived = 0 ORDER BY start_date, id').all(),
    pauses: db.prepare('SELECT * FROM pauses ORDER BY start_date').all(),
  };
}

function monthFor(ds, cal) {
  return cal.months.find((m) => m.start_date && m.end_date && m.start_date <= ds && ds <= m.end_date) || null;
}

/** Status of one calendar day for one school. */
function dayStatus(school, ds, cal) {
  const { s } = cal;
  if (s.pilotStart && ds < s.pilotStart) return { active: false, reason: 'before_pilot' };
  if (s.pilotEnd && ds > s.pilotEnd) return { active: false, reason: 'after_pilot' };
  const days = String(school.weekdays || '1,2,3,4,5').split(',').map(Number);
  if (!days.includes(weekday(ds))) return { active: false, reason: 'no_school_day' };
  const pause = cal.pauses.find((p) => (p.school_id == null || p.school_id === school.id) && p.start_date <= ds && ds <= p.end_date);
  if (pause) return { active: false, reason: 'pause', label: pause.label };
  const month = monthFor(ds, cal);
  if (!month) return { active: false, reason: 'no_month' };
  return { active: true, month };
}

function nextActiveDay(school, ds, cal, predicate = () => true) {
  for (let i = 1; i <= 400; i++) {
    const d = addDays(ds, i);
    if (cal.s.pilotEnd && d > cal.s.pilotEnd) return null;
    const st = dayStatus(school, d, cal);
    if (st.active && predicate(d, st)) return d;
  }
  return null;
}

function countActiveDays(school, from, to, cal) {
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (dayStatus(school, d, cal).active) n++;
  return n;
}

module.exports = { localDate, today, addDays, weekday, isDate, loadCalendar, monthFor, dayStatus, nextActiveDay, countActiveDays };
