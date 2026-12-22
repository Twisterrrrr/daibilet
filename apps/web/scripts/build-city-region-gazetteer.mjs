#!/usr/bin/env node
/**
 * Builds `data/geo/city-region-gazetteer.ru.json` from GeoNames country dumps.
 *
 * Usage (offline, manual):
 *   node apps/web/scripts/build-city-region-gazetteer.mjs <geonames-dir> <out-json>
 *
 * <geonames-dir> must contain RU.txt and UA.txt unpacked from
 * https://download.geonames.org/export/dump/RU.zip and UA.zip (CC-BY 4.0).
 *
 * Only settlement rows (feature class `P`) are used. A settlement is kept when
 * it has population >= MIN_POPULATION or is an administrative center (PPLA*).
 * The region list is a static geographic constant: it is keyed by GeoNames
 * admin1 codes and does not change when the catalog sync adds new towns.
 * Crimea/Sevastopol come from UA dumps because RU rows there carry a wrong
 * admin1 code and zero population.
 */
import { createReadStream, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

const MIN_POPULATION = 1000;

/** GeoNames admin1 code -> [Daibilet region name, administrative center]. */
const REGIONS = {
  'RU.01': ['Республика Адыгея', 'Майкоп'],
  'RU.03': ['Республика Алтай', 'Горно-Алтайск'],
  'RU.04': ['Алтайский край', 'Барнаул'],
  'RU.05': ['Амурская область', 'Благовещенск'],
  'RU.06': ['Архангельская область', 'Архангельск'],
  'RU.07': ['Астраханская область', 'Астрахань'],
  'RU.08': ['Республика Башкортостан', 'Уфа'],
  'RU.09': ['Белгородская область', 'Белгород'],
  'RU.10': ['Брянская область', 'Брянск'],
  'RU.11': ['Республика Бурятия', 'Улан-Удэ'],
  'RU.12': ['Чеченская Республика', 'Грозный'],
  'RU.13': ['Челябинская область', 'Челябинск'],
  'RU.15': ['Чукотский автономный округ', 'Анадырь'],
  'RU.16': ['Чувашская Республика', 'Чебоксары'],
  'RU.17': ['Республика Дагестан', 'Махачкала'],
  'RU.19': ['Республика Ингушетия', 'Магас'],
  'RU.20': ['Иркутская область', 'Иркутск'],
  'RU.21': ['Ивановская область', 'Иваново'],
  'RU.22': ['Кабардино-Балкарская Республика', 'Нальчик'],
  'RU.23': ['Калининградская область', 'Калининград'],
  'RU.24': ['Республика Калмыкия', 'Элиста'],
  'RU.25': ['Калужская область', 'Калуга'],
  'RU.27': ['Карачаево-Черкесская Республика', 'Черкесск'],
  'RU.28': ['Республика Карелия', 'Петрозаводск'],
  'RU.29': ['Кемеровская область', 'Кемерово'],
  'RU.30': ['Хабаровский край', 'Хабаровск'],
  'RU.31': ['Республика Хакасия', 'Абакан'],
  'RU.32': ['Ханты-Мансийский автономный округ', 'Ханты-Мансийск'],
  'RU.33': ['Кировская область', 'Киров'],
  'RU.34': ['Республика Коми', 'Сыктывкар'],
  'RU.37': ['Костромская область', 'Кострома'],
  'RU.38': ['Краснодарский край', 'Краснодар'],
  'RU.40': ['Курганская область', 'Курган'],
  'RU.41': ['Курская область', 'Курск'],
  'RU.42': ['Ленинградская область', 'Санкт-Петербург'],
  'RU.43': ['Липецкая область', 'Липецк'],
  'RU.44': ['Магаданская область', 'Магадан'],
  'RU.45': ['Республика Марий Эл', 'Йошкар-Ола'],
  'RU.46': ['Республика Мордовия', 'Саранск'],
  'RU.47': ['Московская область', 'Москва'],
  'RU.48': ['Москва', 'Москва'],
  'RU.49': ['Мурманская область', 'Мурманск'],
  'RU.50': ['Ненецкий автономный округ', 'Нарьян-Мар'],
  'RU.51': ['Нижегородская область', 'Нижний Новгород'],
  'RU.52': ['Новгородская область', 'Великий Новгород'],
  'RU.53': ['Новосибирская область', 'Новосибирск'],
  'RU.54': ['Омская область', 'Омск'],
  'RU.55': ['Оренбургская область', 'Оренбург'],
  'RU.56': ['Орловская область', 'Орёл'],
  'RU.57': ['Пензенская область', 'Пенза'],
  'RU.59': ['Приморский край', 'Владивосток'],
  'RU.60': ['Псковская область', 'Псков'],
  'RU.61': ['Ростовская область', 'Ростов-на-Дону'],
  'RU.62': ['Рязанская область', 'Рязань'],
  'RU.63': ['Республика Саха (Якутия)', 'Якутск'],
  'RU.64': ['Сахалинская область', 'Южно-Сахалинск'],
  'RU.65': ['Самарская область', 'Самара'],
  'RU.66': ['Санкт-Петербург', 'Санкт-Петербург'],
  'RU.67': ['Саратовская область', 'Саратов'],
  'RU.68': ['Республика Северная Осетия - Алания', 'Владикавказ'],
  'RU.69': ['Смоленская область', 'Смоленск'],
  'RU.70': ['Ставропольский край', 'Ставрополь'],
  'RU.71': ['Свердловская область', 'Екатеринбург'],
  'RU.72': ['Тамбовская область', 'Тамбов'],
  'RU.73': ['Республика Татарстан', 'Казань'],
  'RU.75': ['Томская область', 'Томск'],
  'RU.76': ['Тульская область', 'Тула'],
  'RU.77': ['Тверская область', 'Тверь'],
  'RU.78': ['Тюменская область', 'Тюмень'],
  'RU.79': ['Республика Тыва', 'Кызыл'],
  'RU.80': ['Удмуртская Республика', 'Ижевск'],
  'RU.81': ['Ульяновская область', 'Ульяновск'],
  'RU.83': ['Владимирская область', 'Владимир'],
  'RU.84': ['Волгоградская область', 'Волгоград'],
  'RU.85': ['Вологодская область', 'Вологда'],
  'RU.86': ['Воронежская область', 'Воронеж'],
  'RU.87': ['Ямало-Ненецкий автономный округ', 'Салехард'],
  'RU.88': ['Ярославская область', 'Ярославль'],
  'RU.89': ['Еврейская автономная область', 'Биробиджан'],
  'RU.90': ['Пермский край', 'Пермь'],
  'RU.91': ['Красноярский край', 'Красноярск'],
  'RU.92': ['Камчатский край', 'Петропавловск-Камчатский'],
  'RU.93': ['Забайкальский край', 'Чита'],
  'UA.11': ['Республика Крым', 'Симферополь'],
  'UA.20': ['Севастополь', 'Севастополь'],
};

const CYRILLIC = /[\u0400-\u04FF]/;

function normalizeKey(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ');
}

async function collect(file, isCyrillicName) {
  /** @type {Map<string, {region: string, population: number}>} */
  const cities = new Map();
  let rows = 0;
  let kept = 0;
  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    rows += 1;
    const f = line.split('\t');
    if (f[6] !== 'P') continue;
    const entry = REGIONS[`${f[8]}.${f[10]}`];
    if (!entry) continue;
    const population = Number(f[14]) || 0;
    const fcode = String(f[7] || '');
    const isAdminCenter = fcode.startsWith('PPLA');
    if (population < MIN_POPULATION && !isAdminCenter) continue;
    // A shared Russian name (for example the historic name "Ставрополь" of
    // Tolyatti) must not beat the real administrative center: rank PPLA first.
    const rank = fcode === 'PPLA' ? 3 : isAdminCenter ? 2 : 1;
    const names = [f[1], ...String(f[3] || '').split(',')]
      .map((name) => String(name || '').trim())
      .filter((name) => name && name.length <= 64 && (isCyrillicName ? CYRILLIC.test(name) : !CYRILLIC.test(name)));
    if (!names.length) continue;
    kept += 1;
    const region = entry[0];
    for (const name of names) {
      const key = normalizeKey(name);
      if (!key) continue;
      const previous = cities.get(key);
      const better = !previous
        || rank > previous.rank
        || (rank === previous.rank && population > previous.population);
      if (better) cities.set(key, { region, population, rank });
    }
  }
  return { cities, rows, kept };
}

