/** Civil dates; policy chooses its cycle in Moscow, physical slots use their own timezone. */
export const PHYSICAL_SEASONAL_LANDINGS = [
  'international-womens-day', 'maslenitsa', 'graduation', 'salute-9-may', 'moscow-city-day',
] as const;
export type PhysicalSeasonalLanding = (typeof PHYSICAL_SEASONAL_LANDINGS)[number];
export type SeasonalDateRange = { from: string; to: string; peak?: string };
const MSK = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
});
const DAY = 86_400_000;
const iso = (date: Date) => date.toISOString().slice(0, 10);
const utc = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day));

/** Orthodox Paschalion (Julian computus + calendar conversion); cheese week ends 49 days before Pascha.
 * Verified 2026–2030 against https://www.oca.org/fs/paschal-cycle and 2027 against
 * https://www.rop.ru/d/3000/d/svyataya_lubov_kalendar_2027_block.pdf#page=11.
 */
function cheeseWeek(year: number): SeasonalDateRange {
  const d = (19 * (year % 19) + 15) % 30;
  const e = (2 * (year % 4) + 4 * (year % 7) - d + 34) % 7;
  const paschal = d + e + 114;
  const month = Math.floor(paschal / 31);
  const day = (paschal % 31) + 1;
  // In the supported Gregorian product era, April always falls after the century transition.
  const offset = Math.floor(year / 100) - Math.floor(year / 400) - 2;
  const easter = utc(year, month, day + offset).getTime();
  return { from: iso(new Date(easter - 55 * DAY)), to: iso(new Date(easter - 49 * DAY)) };
}

function forYear(slug: PhysicalSeasonalLanding, year: number): SeasonalDateRange {
  switch (slug) {
    case 'international-womens-day': return { from: iso(utc(year, 3, 1)), to: iso(utc(year, 3, 8)) };
    case 'graduation': return { from: iso(utc(year, 6, 1)), to: iso(utc(year, 6, 30)) };
    case 'salute-9-may': return { from: iso(utc(year, 5, 9)), to: iso(utc(year, 5, 9)) };
    case 'maslenitsa': return cheeseWeek(year);
    case 'moscow-city-day': {
      // Keep the existing product convention, not a claim about an official date.
      const first = utc(year, 9, 1);
      const peak = first.getTime() + ((6 - first.getUTCDay() + 7) % 7) * DAY;
      return { from: iso(new Date(peak - DAY)), to: iso(new Date(peak + DAY)), peak: iso(new Date(peak)) };
    }
  }
}
export function isPhysicalSeasonalLanding(slug: string): slug is PhysicalSeasonalLanding {
  return (PHYSICAL_SEASONAL_LANDINGS as readonly string[]).includes(slug);
}
export function resolvePhysicalSeasonalDateRange(slug: PhysicalSeasonalLanding, now = new Date()): SeasonalDateRange {
  const parts = Object.fromEntries(MSK.formatToParts(now).map(p => [p.type, p.value]));
  const year = Number(parts.year);
  const today = parts.year + '-' + parts.month + '-' + parts.day;
  const range = forYear(slug, year);
  return today <= range.to ? range : forYear(slug, year + 1);
}