import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPublicVenueCityRows,
  clearPublicVenueReadCache,
  collapseKnownMoscowPlacesCards,
  filterSessionsToVenueCity,
  isPublicVenueHub,
  lookupVenueCatalogSessionsForTest,
  mapPublicVenueListItem,
  mergeCityPageVenues,
  mergePublicVenueHubRows,
  needsVenueSitemapDetailCheck,
  publicVenueRowMatchesCityFilter,
  resolvePublicVenueCityScopeFromRows,
  resolveExactPlacesCityScopeFromRows,
  publicVenueRowMatchesCatalogFilter,
  publicVenueRowMatchesSubtypeFilter,
  publicVenueRowMatchesTypeFilter,
  publicVenuesForSessionsFromHub,
  resolvePublicVenuesForSessions,
  resolvePublicVenueCanonicalPath,
  resolvePublicVenueKind,
  scoreRelatedVenueCandidate,
  venueTextKeysFuzzyMatch,
} from './public-venue-read.js';
import { buildVenueCityScopeWhere } from './public-venue-lean.js';

test('exact Places scope excludes folded locations and cannot guess an unknown city', () => {
  const rows = [
    { id: 'moscow-real', slug: 'moskva', title: 'Moscow' },
    { id: 'zelenograd', slug: 'zelenograd', title: 'Zelenograd' },
  ];
  const scoped = resolveExactPlacesCityScopeFromRows('moskva', rows);
  assert.deepEqual(scoped?.cityIds, ['moscow-real']);
  assert.deepEqual(scoped?.cityNames, []);
  assert.deepEqual(scoped?.slugPrefixes, []);
  assert.equal(scoped?.exactCity, true);
  assert.ok(scoped);
  assert.deepEqual(buildVenueCityScopeWhere(scoped), {
    cityId: { in: ['moscow-real'] },
    id: { notIn: ['venue_6a61db992378f1120cf08183'] },
  });
  const other = resolveExactPlacesCityScopeFromRows('zelenograd', rows);
  assert.ok(other);
  assert.deepEqual(buildVenueCityScopeWhere(other), { cityId: { in: ['zelenograd'] } });
  const ordinary = resolvePublicVenueCityScopeFromRows('moskva', rows);
  assert.ok(ordinary);
  assert.notDeepEqual(buildVenueCityScopeWhere(ordinary), buildVenueCityScopeWhere(scoped));
  assert.equal(resolveExactPlacesCityScopeFromRows('unknown', rows), null);
});

test('verified shared Moscow PDP takes one rank slot and keeps canonical rather than added counts', () => {
  const alias = { id: 'venue_699498e3853d81471e1819b3', slug: 'comedy-hub-club', template: 'institution', canonicalPath: '/venues/comedy-hub-club', events: 33 };
  const canonical = { ...alias, id: 'venue_61e58a9a7322baa944268c94', events: 27 };
  const other = { ...alias, id: 'unverified', events: 99 };
  const ranked = [other, alias, { ...other, id: 'next' }, canonical];
  assert.deepEqual(collapseKnownMoscowPlacesCards(ranked), [other, canonical, ranked[2]]);
  assert.equal(collapseKnownMoscowPlacesCards(ranked)[1].events, 27);
  assert.deepEqual(collapseKnownMoscowPlacesCards([canonical, other, alias]), [canonical, other]);
  for (const unchanged of [[other, alias], [other, canonical], [canonical, { ...alias, canonicalPath: '/venues/distinct' }]]) {
    assert.deepEqual(collapseKnownMoscowPlacesCards(unchanged), unchanged);
  }
});

