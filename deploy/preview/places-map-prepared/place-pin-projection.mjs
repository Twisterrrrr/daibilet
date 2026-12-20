
const geoKey = s => String(s ?? '').trim().toLowerCase().normalize('NFKC');
const MAX_PAGE = 500;
const validPin = p => p && p.id && Number.isFinite(p.latitude) && Number.isFinite(p.longitude)
  && Math.abs(p.latitude) <= 90 && Math.abs(p.longitude) <= 180 && (p.latitude !== 0 || p.longitude !== 0);
const key = (geo, type) => JSON.stringify([geoKey(geo), geoKey(type)]);
export function preparePlacesPinProjection(generation, scopes) {
  const token = String(generation ?? '');
  if (!token) throw new Error('Missing Places generation');
  const groups = new Map();
  for (const scope of scopes) {
    const geo = geoKey(scope.city);
    if (!geo || geo === 'all') throw new Error('Map projection requires an explicit city');
    const group = key(geo, scope.type);
    if (groups.has(group)) throw new Error('Duplicate Places pin scope');
    const pins = scope.pins.map(p => {
      if (!validPin(p)) throw new Error('Invalid Places pin');
      return Object.freeze({ ...p });
    });
    if (new Set(pins.map(p=>p.id)).size !== pins.length) throw new Error('Duplicate Places pin ID');
    groups.set(group, Object.freeze(pins));
  }
  return Object.freeze({
    read({generation, city, type, page=1, limit=250}) {
      // An absent or stale scope never becomes an unscoped read.
      if (String(generation ?? '') !== token) return null;
      const pins = groups.get(key(city,type));
      if (!pins) return null;
      const size = Math.max(1,Math.min(MAX_PAGE,Math.trunc(Number(limit))||250));
      const index = Math.max(1,Math.min(1000,Math.trunc(Number(page))||1));
      const offset = (index-1)*size;
      return {pins:pins.slice(offset,offset+size),total:pins.length,page:index,limit:size,hasMore:offset+size<pins.length};
    }
  });
}