async function main() {
  const [sourceDir, outFile] = process.argv.slice(2);
  if (!sourceDir || !outFile) throw new Error('Usage: build-city-region-gazetteer.mjs <geonames-dir> <out-json>');
  const ru = await collect(join(sourceDir, 'RU.txt'), true);
  const ua = await collect(join(sourceDir, 'UA.txt'), true);
  const cities = new Map(ru.cities);
  // Crimea/Sevastopol come from the UA dump; an RU row must never override them.
  for (const [key, value] of ua.cities) cities.set(key, value);
  const cityEntries = [...cities.entries()]
    .map(([name, value]) => [name, value.region])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const sortedPairs = (pairs) => pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const regionCenters = Object.fromEntries(sortedPairs(Object.values(REGIONS).map(([region, center]) => [region, center])));
  const payload = {
    source: 'GeoNames dump (RU.txt, UA.txt), CC-BY 4.0 (https://www.geonames.org/)',
    minPopulation: MIN_POPULATION,
    generatedAt: new Date().toISOString(),
    regions: sortedPairs(Object.keys(regionCenters).map((region) => [region, region])).map(([region]) => region),
    regionCenters,
    cities: Object.fromEntries(cityEntries),
  };
  const text = JSON.stringify(payload) + '\n';
  writeFileSync(outFile, text, 'utf8');
  console.log(JSON.stringify({
    rows: ru.rows, kept: ru.kept, uaRows: ua.rows, uaKept: ua.kept,
    cities: cityEntries.length, regions: payload.regions.length, bytes: Buffer.byteLength(text),
  }));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