test('place type filtering prefers reviewed taxonomy and supports exact club subtype', () => {
  const reviewedClub = { placeType: 'venue', placeSubtype: 'club', type: 'club_bar_restaurant' };
  const reviewedRestaurant = { placeType: 'food', placeSubtype: 'restaurant', type: 'club_bar_restaurant' };
  const unreviewedImport = { placeType: null, placeSubtype: null, type: 'club_bar_restaurant' };

  assert.equal(publicVenueRowMatchesTypeFilter(reviewedClub, 'food,bar,club_bar_restaurant'), false);
  assert.equal(publicVenueRowMatchesTypeFilter(reviewedClub, 'venue'), true);
  assert.equal(publicVenueRowMatchesTypeFilter(reviewedRestaurant, 'food'), true);
  assert.equal(publicVenueRowMatchesTypeFilter(unreviewedImport, 'club_bar_restaurant'), true);
  assert.equal(publicVenueRowMatchesSubtypeFilter(reviewedClub, 'club'), true);
  assert.equal(publicVenueRowMatchesSubtypeFilter({ placeType: 'food', placeSubtype: 'club' }, 'club'), false);
  assert.equal(publicVenueRowMatchesSubtypeFilter(reviewedRestaurant, 'club'), false);
  assert.equal(publicVenueRowMatchesSubtypeFilter(unreviewedImport, 'club'), false);
  assert.equal(publicVenueRowMatchesCatalogFilter(reviewedClub, 'gastro,bar,club_bar_restaurant', 'restaurant,cafe,bar'), false);
  assert.equal(publicVenueRowMatchesCatalogFilter(reviewedRestaurant, 'gastro,bar,club_bar_restaurant', 'restaurant,cafe,bar'), true);
  assert.equal(publicVenueRowMatchesCatalogFilter(unreviewedImport, 'gastro,bar,club_bar_restaurant', 'restaurant,cafe,bar'), true);
});

test('venue list DTO keeps future sessions distinct from all-time events', () => {
  const venue = mapPublicVenueListItem({
    id: 'venue_past', slug: 'venue-past', name: 'Past venue', city: 'Москва',
    kind: 'OTHER', pageStatus: 'PUBLISHED', events: 7, futureSessionCount: 0,
  });
  assert.equal(venue.events, 7);
  assert.equal(venue.futureSessionCount, 0);
});

test('venue list applies the detail indexability gate and canonical resolver', () => {
  const base = {
    id: 'venue_6244a4f4250b6694cf64e526', slug: 'bar-nora', name: 'Бар Нора',
    city: 'Москва', kind: 'CLUB_BAR_RESTAURANT', pageStatus: 'CANDIDATE',
    isIndexable: true, address: 'ул. Тестовая, 1', description: 'Программа клуба',
    futureSessionCount: 2, events: 4,
  };
  assert.equal(mapPublicVenueListItem(base).isIndexable, false);
  assert.equal(mapPublicVenueListItem({ ...base, futureSessionCount: 3 }).isIndexable, false);
  assert.equal(mapPublicVenueListItem({ ...base, pageStatus: 'PUBLISHED', isIndexable: false, futureSessionCount: 0 }).isIndexable, true);
  const museum = mapPublicVenueListItem({
    ...base, kind: 'MUSEUM_ART_SPACE', slug: 'muzei-im-n-ostrovskogo',
    canonicalPath: '/venues/музеи-им-н-островского-5d61087e6be9adfb0dd8425b',
    futureSessionCount: 3,
  });
  assert.equal(museum.canonicalPath, '/venues/muzei-im-n-ostrovskogo');
});

test('city venue links use session relationships for event counters instead of stale hub zeros', async () => {
  const id = 'venue_maikop_hall';
  const hubRows = [{
    id, slug: 'grand-hall', name: 'Grand Hall', title: 'Grand Hall', city: 'Майкоп',
    kind: 'CONCERT_HALL', pageStatus: 'candidate', events: 0, mergedVenueIds: [id],
  }];
  const sessions = [
    { id: 'event-1', venueId: id, groupKey: 'event-1' },
    { id: 'event-2', venueId: id, groupKey: 'event-2' },
    { id: 'event-3', venueId: id, groupKey: 'event-3' },
  ];
  const venues = await resolvePublicVenuesForSessions({ query: async () => ({ rows: [] }) }, sessions, hubRows, 24);
  assert.equal(venues[0]?.events, 3);
  assert.equal(venues[0]?.futureSessionCount, 3);
});

