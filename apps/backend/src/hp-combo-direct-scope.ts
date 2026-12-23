// Verified provider products from the archived HP admission inventory, not dated child IDs.
// New physical children of the same product are recognized automatically.
const KNOWN_PRODUCTS = new Set([
  '6a568c1342dd22af7c657577','6a57985cdbd09c2a56d9b928','6a57d115b89ff5768a9c1e5d',
  '6a72a063fdacf08819099ead','6acf80d1b3df7c2d868a9208','6acfc23311a058a3f7ba1c90',
  '6acfcd7d0f00040cb70c79e0','6ad05961ff0552dcd41c7928','6ad06693838d79ad15c32153',
  '6ad072a0efe41bbe68484d18','6aee100c76025f72c1fec4e3','6aee106f6d25914db4ed66ea',
  '6aee11c32924ae2967195cc7','6aee1380255802e6eb48f105','6aee13d7906dbff706435f39',
  '6aee1416255802e6eb48f120','6afb72b1f1d6e9269178ac1e','6afb73928ff5a176ef82e2a7',
  '6afb73ce756792e7bba9c2e7','6afb749c675b91729158e299','6afb759c60299c0ad6398964',
  '6afb75e03f7b467795ad8b34',
]);
const HEX_ID = /^[a-f0-9]{24}$/i;

export function resolveNumberedHpOfferScope(input: {
  venueId: string | null; cityId: string | null; title: string; physicalId: string;
  sourceLinks: readonly { sourceId: string; sourceCode: string; externalId: string | null; metaExternalId: string | null }[];
}) {
  if (input.venueId !== 'venue_683e8e0935b8fc7a60f565d3' || input.cityId !== 'city_498817'
    || !/^(?:комбо|kombo)\s*[1-7]$/iu.test(input.title.trim())) return null;
  const physical = input.physicalId.replace(/^evt_/, '');
  if (!HEX_ID.test(physical)) return null;
  const links = input.sourceLinks.filter(link => link.sourceCode.toUpperCase() === 'TICKETSCLOUD' && link.sourceId === 'src_ticketscloud');
  if (!links.some(link => link.externalId === physical)) return null;
  const metas = [...new Set(links.map(link => link.metaExternalId || '').filter(Boolean))];
  const metaExternalId = metas.length === 1 && HEX_ID.test(metas[0]!) ? metas[0]! : null;
  return { sourceId: 'src_ticketscloud', metaExternalId,
    allowSameProductFallback: Boolean(metaExternalId && KNOWN_PRODUCTS.has(metaExternalId)) };
}

export function verifiedExactTcSessionUrl(id: string | null | undefined, ...urls: (string | null)[]): string | null {
  if (!id || !HEX_ID.test(id)) return null;
  for (const url of urls) {
    if (!url) continue;
    try {
      const u = new URL(url);
      if (u.protocol === 'https:' && ['ticketscloud.com','ticketscloud.org'].includes(u.hostname)
        && /^\/v1\/widgets\/common\/?$/.test(u.pathname)
        && !u.username && !u.password && !u.port && u.searchParams.getAll('event').length === 1
        && u.searchParams.get('event') === id) return url;
    } catch { /* Invalid widget location. */ }
  }
  return null;
}
