import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { CityHeroStrip } from '../components/CityHeroStrip.client';
import { CITY_HUB_CONFIG, resolveCityHubConfig } from './city-hub-config';

test('actual city hub hero SSR shows only the active seasonal badge without removing the hero', () => {
  for (const [slug, seasonMonth, active] of [
    ['saint-petersburg', 12, false],
    ['saint-petersburg', 6, true],
    ['moscow', 12, false],
    ['moscow', 9, true],
    ['tyumen', 12, true],
    ['tyumen', 3, true],
    ['tyumen', 4, false],
    ['unknown-city-slug', 7, false],
  ] as const) {
    for (const editorial of [false, true]) {
      const hubConfig = resolveCityHubConfig(slug);
      const html = renderToStaticMarkup(createElement(CityHeroStrip, {
        city: {
          id: slug, slug, name: 'Test city', title: 'Test city',
          type: 'city', events: 12, venues: 7, categories: {},
          heroImageUrl: '/offline-local-only.jpg',
        },
        stats: { events: 12, venues: 7, categories: 0 },
        guide: null,
        hasTravel: false,
        hubConfig,
        seasonMonth,
        editorial,
      }));
      assert.ok(html.includes('data-city-hero'));
      assert.match(html, /<h1[^>]*>Test city<\/h1>/);
      const expectedLabel = active ? hubConfig?.highlightSeason?.label : undefined;
      for (const config of Object.values(CITY_HUB_CONFIG)) {
        const label = config.highlightSeason?.label;
        if (label) assert.equal(html.includes(label), label === expectedLabel, slug + ' month ' + seasonMonth);
      }
    }
  }
});
