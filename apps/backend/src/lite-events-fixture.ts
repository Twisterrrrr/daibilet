/**
 * DAIBILET Lite (Events read path): deterministic synthetic catalog fixture.
 *
 * Shared by the parity test and the A/B benchmark. Invented identifiers only:
 * no provider URLs, credentials or live catalog data.
 */
import type { PublicSessionDto } from './types/public.js';
import { timeBucket } from './public-datetime.js';

type FixtureCity = { slug: string; name: string; sourceCitySlug?: string; timeZone: string };

const FIXTURE_CITIES: FixtureCity[] = [
  { slug: 'moskva', name: 'Москва', sourceCitySlug: 'moscow', timeZone: 'Europe/Moscow' },
  { slug: 'sankt-peterburg', name: 'Санкт-Петербург', sourceCitySlug: 'saint-petersburg', timeZone: 'Europe/Moscow' },
  { slug: 'kazan', name: 'Казань', sourceCitySlug: 'kazan', timeZone: 'Europe/Moscow' },
];

const FIXTURE_CATEGORIES = ['Концерты', 'Театр', 'Экскурсии', 'Активный отдых'];
const FIXTURE_SUBCATEGORIES = ['Рок', 'Драма', 'Речная прогулка', 'Квест'];
const FIXTURE_PRICES = [0, 500, 1200, 3000, null];

function moscowDayIso(offsetDays: number, hourMsk = 12): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const [year, month, day] = parts.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, day! + offsetDays, hourMsk - 3, 0, 0)).toISOString();
}

function daysUntilWeekend(): number {
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Moscow', weekday: 'short' }).format(new Date());
  if (weekday === 'Sat' || weekday === 'Sun') return 0;
  const map: Record<string, number> = { Mon: 5, Tue: 4, Wed: 3, Thu: 2, Fri: 1 };
  return map[weekday] ?? 5;
}

function slotsFor(
  idPrefix: string,
  eventId: string,
  dayOffsets: number[],
  timeZone: string,
  hourBase = 10,
): NonNullable<PublicSessionDto['upcomingSlots']> {
  return dayOffsets.map((offsetDays, index) => {
    const startsAt = moscowDayIso(offsetDays, hourBase + index);
    const date = new Date(startsAt);
    return {
      id: `${idPrefix}-slot-${index}`,
      eventId,
      startsAt,
      dateLabel: `${String(date.getUTCDate()).padStart(2, '0')}.${String(date.getUTCMonth() + 1).padStart(2, '0')}`,
      timeLabel: `${String(hourBase + index).padStart(2, '0')}:00`,
      timeBucket: timeBucket(startsAt, timeZone),
      timeZone,
      sourceStatus: 'active',
      vacant: 10 + index,
      purchaseUrl: `https://example.invalid/purchase/${eventId}?slot=${index}`,
    };
  });
}

function baseSession(overrides: Partial<PublicSessionDto> & Pick<PublicSessionDto, 'id' | 'title' | 'city' | 'category'>): PublicSessionDto {
  return {
    slug: overrides.id,
    destination: overrides.city,
    destinationType: 'city',
    venue: 'Площадка',
    venueKind: 'театр',
    tags: [],
    kind: 'SESSION',
    sourceStatus: 'active',
    startsAt: moscowDayIso(0, 12),
    dateLabel: 'дата',
    timeLabel: 'время',
    timeBucket: 'day',
    timeZone: 'Europe/Moscow',
    imageUrl: `https://example.invalid/images/${overrides.id}.jpg`,
    upcomingSlots: slotsFor(overrides.id, overrides.id, [0, 1, 2, 3, 4], 'Europe/Moscow'),
    purchaseProvider: 'TICKETSCLOUD',
    purchaseReady: true,
    purchaseMode: 'widget',
    ...overrides,
  } as PublicSessionDto;
}

/**
 * Catalog sessions: covered rows across three cities plus a cover-gated row,
 * a museum-admission exclusion, an open-date row, repeated covers, a pinned
 * row and mixed providers.
 */