test('sitemap verifies pier-like rows against the authoritative detail type', () => {
  const item = { id: 'venue_686d044da479b3c07a240887', slug: 'ekskursiya-vladimirskii-dvorec', type: 'pier' };
  assert.equal(needsVenueSitemapDetailCheck(item, new Set(), new Map()), true);
  assert.equal(needsVenueSitemapDetailCheck({ ...item, type: 'park' }, new Set(), new Map()), false);
});

test('mergeCityPageVenues prefers content/editorial then appends session venues', () => {
  const merged = mergeCityPageVenues(
    [{ id: 'v1', slug: 'hall-a', name: 'Hall', latitude: null, longitude: null }],
    [
      { id: 'v2', slug: 'nizhny-novgorod-nizhegorodskaya-yarmarka', name: 'Ярмарка', latitude: 56.3, longitude: 43.9 },
      { id: 'v1-dup', slug: 'hall-a', name: 'Hall again', latitude: 1, longitude: 2 },
    ],
    10,
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].slug, 'nizhny-novgorod-nizhegorodskaya-yarmarka');
  assert.equal(merged[1].slug, 'hall-a');
  assert.equal(merged[0].latitude, 56.3);
});

test('publicVenuesForSessionsFromHub matches hub rows by venueId and slug', () => {
  const hubRows = [
    {
      id: 'venue_5ea93efb186c38b2a9d379bd',
      slug: 'мега-кружка-5ea93efb186c38b2a9d379bd',
      name: 'Мега Кружка',
      title: 'Мега Кружка',
      city: 'Мурманск',
      kind: 'CONCERT_HALL',
      pageStatus: 'candidate',
      events: 2,
      mergedVenueIds: ['venue_5ea93efb186c38b2a9d379bd'],
    },
  ];
  const byId = publicVenuesForSessionsFromHub(
    [{ venueId: 'venue_5ea93efb186c38b2a9d379bd', venueSlug: 'mega-kruzhka' }],
    hubRows,
    24,
  );
  assert.equal(byId.length, 1);
  assert.equal(byId[0]?.id, 'venue_5ea93efb186c38b2a9d379bd');

  const bySlug = publicVenuesForSessionsFromHub(
    [{ venueSlug: 'mega-kruzhka', venue: 'Мега Кружка' }],
    hubRows,
    24,
  );
  assert.equal(bySlug.length, 1);
});

test('publicVenueRowMatchesCityFilter accepts nizhny aliases and slug prefix', () => {
  const row = {
    city: 'Нижний Новгород',
    citySlug: 'нижнии-новгород',
    slug: 'nizhny-novgorod-nizhegorodskaya-yarmarka',
  };
  assert.equal(publicVenueRowMatchesCityFilter(row, 'nizhny-novgorod'), true);
  assert.equal(publicVenueRowMatchesCityFilter(row, 'nizhniy-novgorod'), true);
  assert.equal(publicVenueRowMatchesCityFilter(row, 'нижнии-новгород'), true);
  assert.equal(publicVenueRowMatchesCityFilter(row, 'moscow'), false);
});

test('publicVenueRowMatchesCityFilter does not trust a stale city slug over resolved locality', () => {
  assert.equal(publicVenueRowMatchesCityFilter({
    city: 'Абакан',
    citySlug: 'москва',
    slug: 'turbaza-sputnik',
    name: 'Турбаза «Спутник»',
    address: 'Ефремкино, Республика Хакасия',
  }, 'moskva'), false);
  assert.equal(publicVenueRowMatchesCityFilter({
    city: 'Москва',
    citySlug: 'moskva',
    slug: 'abakan-outdoor-place',
    address: 'г. Абакан, Республика Хакасия',
  }, 'moskva'), false);
  assert.equal(publicVenueRowMatchesCityFilter({
    city: 'Москва',
    citySlug: 'moskva',
    slug: 'moscow-yard',
    address: 'г. Москва, ул. Тверская, 1',
  }, 'moskva'), true);
});

