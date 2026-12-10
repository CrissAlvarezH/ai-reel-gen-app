// Cron expressions: minute hour day-of-month month day-of-week, in a time zone (IANA, "America/Bogota") or, without
// one, this machine's local time. Each field takes *, numbers, ranges, lists and steps (*/15, 1-5, 8,20, 9-17/2); in
// the last one 0 and 7 are Sunday. As in crontab, when both day fields are restricted a day that fits either of them
// counts. In a zone, a time its clocks skip (the hour lost when summer time starts) doesn't happen that day.
type Cron = {minute: Set<number>; hour: Set<number>; dom: Set<number>; month: Set<number>; dow: Set<number>; either: boolean};

function field(text: string, min: number, max: number) {
  const out = new Set<number>();
  for (const part of text.split(',')) {
    const m = part.match(/^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/);
    if (!m) return null;
    const step = m[3] ? Number(m[3]) : 1;
    const from = m[1] ? Number(m[1]) : min;
    const to = !m[1] || m[3] ? (m[2] ? Number(m[2]) : max) : m[2] ? Number(m[2]) : from;
    if (!step || from < min || to > max || from > to) return null;
    for (let i = from; i <= to; i += step) out.add(i);
  }
  return out;
}

export function parseCron(expr: string): Cron | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minute, hour, dom, month, dow] = [field(parts[0], 0, 59), field(parts[1], 0, 23), field(parts[2], 1, 31), field(parts[3], 1, 12), field(parts[4], 0, 7)];
  if (!minute || !hour || !dom || !month || !dow) return null;
  if (dow.delete(7)) dow.add(0);
  return {minute, hour, dom, month, dow, either: !parts[2].startsWith('*') && !parts[4].startsWith('*')};
}

/* ───── Wall clocks ───── */

// A wall clock is kept as a Date whose UTC fields are that clock's (so the arithmetic on days never meets a zone).
const formats = new Map<string, Intl.DateTimeFormat>();
function format(tz: string) {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'});
    formats.set(tz, f);
  }
  return f;
}

// Whether it's a time zone this runtime knows.
export function validZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    format(tz);
    return true;
  } catch {
    return false;
  }
}

// This machine's (the browser's, on a page): what a schedule saved from here means.
export const localZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
};

// The wall clock in that zone at that moment.
export function wallOf(d: Date, tz?: string): Date {
  if (!tz) return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()));
  const p: Record<string, number> = {};
  for (const x of format(tz).formatToParts(d)) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second, d.getMilliseconds()));
}

// The moment that zone's clocks show that wall time; null if they skip it. When they show it twice (summer time ends),
// one of them.
function momentOf(w: Date, tz?: string): Date | null {
  if (!tz) return new Date(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate(), w.getUTCHours(), w.getUTCMinutes());
  let t = w.getTime();
  for (let i = 0; i < 3; i++) {
    const next = w.getTime() - (wallOf(new Date(t), tz).getTime() - t);
    if (next === t) break;
    t = next;
  }
  return wallOf(new Date(t), tz).getTime() === w.getTime() ? new Date(t) : null;
}

/* ───── When it runs ───── */

function dayFits(c: Cron, w: Date) {
  if (!c.month.has(w.getUTCMonth() + 1)) return false;
  const dom = c.dom.has(w.getUTCDate());
  const dow = c.dow.has(w.getUTCDay());
  return c.either ? dom || dow : dom && dow;
}

export function cronMatches(expr: string, d: Date, tz?: string) {
  const c = parseCron(expr);
  if (!c) return false;
  const w = wallOf(d, tz);
  return c.minute.has(w.getUTCMinutes()) && c.hour.has(w.getUTCHours()) && dayFits(c, w);
}

// The next time it fires after `from`; null if the expression is wrong or the date never comes (31 de febrero).
export function nextRun(expr: string, from = new Date(), tz?: string) {
  const c = parseCron(expr);
  if (!c) return null;
  const hours = [...c.hour].sort((a, b) => a - b);
  const minutes = [...c.minute].sort((a, b) => a - b);
  const f = wallOf(from, tz);
  // Five years: the wait for a 29 de febrero.
  for (let i = 0; i < 5 * 366; i++) {
    const day = new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth(), f.getUTCDate() + i));
    if (!dayFits(c, day)) continue;
    for (const h of hours)
      for (const m of minutes) {
        const w = new Date(day.getTime() + (h * 60 + m) * 60_000);
        if (w.getTime() + 3 * 3600_000 <= f.getTime()) continue; // well before `from` in any zone's change of hour
        const t = momentOf(w, tz);
        if (t && t > from) return t;
      }
  }
  return null;
}

// The next n times it runs after `from`, in order (fewer if it stops happening).
export function nextRuns(expr: string, n: number, from = new Date(), tz?: string) {
  const out: Date[] = [];
  for (let t = nextRun(expr, from, tz); t && out.length < n; t = nextRun(expr, t, tz)) out.push(t);
  return out;
}
