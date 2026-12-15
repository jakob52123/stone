export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const beijing = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export const bj = ms => beijing.format(ms);

export function parseSchedule(value) {
  // Modern Shanghai is UTC+8. Round-trip through the named zone to reject JS date rollover.
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(value)) {
    const ms = Date.parse(value.replace(' ', 'T') + ':00+08:00');
    if (Number.isFinite(ms) && bj(ms) === value) return ms;
  }
  throw new Error('scheduleAt 应为合法的北京时间 YYYY-MM-DD HH:MM 或 null');
}

export function nextPublishTime(now, clock) {
  const today = `${bj(now).slice(0, 10)} ${clock}`;
  const at = parseSchedule(today);
  return at > now ? today : bj(at + DAY);
}

export function delivery(scheduleAt, now, maxDays) {
  if (scheduleAt === null) return 'immediate';
  const instant = parseSchedule(scheduleAt);
  const civil = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short' });
  if ([instant - HOUR, instant + HOUR].some(ms => civil.format(ms) === civil.format(instant))) return 'local';
  const ahead = instant - now;
  return ahead >= 2 * HOUR + 20 * MINUTE && ahead <= maxDays * DAY ? 'native' : 'local';
}

// Adapter timestamps may be epoch seconds/ms, zoned ISO, or Beijing wall time.
export function postTime(value) {
  if (/^\d{10}(\d{3})?$/.test(String(value))) return Number(value) * (String(value).length === 10 ? 1000 : 1);
  if (typeof value !== 'string') return NaN;
  const wall = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d)(?::([0-5]\d))?$/.exec(value);
  if (wall) {
    try { return parseSchedule(`${wall[1]} ${wall[2]}`) + Number(wall[3] ?? 0) * 1000; }
    catch { return NaN; }
  }
  return /(?:Z|[+-]\d\d:?\d\d)$/.test(value) ? Date.parse(value) : NaN;
}