test('city build invalidation does not let a new request join an older in-flight build', async () => {
  clearPublicVenueReadCache();
  const scope = { key: 'race-test', cityIds: [], cityNames: [], slugPrefixes: [] };
  let releaseOld!: () => void;
  const oldGate = new Promise<void>((resolve) => { releaseOld = resolve; });
  const oldBuild = buildPublicVenueCityRows(10, {}, scope, async () => {
    await oldGate;
    return ['stale'];
  });
  clearPublicVenueReadCache();
  let newBuildCalls = 0;
  const newBuild = buildPublicVenueCityRows(10, {}, scope, async () => {
    newBuildCalls += 1;
    return ['fresh'];
  });
  assert.deepEqual(await newBuild, ['fresh']);
  releaseOld();
  assert.deepEqual(await oldBuild, ['stale']);
  assert.equal(newBuildCalls, 1);
  clearPublicVenueReadCache();
});

test('parallel shell and full city builds use separate single-flight promises', async () => {
  clearPublicVenueReadCache();
  const scope = { key: 'mode-test', cityIds: [], cityNames: [], slugPrefixes: [] };
  let releaseShell!: () => void;
  let releaseFull!: () => void;
  const shellGate = new Promise<void>((resolve) => { releaseShell = resolve; });
  const fullGate = new Promise<void>((resolve) => { releaseFull = resolve; });
  let shellCalls = 0;
  let fullCalls = 0;

  const shellBuild = buildPublicVenueCityRows(10, { shell: true }, scope, async () => {
    shellCalls += 1;
    await shellGate;
    return [{ id: 'v', events: 0 }];
  });
  const fullBuild = buildPublicVenueCityRows(10, { shell: false }, scope, async () => {
    fullCalls += 1;
    await fullGate;
    return [{ id: 'v', events: 7 }];
  });

  assert.equal(shellCalls, 1);
  assert.equal(fullCalls, 1);
  releaseFull();
  assert.deepEqual(await fullBuild, [{ id: 'v', events: 7 }]);
  releaseShell();
  assert.deepEqual(await shellBuild, [{ id: 'v', events: 0 }]);
  clearPublicVenueReadCache();
});

test('city-scoped venue lookup resolves canonical city IDs and legacy aliases', () => {
  const cities = [
    { id: 'city_moscow', title: 'Москва', slug: 'москва' },
    { id: 'city_zelenograd', title: 'Зеленоград', slug: 'зеленоград' },
    { id: 'city_nizhny', title: 'Нижний Новгород', slug: 'нижнии-новгород' },
    { id: 'city_other', title: 'Пермь', slug: 'пермь' },
  ];
  assert.deepEqual(resolvePublicVenueCityScopeFromRows('moskva', cities), {
    key: 'moskva',
    cityIds: ['city_moscow', 'city_zelenograd'],
    cityNames: ['Москва', 'Зеленоград'],
    slugPrefixes: ['moskva'],
  });
  assert.deepEqual(resolvePublicVenueCityScopeFromRows('nizhny-novgorod', cities), {
    key: 'nizhniy-novgorod',
    cityIds: ['city_nizhny'],
    cityNames: ['Нижний Новгород'],
    slugPrefixes: ['nizhny-novgorod', 'nizhniy-novgorod'],
  });
  assert.equal(resolvePublicVenueCityScopeFromRows('not-a-city', cities), null);
});

