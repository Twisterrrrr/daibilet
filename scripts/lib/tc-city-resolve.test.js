const assert = require('node:assert/strict');
const test = require('node:test');
const { resolveTicketscloudCityId } = require('./tc-city-resolve');

test('a renamed Ticketscloud city keeps its existing id and slug', async () => {
  const calls = [];
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      return { rows: [{ id: 'city_463343' }] };
    },
  };
  const id = await resolveTicketscloudCityId(client, {
    cityId: 'city_463343',
    citySlug: 'железногорск-курская-область',
    cityName: 'Железногорск (Курская область)',
  });
  assert.equal(id, 'city_463343');
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /^select id from "City"/);
});

test('a new provider city still uses the slug upsert', async () => {
  const calls = [];
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      return { rows: calls.length === 1 ? [] : [{ id: 'city_existing_slug' }] };
    },
  };
  const id = await resolveTicketscloudCityId(client, {
    cityId: 'city_new', citySlug: 'город', cityName: 'Город',
  });
  assert.equal(id, 'city_existing_slug');
  assert.match(calls[1].sql, /on conflict \(slug\)/);
});

test('a city repeated throughout the catalog is resolved once per import', async () => {
  let queries = 0;
  const client = {
    async query() {
      queries += 1;
      return { rows: [{ id: 'city_463343' }] };
    },
  };
  const cache = new Map();
  const args = { cityId: 'city_463343', citySlug: 'железногорск', cityName: 'Железногорск' };
  assert.equal(await resolveTicketscloudCityId(client, args, cache), 'city_463343');
  assert.equal(await resolveTicketscloudCityId(client, args, cache), 'city_463343');
  assert.equal(queries, 1);
});


test('unnamed exact provider identity is reused without insert', async () => {
  const {lookupUnnamedTicketscloudCity} = require('./tc-city-resolve');
  const calls = [];
  const c = {async query(sql, params){calls.push({sql,params});return {rows:[{id:'city_existing'}]}}};
  const cache = new Map([['city_existing','city_slug_alias']]);
  assert.deepEqual(await lookupUnnamedTicketscloudCity(c,'city_existing',' ',cache),{skip:false,cityId:'city_existing'});
  assert.deepEqual(await lookupUnnamedTicketscloudCity(c,'city_existing','',cache),{skip:false,cityId:'city_existing'});
  assert.equal(calls.length,1); assert.match(calls[0].sql,/for key share/);
});
test('unknown unnamed city does not create or trust alias', async () => {
  const {lookupUnnamedTicketscloudCity} = require('./tc-city-resolve');
  const c = {async query(){return {rows:[]}}}; const cache = new Map([['city_unknown','city_alias']]);
  assert.deepEqual(await lookupUnnamedTicketscloudCity(c,'city_unknown','',cache),{skip:true,cityId:null});
  assert.deepEqual(await lookupUnnamedTicketscloudCity(c,'city_unknown','Name',cache),{skip:false,cityId:null});
});
