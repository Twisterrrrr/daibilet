const CITY_GROUPS: Record<string, string> = {
  Зеленоград: 'Москва',
  Пушкин: 'Санкт-Петербург',
};

const REGION_GROUPED_CITIES = new Set(['Анадырь', 'Салехард']);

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
