import cityRouting from '../../../../data/geo/city-routing.ru.json';
import regionHubs from '../../../../data/geo/region-hubs.ru.json';
import gazetteer from '../../../../data/geo/city-region-gazetteer.ru.json';
import { isRegionGroupedPreviewCity } from '../../app/new-year-ux-preview/preview-geo';

/**
 * Single source of truth for landing city geography: which region a settlement
 * belongs to and whether it is a regional center (a standalone city chip).
 *
 * Cascade for the region: explicit `Город (Область)` suffix -> manual
 * overrides -> curated `city-routing.ru.json` -> curated `region-hubs.ru.json`
 * centers -> generated GeoNames gazetteer. Manual entries always win, so a
 * wrong auto-match can be corrected without touching the generator.
 *
 * The gazetteer is regenerated offline by
 * `apps/web/scripts/build-city-region-gazetteer.mjs`; a catalog sync that adds
 * new towns therefore needs no manual list edits.
 */

const CITY_TO_REGION = cityRouting.cityToRegion as Record<string, string>;
const GAZETTEER_CITIES = gazetteer.cities as Record<string, string>;
const GAZETTEER_CENTERS = Object.values(gazetteer.regionCenters as Record<string, string>);

/** Federal cities are standalone chips and never act as a "region" filter. */
const STANDALONE_REGIONS = new Set(['Москва', 'Санкт-Петербург', 'Севастополь']);

const MANUAL_CITY_REGION_OVERRIDES: Record<string, string> = {
  Азов: 'Ростовская область',
  Арзамас: 'Нижегородская область',
  Армавир: 'Краснодарский край',
  Архангельск: 'Архангельская область',
  Астрахань: 'Астраханская область',
  Белгород: 'Белгородская область',
  Белово: 'Кемеровская область',
  Богданович: 'Свердловская область',
  Борзя: 'Забайкальский край',
  Брянск: 'Брянская область',
  Волжск: 'Республика Марий Эл',
  Гагарин: 'Смоленская область',
  Гатчина: 'Ленинградская область',
  Глазов: 'Удмуртская Республика',
  'Гусиноозёрск': 'Республика Бурятия',
  Дубровицы: 'Московская область',
  Елабуга: 'Республика Татарстан',
  Иваново: 'Ивановская область',
  Жуковский: 'Московская область',
  Забайкальск: 'Забайкальский край',
  Зарайск: 'Московская область',
  Керчь: 'Республика Крым',
  'Кирово-Чепецк': 'Кировская область',
  Ковров: 'Владимирская область',
  Кольчугино: 'Владимирская область',
  Красногорск: 'Московская область',
  Краснотурьинск: 'Свердловская область',
  Кострома: 'Костромская область',
  Курган: 'Курганская область',
  Липецк: 'Липецкая область',
  Лениногорск: 'Республика Татарстан',
  Луганск: 'Луганская область',
  Майкоп: 'Республика Адыгея',
  Махачкала: 'Республика Дагестан',
  'Матвеев Курган': 'Ростовская область',
  Миллерово: 'Ростовская область',
  Могойтуй: 'Забайкальский край',
  Муром: 'Владимирская область',
  Нижневартовск: 'Ханты-Мансийский автономный округ',
  Новокуйбышевск: 'Самарская область',
  'Новый Уренгой': 'Ямало-Ненецкий автономный округ',
  Орск: 'Оренбургская область',
  Пенза: 'Пензенская область',
  Полевской: 'Свердловская область',
  Ржев: 'Тверская область',
  Рославль: 'Смоленская область',
  Салават: 'Республика Башкортостан',
  Саранск: 'Республика Мордовия',
  Саратов: 'Саратовская область',
  Симферополь: 'Республика Крым',
  Ставрополь: 'Ставропольский край',
  Солнечногорск: 'Московская область',
  Тамбов: 'Тамбовская область',
  Таганрог: 'Ростовская область',
  Тимашёвск: 'Краснодарский край',
  Томск: 'Томская область',
  'Улан-Удэ': 'Республика Бурятия',
  Чебоксары: 'Чувашская Республика',
  Чита: 'Забайкальский край',
  'Южно-Сахалинск': 'Сахалинская область',
  'Великий Новгород': 'Новгородская область',
  Владикавказ: 'Республика Северная Осетия - Алания',
  Волгоград: 'Волгоградская область',
  Волхов: 'Ленинградская область',
  Истра: 'Московская область',
  Курск: 'Курская область',
  'Лосино-Петровский': 'Московская область',
  Новосибирск: 'Новосибирская область',
  Одинцово: 'Московская область',
  'Петропавловск-Камчатский': 'Камчатский край',
  Рязань: 'Рязанская область',
  Смоленск: 'Смоленская область',
  Сочи: 'Краснодарский край',
};

export function cleanLandingCityName(city?: string | null): string {
  return String(city || '').replace(/\s*\([^)]*\)\s*$/u, '').trim();
}

/** Lookup key for registries: case-insensitive, `ё` folded to `е`. */
export function normalizeLandingCityKey(city?: string | null): string {
  return cleanLandingCityName(city).toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
}

const REGION_BY_CENTER = new Map(regionHubs.regionCenters
  .filter((item) => !STANDALONE_REGIONS.has(item.centerCity))
  .map((item) => [item.centerCity, item.regionName]));

const REGIONAL_CENTER_KEYS = new Set<string>([
  ...regionHubs.regionCenters.map((item) => normalizeLandingCityKey(item.centerCity)),
  ...GAZETTEER_CENTERS.map((center) => normalizeLandingCityKey(center)),
  // Region capitals present in the geographic routing registry that may be
  // missing from the curated region-hub list.
  ...[
    'Архангельск', 'Астрахань', 'Белгород', 'Брянск', 'Иваново', 'Йошкар-Ола', 'Кострома',
    'Курган', 'Липецк', 'Пенза', 'Саранск', 'Саратов', 'Севастополь', 'Симферополь',
    'Ставрополь', 'Тамбов', 'Томск', 'Улан-Удэ', 'Чебоксары', 'Чита', 'Южно-Сахалинск',
    'Великий Новгород', 'Владикавказ', 'Волгоград', 'Курск', 'Новосибирск',
    'Петропавловск-Камчатский', 'Рязань', 'Смоленск',
  ].map((name) => normalizeLandingCityKey(name)),
]);

export function resolveLandingCityRegion(city?: string | null): string | null {
  if (!city) return null;
  const clean = cleanLandingCityName(city);
  const explicitRegion = String(city).match(/\(([^)]*(?:область|край|республика|округ)[^)]*)\)\s*$/iu)?.[1];
  const region = CITY_TO_REGION[city]
    || CITY_TO_REGION[clean]
    || MANUAL_CITY_REGION_OVERRIDES[clean]
    || explicitRegion
    || REGION_BY_CENTER.get(clean)
    || GAZETTEER_CITIES[normalizeLandingCityKey(clean)]
    || null;
  return !region || STANDALONE_REGIONS.has(region) ? null : region;
}

export function isLandingRegionalCenter(city?: string | null): boolean {
  if (!city) return false;
  if (isRegionGroupedPreviewCity(city)) return false;
  return REGIONAL_CENTER_KEYS.has(normalizeLandingCityKey(city));
}

/** Region display names known to landings (used to resolve region slugs). */
export function listLandingRegionNames(): string[] {
  return [...new Set<string>([
    ...Object.values(CITY_TO_REGION),
    ...regionHubs.regionCenters.map((item) => item.regionName),
    ...gazetteer.regions as string[],
  ])];
}
