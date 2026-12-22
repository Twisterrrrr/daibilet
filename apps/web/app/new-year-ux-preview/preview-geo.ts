import regionHubs from '../../../../data/geo/region-hubs.ru.json';

const CITY_GROUPS: Record<string, string> = {
  Зеленоград: 'Москва',
  Пушкин: 'Санкт-Петербург',
};

const REGION_GROUPED_CITIES = new Set(['Анадырь', 'Салехард']);

const REGION_CENTER_NAMES = new Set(regionHubs.regionCenters.map((item) => item.centerCity));

/**
 * Regional centers treated as separate destinations on thematic landings.
 * Shared by SSR (`preview-data.ts`) and the compact client index
 * (`preview-index.ts`) so both facets compute the same `filterable` answer.
 */
export const THEMATIC_REGIONAL_CENTER_NAMES: ReadonlySet<string> = new Set([
  ...REGION_CENTER_NAMES,
  // Region capitals that are present in the geographic routing registry but
  // are not yet represented in the curated region-hub list.
  'Архангельск',
  'Астрахань',
  'Белгород',
  'Брянск',
  'Иваново',
  'Йошкар-Ола',
  'Кострома',
  'Курган',
  'Липецк',
  'Пенза',
  'Саранск',
  'Саратов',
  'Севастополь',
  'Симферополь',
  'Ставрополь',
  'Тамбов',
  'Томск',
  'Улан-Удэ',
  'Чебоксары',
  'Чита',
  'Южно-Сахалинск',
  'Великий Новгород',
  'Владикавказ',
  'Нальчик',
  'Волгоград',
  'Курск',
  'Новосибирск',
  'Мурманск',
  'Биробиджан',
  'Петропавловск-Камчатский',
  'Рязань',
  'Смоленск',
]);

function cleanCityName(city?: string | null): string {
  return String(city || '').replace(/\s*\([^)]*\)\s*$/u, '').trim();
}

export function cleanThematicPreviewCityName(city?: string | null): string {
  return cleanCityName(city);
}

export function normalizeThematicPreviewCity(city?: string | null): string {
  const clean = cleanCityName(city);
  return CITY_GROUPS[clean] || clean;
}

export function isRegionGroupedPreviewCity(city?: string | null): boolean {
  return REGION_GROUPED_CITIES.has(cleanCityName(city));
}

export function isThematicRegionalCenter(city?: string | null): boolean {
  return THEMATIC_REGIONAL_CENTER_NAMES.has(cleanCityName(city)) && !isRegionGroupedPreviewCity(city);
}

type CityRepresentativeCandidate = {
  city?: string | null;
  regionCenter?: boolean | null;
};

/**
 * Representative event of a normalized city facet, independent of index order:
 *  1. the city itself (`cleanCityName(city) === facet name`);
 *  2. otherwise an explicit regional-center member (`regionCenter === true`);
 *  3. otherwise any member of the normalized group (legacy fallback).
 */
export function pickThematicCityRepresentative<T extends CityRepresentativeCandidate>(
  events: readonly T[],
  name: string,
): T | undefined {
  const target = cleanCityName(name);
  const exact = events.find((event) => cleanCityName(event.city) === target);
  if (exact) return exact;
  const center = events.find(
    (event) => normalizeThematicPreviewCity(event.city) === name && event.regionCenter === true,
  );
  if (center) return center;
  return events.find((event) => normalizeThematicPreviewCity(event.city) === name);
}

/**
 * Single `filterable` rule for a city facet, shared by SSR and client.
 * Only explicit regional centers (Москва, СПб, Казань…) stay separate
 * destinations; every other settlement folds into its region facet
 * (Химки → Московская область). A town without a known region — e.g. newly
 * appeared small towns like Гусев, Кстово, Шерегеш — must NOT become a
 * standalone chip just because its region mapping is missing.
 */
export function isFilterablePreviewCity(name: string): boolean {
  return isThematicRegionalCenter(name);
}