test('isPublicVenueHub basic gate', () => {
  assert.equal(isPublicVenueHub(null), false);
  assert.equal(
    isPublicVenueHub({
      id: 'v1',
      name: 'Зал',
      kind: 'CONCERT_HALL',
      pageStatus: 'published',
      events: 3,
    }),
    true,
  );
  assert.equal(
    isPublicVenueHub({
      id: 'v2',
      name: 'Скрытая',
      kind: 'CONCERT_HALL',
      pageStatus: 'HIDDEN',
      events: 5,
    }),
    false,
  );
  assert.equal(
    isPublicVenueHub({
      id: 'v3',
      name: 'Точка сбора у метро',
      kind: 'MEETING_POINT',
      pageStatus: 'published',
      events: 2,
      busEvents: 0,
    }),
    false,
  );
});

test('resolvePublicVenueCanonicalPath drops mismatched location/venues family', () => {
  assert.equal(
    resolvePublicVenueCanonicalPath(
      '/locations/cerkov-svyatogo-apostola-ioanna-yaani-kirik',
      'institution',
      'cerkov-svyatogo-apostola-ioanna-yaani-kirik',
    ),
    '/venues/cerkov-svyatogo-apostola-ioanna-yaani-kirik',
  );
  assert.equal(
    resolvePublicVenueCanonicalPath(
      '/locations/cerkov-svyatogo-apostola-ioanna-yaani-kirik',
      'location',
      'cerkov-svyatogo-apostola-ioanna-yaani-kirik',
    ),
    '/locations/cerkov-svyatogo-apostola-ioanna-yaani-kirik',
  );
  assert.equal(
    resolvePublicVenueCanonicalPath(null, 'location', 'park-a'),
    '/locations/park-a',
  );
});

test('resolvePublicVenueCanonicalPath drops a hashed path that redirects to the clean venue slug', () => {
  assert.equal(
    resolvePublicVenueCanonicalPath(
      '/venues/klub-alekseya-kozlova-590854a3515e350016705a52',
      'institution',
      'klub-alekseya-kozlova',
    ),
    '/venues/klub-alekseya-kozlova',
  );
  assert.equal(
    resolvePublicVenueCanonicalPath(
      '/venues/other-real-canonical',
      'institution',
      'venue-alias',
    ),
    '/venues/other-real-canonical',
  );
});

test('venueTextKeysFuzzyMatch rejects bare Музей against longer museum titles', () => {
  assert.equal(venueTextKeysFuzzyMatch('музей', 'музей истории мотовилихинских заводов'), false);
  assert.equal(venueTextKeysFuzzyMatch('музей', 'музей пермских древностей'), false);
  assert.equal(
    venueTextKeysFuzzyMatch(
      'музей истории мотовилихинских заводов',
      'музей истории мотовилихинских заводов',
    ),
    true,
  );
  assert.equal(
    venueTextKeysFuzzyMatch(
      'музей живописца бориса семенова',
      'музей живописца бориса семенова зал 1',
    ),
    true,
  );
});

test('lookupVenueCatalogSessions does not attach Sortavala Музей session to Perm museums', () => {
  const sortavalaSession = {
    id: 'sess-sortavala',
    title: 'Экскурсия в галерею «Золотой век СССР»',
    venue: 'Музей',
    venueSlug: 'muzei-6a3c4d6383b8d636bb8567dd',
    venueId: 'venue_6a3c4d6383b8d636bb8567dd',
    city: 'Сортавала',
    startsAt: '2026-08-10T06:00:00.000Z',
  };
  const childHallSession = {
    id: 'sess-child',
    title: 'Local tour',
    venue: 'Музей истории Мотовилихинских заводов Холл',
    venueSlug: 'perm-muzey-motovilihinskih-zavodov-holl',
    venueId: 'venue_child',
    city: 'Пермь',
    startsAt: '2026-08-11T06:00:00.000Z',
  };
  const matched = lookupVenueCatalogSessionsForTest(
    ['venue_perm_motov'],
    [sortavalaSession, childHallSession],
    [
      {
        id: 'venue_perm_motov',
        slug: 'perm-muzey-motovilihinskih-zavodov',
        title: 'Музей истории Мотовилихинских заводов',
        name: 'Музей истории Мотовилихинских заводов',
      },
    ],
  );
  assert.equal(matched.some((s: { id: string }) => s.id === 'sess-sortavala'), false);
  assert.equal(matched.some((s: { id: string }) => s.id === 'sess-child'), true);

  const drevnosti = lookupVenueCatalogSessionsForTest(
    ['venue_perm_drev'],
    [sortavalaSession],
    [
      {
        id: 'venue_perm_drev',
        slug: 'perm-muzey-permskikh-drevnostey',
        title: 'Музей пермских древностей',
        name: 'Музей пермских древностей',
      },
    ],
  );
  assert.equal(drevnosti.length, 0);
});