export function buildLiteEventsFixtureSessions(now = new Date()): PublicSessionDto[] {
  void now;
  const weekendOffset = daysUntilWeekend();
  const sessions: PublicSessionDto[] = [];
  let counter = 0;
  for (const city of FIXTURE_CITIES) {
    FIXTURE_CATEGORIES.forEach((category, categoryIndex) => {
      for (let variant = 0; variant < 2; variant += 1) {
        counter += 1;
        const index = counter;
        const id = `evt-${city.slug}-${index}`;
        const provider = index % 2 === 0 ? 'TICKETSCLOUD' : 'TEPLOHOD';
        const offsets = variant === 0
          ? [0, 1, 2, 3, 4]
          : [weekendOffset, weekendOffset + 1, weekendOffset + 2, weekendOffset + 3, weekendOffset + 4];
        // Variant 0 starts in the morning, variant 1 in the evening - the card's
        // `timeBucket` is derived from the start instant exactly like R2 does.
        const slots = slotsFor(id, id, offsets, city.timeZone, variant === 0 ? 10 : 18);
        const priceFrom = FIXTURE_PRICES[index % FIXTURE_PRICES.length]!;
        sessions.push(baseSession({
          id,
          title: `${city.name}: ${category} программа ${variant + 1}`,
          city: city.name,
          citySlug: city.slug,
          sourceCitySlug: city.sourceCitySlug ?? null,
          cityId: `city-${city.slug}`,
          groupKey: index % 6 === 0 ? `merge-${city.slug}-${index}` : null,
          groupEventIds: [id],
          groupedEventsCount: 1,
          sessionCount: 5,
          venueId: `venue-${city.slug}-${variant}`,
          venueSlug: `venue-${city.slug}-${variant}`,
          venue: `Площадка ${city.slug} ${variant + 1}`,
          venueMetroStation: variant === 0 ? 'Центр' : null,
          venueAddress: `ул. Примерная, ${index}`,
          category,
          catalogCategory: { slug: `cat-${categoryIndex}`, title: category },
          catalogSubcategory: { slug: `sub-${categoryIndex}`, title: FIXTURE_SUBCATEGORIES[categoryIndex]! },
          catalogLists: index % 3 === 0 ? [{ key: 'family_kids', title: 'Детям' }] : [],
          subcategories: [FIXTURE_SUBCATEGORIES[categoryIndex]!, `${category} подборка`],
          tags: [`тег-${categoryIndex}`, 'семейное', 'хит'],
          tagLabels: [`тег-${categoryIndex}`],
          ageLimit: index % 4 === 0 ? '0+' : index % 4 === 1 ? '6+' : '18+',
          description: `<p>Описание ${index}. Второе предложение.</p><p>Третье предложение.</p>`,
          startsAt: slots[0]!.startsAt,
          timeBucket: timeBucket(slots[0]!.startsAt, city.timeZone),
          priceFrom,
          priceTo: priceFrom == null ? null : priceFrom + 300,
          vacant: 12,
          imageUrl: `https://example.invalid/images/${city.slug}-${index % 5}.jpg`,
          rating: index % 5 === 0 ? { value: 4.7, count: 42 } : null,
          manualLandingStatus: index === 4 ? 'PINNED' : null,
          landingSlugs: index % 3 === 0 ? ['novyj-god'] : [],
          upcomingSlots: slots,
          purchaseUrl: `https://example.invalid/purchase/${id}`,
          widgetUrl: provider === 'TICKETSCLOUD' ? `https://widget.example.invalid/tc/${id}` : null,
          purchaseProvider: provider,
          purchaseUrlSource: 'offer',
        }));
      }
    });
  }

  // Cover-gated row: R2 drops it from the catalog (both arms must agree).
  sessions.push(baseSession({
    id: 'evt-nocover',
    title: 'Без обложки',
    city: 'Москва',
    citySlug: 'moskva',
    sourceCitySlug: 'moscow',
    category: 'Театр',
    priceFrom: 700,
    imageUrl: null,
  }));

  // Museum admission: excluded from the catalog by title.
  sessions.push(baseSession({
    id: 'evt-hp-museum',
    title: 'Музей Гарри Поттера: входной билет',
    city: 'Москва',
    citySlug: 'moskva',
    venue: 'Музей Гарри Поттера',
    category: 'Экскурсии',
    priceFrom: 900,
  }));

  // Open-date row (matches today/tomorrow/weekend presets by kind).
  sessions.push(baseSession({
    id: 'evt-open-date',
    title: 'Экскурсия с открытой датой',
    city: 'Москва',
    citySlug: 'moskva',
    sourceCitySlug: 'moscow',
    venue: 'Причал',
    venueKind: 'причал',
    category: 'Экскурсии',
    subcategories: ['Речная прогулка'],
    tags: ['вода'],
    kind: 'OPEN_DATE',
    sourceStatus: 'open_date',
    startsAt: '',
    dateLabel: '',
    timeLabel: '',
    priceFrom: 1500,
    upcomingSlots: [],
    // No provider: the R2 control arm hydrates short TC/TEP slot lists from the DB,
    // and this fixture must stay DB-free for the byte parity comparison.
    purchaseProvider: null,
    sessionCount: 1,
  }));

  return sessions;
}
