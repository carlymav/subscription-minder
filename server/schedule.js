// Pure date & reminder logic. Dates are plain 'YYYY-MM-DD' strings: renewals and
// expiries are calendar days, so we never want a time zone to shift them.

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isDateStr(s) {
  if (typeof s !== 'string') return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

function parse(s) {
  const m = DATE_RE.exec(s);
  if (!m) throw new Error(`Bad date: ${s}`);
  return [+m[1], +m[2], +m[3]];
}

function fmt(y, mo, d) {
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function daysInMonth(y, mo) {
  return new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

function toDayNumber(s) {
  const [y, mo, d] = parse(s);
  return Date.UTC(y, mo - 1, d) / 86400000;
}

function fromDayNumber(n) {
  const dt = new Date(n * 86400000);
  return fmt(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/** b - a in whole days. */
export function diffDays(a, b) {
  return toDayNumber(b) - toDayNumber(a);
}

export function addDays(s, n) {
  return fromDayNumber(toDayNumber(s) + n);
}

/**
 * Add months, keeping the billing "anchor" day where possible:
 * Jan 31 + 1 month → Feb 28, and with anchorDay 31 the next step → Mar 31.
 */
export function addMonths(s, n, anchorDay) {
  const [y, mo, d] = parse(s);
  const total = (y * 12 + (mo - 1)) + n;
  const ny = Math.floor(total / 12);
  const nmo = (total % 12) + 1;
  const want = anchorDay || d;
  return fmt(ny, nmo, Math.min(want, daysInMonth(ny, nmo)));
}

/** One billing cycle after `s`. */
export function addCycle(s, unit, count = 1, anchorDay) {
  count = Math.max(1, count | 0);
  switch (unit) {
    case 'day': return addDays(s, count);
    case 'week': return addDays(s, 7 * count);
    case 'month': return addMonths(s, count, anchorDay);
    case 'year': return addMonths(s, 12 * count, anchorDay);
    default: throw new Error(`Bad cycle unit: ${unit}`);
  }
}

/** Today's date in an IANA time zone, as YYYY-MM-DD. */
export function todayIn(timeZone, now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** Current hour (0-23) in an IANA time zone. */
export function hourIn(timeZone, now = new Date()) {
  try {
    const h = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now);
    return Number(h);
  } catch {
    return now.getUTCHours();
  }
}

export function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Does this item roll over to a new date by itself once the date passes? */
export function rollsOver(item) {
  return item.kind === 'renewal' && !!item.auto_renew && !!item.cycle_unit;
}

/**
 * For auto-renewing items whose date has passed, move the due date forward to
 * the first occurrence on or after `today`. Returns the (possibly unchanged) date.
 */
export function rollForward(item, today) {
  if (!rollsOver(item)) return item.due_date;
  let due = item.due_date;
  let guard = 0;
  while (diffDays(today, due) < 0 && guard++ < 10000) {
    due = addCycle(due, item.cycle_unit, item.cycle_count, item.anchor_day);
  }
  return due;
}

/**
 * Which reminder rules should fire today for this item?
 *
 * A rule {lead_days, repeat_days} opens a window `lead_days` before the due date.
 * Inside that window it fires once, then again every `repeat_days` (if > 0),
 * through the due date itself. `lastSent(ruleId, dueDate)` returns the date we
 * last reminded for this rule & occurrence, or null.
 */
export function rulesDueToday(item, rules, today, lastSent) {
  const daysLeft = diffDays(today, item.due_date);
  if (daysLeft < 0) return [];
  const due = [];
  for (const rule of rules) {
    if (daysLeft > rule.lead_days) continue;
    const last = lastSent(rule.id, item.due_date);
    if (!last) {
      due.push(rule);
    } else if (rule.repeat_days > 0 && diffDays(last, today) >= rule.repeat_days) {
      due.push(rule);
    }
  }
  return due;
}

/** The next date (>= today) any rule will remind about the current occurrence, or null. */
export function nextReminderDate(item, rules, today, lastSent) {
  if (diffDays(today, item.due_date) < 0) return null;
  let best = null;
  for (const rule of rules) {
    const windowOpens = addDays(item.due_date, -rule.lead_days);
    let next;
    const last = lastSent(rule.id, item.due_date);
    if (diffDays(today, windowOpens) > 0) next = windowOpens;
    else if (!last) next = today;
    else if (rule.repeat_days > 0) {
      next = addDays(last, rule.repeat_days);
      if (diffDays(today, next) < 0) next = today;
    } else continue;
    if (diffDays(next, item.due_date) < 0) continue;
    if (!best || next < best) best = next;
  }
  return best;
}

/** Approximate cost per month, for dashboard totals. */
export function monthlyCost(item) {
  if (item.cost == null || !item.cycle_unit) return null;
  const n = Math.max(1, item.cycle_count || 1);
  const perUnit = { day: 365.25 / 12, week: 365.25 / 12 / 7, month: 1, year: 1 / 12 }[item.cycle_unit];
  return (item.cost * perUnit) / n;
}

export function describeDaysLeft(daysLeft) {
  if (daysLeft < 0) return `${-daysLeft} day${daysLeft === -1 ? '' : 's'} ago`;
  if (daysLeft === 0) return 'today';
  if (daysLeft === 1) return 'tomorrow';
  if (daysLeft < 60) return `in ${daysLeft} days`;
  const months = Math.round(daysLeft / 30.44);
  if (months < 24) return `in ${months} months`;
  return `in ${(daysLeft / 365.25).toFixed(1)} years`;
}
