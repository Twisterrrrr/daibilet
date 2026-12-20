
export function createCityVenueProjection(rawRows, keysForRow) {
  if (!Array.isArray(rawRows)) throw new TypeError('Expected one canonical published venue snapshot');
  const rows=rawRows.slice();
  const keys=new Map();
  rows.forEach((row,pos)=>{
    for(const key of new Set(keysForRow(row).filter(Boolean))){
      let positions=keys.get(key);
      if(!positions){positions=[];keys.set(key,positions);}
      positions.push(pos);
    }
  });
  return Object.freeze({
    rowCount:rows.length,
    select(subjectKeys){
      const found=new Set();
      for(const k of subjectKeys)for(const pos of keys.get(k)||[])found.add(pos);
      return [...found].sort((a,b)=>a-b).map(pos=>rows[pos]);
    }
  });
}