test('scoreRelatedVenueCandidate keeps museums away from standup clubs', () => {
  assert.ok(
    scoreRelatedVenueCandidate('museum', 'Эрмитаж', 'museum', 'Русский музей', 3) >
      scoreRelatedVenueCandidate('museum', 'Эрмитаж', 'attraction', 'Исаакиевский собор', 1),
  );
  assert.ok(scoreRelatedVenueCandidate('museum', 'Эрмитаж', 'attraction', 'Кунсткамера', 0) > 0);
  assert.equal(scoreRelatedVenueCandidate('museum', 'Эрмитаж', 'club_bar_restaurant', 'Stage StandUp Club', 40), -1);
  assert.equal(scoreRelatedVenueCandidate('museum', 'Эрмитаж', 'bar', 'POPRAVKA BAR', 10), -1);
  assert.equal(scoreRelatedVenueCandidate('museum', 'Эрмитаж', 'theater', 'Дом Шрёдера', 5), -1);
});

test('resolvePublicVenueKind maps cathedrals to temple public kind', () => {
  assert.equal(resolvePublicVenueKind('ATTRACTION', 'Исаакиевский собор', 'СПб'), 'museum');
  assert.equal(resolvePublicVenueKind('ATTRACTION', 'Спас на Крови', 'СПб'), 'museum');
  assert.equal(resolvePublicVenueKind('OUTDOOR_LOCATION', 'Знаменский кафедральный собор', null), 'temple');
  assert.equal(resolvePublicVenueKind('ATTRACTION', 'Петропавловская крепость', 'СПб'), 'attraction');
  assert.equal(resolvePublicVenueKind('ATTRACTION', 'Бункер-42 на Таганке', 'Москва'), 'attraction');
});

test('lookupVenueCatalogSessions drops foreign-city name twins', () => {
  const krasnoyarskHermitage = {
    id: 'sess-krsk',
    title: 'CALL ME KARIZMA / КРАСНОЯРСК',
    venue: 'Государственный Эрмитаж (Зимний дворец)',
    venueSlug: 'эрмитаж-60019685bed87cd0f9ee6310',
    venueId: 'venue_krsk_hermitage',
    city: 'Красноярск',
    citySlug: 'krasnoyarsk',
    startsAt: '2027-04-18T13:00:00.000Z',
  };
  const spbLocal = {
    id: 'sess-spb',
    title: 'Вечер в Эрмитаже',
    venue: 'Государственный Эрмитаж (Зимний дворец)',
    venueSlug: 'ermitazh',
    venueId: 'ven_spbboats_ermitazh',
    city: 'Санкт-Петербург',
    citySlug: 'санкт-петербург',
    startsAt: '2026-09-10T16:00:00.000Z',
  };
  const matched = lookupVenueCatalogSessionsForTest(
    ['ven_spbboats_ermitazh'],
    [krasnoyarskHermitage, spbLocal],
    [
      {
        id: 'ven_spbboats_ermitazh',
        slug: 'ermitazh',
        title: 'Государственный Эрмитаж (Зимний дворец)',
        name: 'Государственный Эрмитаж (Зимний дворец)',
        city: 'Санкт-Петербург',
        citySlug: 'санкт-петербург',
      },
    ],
  );
  assert.equal(matched.some((s: { id: string }) => s.id === 'sess-krsk'), false);
  assert.equal(matched.some((s: { id: string }) => s.id === 'sess-spb'), true);

  const filtered = filterSessionsToVenueCity([krasnoyarskHermitage, spbLocal], {
    city: 'Санкт-Петербург',
    citySlug: 'санкт-петербург',
  });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, 'sess-spb');
});

