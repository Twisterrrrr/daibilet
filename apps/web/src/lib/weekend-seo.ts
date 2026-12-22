import { inCityPrepositional } from '@/lib/city-declension';
import type { WeekendWindow } from '@/lib/weekend-window';

/**
 * Title/H1/description for the «На выходных» landing carry the concrete window
 * dates, so the document answers «на этих выходных» instead of the generic
 * intent name. URL, canonical and robots policy stay the existing intent ones.
 */
export type WeekendIntentSeo = {
  title: string;
  h1: string;
  description: string;
};

export function buildWeekendIntentSeo(input: {
  cityName?: string | null;
  window: WeekendWindow;
}): WeekendIntentSeo {
  const label = input.window.titleLabel;
  const city = String(input.cityName || '').trim();
  if (city) {
    const inCity = inCityPrepositional(city);
    return {
      title: `На выходных ${inCity} ${label}: афиша и билеты | Дайбилет`,
      h1: `На выходных ${inCity}: ${label}`,
      description: `Что посмотреть ${inCity} на выходных ${label}: концерты, экскурсии, спектакли и другие события. Актуальные даты, цены и билеты онлайн.`,
    };
  }
  return {
    title: `На выходных ${label}: афиша событий и билеты | Дайбилет`,
    h1: `На выходных: ${label}`,
    description: `Афиша на ближайшие выходные ${label}: концерты, экскурсии, спектакли, выставки и другие события в городах России. Билеты онлайн.`,
  };
}

export function buildWeekendBlockHeading(window: WeekendWindow, key: WeekendWindow['key']): string {
  return key === 'current' ? `Эти выходные: ${window.titleLabel}` : `Следующие выходные: ${window.titleLabel}`;
}
