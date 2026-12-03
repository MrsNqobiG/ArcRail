/** South African business days for simulated rand settlement (T+1). Dates are "YYYY-MM-DD" in SAST (UTC+2, no DST). */

const iso = (d: Date) => d.toISOString().slice(0, 10);
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const addDays = (s: string, n: number) => { const d = day(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };

/** Easter Sunday (Gregorian, anonymous algorithm). */
function easter(y: number): string {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), dd = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${String(month).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

const FIXED = ["01-01", "03-21", "04-27", "05-01", "06-16", "08-09", "09-24", "12-16", "12-25", "12-26"];

/** Public holidays for a year (Public Holidays Act: a holiday on a Sunday moves to the Monday). */
export function holidays(y: number): Set<string> {
  const out = new Set<string>();
  for (const md of FIXED) {
    const s = `${y}-${md}`;
    out.add(s);
    if (day(s).getUTCDay() === 0) out.add(addDays(s, 1));
  }
  const e = easter(y);
  out.add(addDays(e, -2)); // Good Friday
  out.add(addDays(e, 1)); // Family Day
  return out;
}

export function isBusinessDay(s: string): boolean {
  const dow = day(s).getUTCDay();
  return dow !== 0 && dow !== 6 && !holidays(Number(s.slice(0, 4))).has(s);
}

export function nextBusinessDay(s: string): string {
  let d = addDays(s, 1);
  while (!isBusinessDay(d)) d = addDays(d, 1);
  return d;
}

/** The SAST calendar date of an instant. */
export function sastDate(at: Date): string {
  return iso(new Date(at.getTime() + 2 * 3600_000));
}