test('venue city filter treats legacy Maikop and public Maykop slugs as the same city', () => {
  const event = {
    id: 'evt-uglystephan-maykop',
    venueId: 'venue_portal_maykop',
    city: 'Майкоп',
    citySlug: 'maykop',
  };
  const filtered = filterSessionsToVenueCity([event], {
    city: 'Майкоп',
    citySlug: 'маикоп',
  });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, event.id);
});

test('saleable fortress is one museum card, not a parallel sight', () => {
  assert.equal(
    resolvePublicVenueKind('ATTRACTION', 'Петропавловская крепость', 'СПб', { totalEvents: 1 }),
    'museum',
  );
  assert.equal(
    resolvePublicVenueKind(
      'MUSEUM_ART_SPACE',
      'Петропавловская крепость. Алексеевский равелин (внутренняя территория, ближе к пляжу со стороны Кронверкского пролива)',
      'СПб',
      { totalEvents: 1 },
    ),
    'museum',
  );

  const merged = mergePublicVenueHubRows([
    {
      id: 'venue_fortress_sight',
      slug: 'saint-petersburg-petropavlovskaya-krepost',
      name: 'Петропавловская крепость',
      title: 'Петропавловская крепость',
      city: 'Санкт-Петербург',
      address: 'Территория Петропавловская Крепость, 3',
      kind: 'ATTRACTION',
      events: 0,
      pageStatus: 'PUBLISHED',
    },
    {
      id: 'venue_ravelin_museum',
      slug: 'alekseevskiy-ravelin',
      name: 'Петропавловская крепость. Алексеевский равелин (внутренняя территория, ближе к пляжу со стороны Кронверкского пролива)',
      title: 'Петропавловская крепость. Алексеевский равелин (внутренняя территория, ближе к пляжу со стороны Кронверкского пролива)',
      city: 'Санкт-Петербург',
      address: 'ул. территория Петропавловская крепость, дом 3У',
      kind: 'MUSEUM_ART_SPACE',
      events: 1,
      pageStatus: 'CANDIDATE',
    },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.name, 'Петропавловская крепость');
  assert.equal(String(merged[0]?.kind).toUpperCase(), 'MUSEUM_ART_SPACE');
  assert.equal(merged[0]?.events, 1);
  assert.equal(merged[0]?.mergedVenueIds?.length, 2);
});

test('saleable museum-like attraction moves to museum, plain sight stays attraction', () => {
  assert.equal(
    resolvePublicVenueKind('ATTRACTION', 'Екатерининский дворец', 'Пушкин, Садовая ул., 7', { totalEvents: 3 }),
    'museum',
  );
  assert.equal(
    resolvePublicVenueKind('ATTRACTION', 'Дворцовая площадь', 'Санкт-Петербург', { totalEvents: 3 }),
    'attraction',
  );
  // Ticketable palace-museum → /venues even before our own offers appear.
  assert.equal(
    resolvePublicVenueKind('ATTRACTION', 'Екатерининский дворец', 'Пушкин, Садовая ул., 7', { totalEvents: 0 }),
    'museum',
  );
  assert.equal(
    resolvePublicVenueKind('ATTRACTION', 'Исаакиевский собор', 'СПб', { totalEvents: 0 }),
    'museum',
  );
});
