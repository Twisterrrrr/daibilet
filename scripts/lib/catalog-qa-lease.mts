export const QA_LEASE_POLICY='SPB_MSK_ISOLATED_900_V1' as const;
export const QA_LEASE_MS=900_000, ORDINARY_LEASE_MAX_MS=300_000;
export const QA_PRODUCER_DB='daibilet_catalog_spb_tc_fix_20261231', QA_CONSUMER_DB='daibilet_tc_native_stage_20261231b';
type Env=Record<string,string|undefined>;
function requireQa(ok:unknown):asserts ok {if(!ok)throw Error('ISOLATED_QA_LEASE_HOLD');}
export function qaProducerCapture(protectedPolicy:unknown,env:Env) {
 const opt=env.DAIBILET_CATALOG_QA_LEASE; if(!opt&&!protectedPolicy)return false;
 requireQa(opt===QA_LEASE_POLICY&&protectedPolicy===QA_LEASE_POLICY&&env.DAIBILET_CATALOG_DELIVERY_ROLE==='producer'&&env.DAIBILET_CATALOG_SOURCE_SCOPE==='TC_ONLY');
 const db=new URL(env.DATABASE_URL||'');requireQa(db.hostname==='localhost'&&db.pathname==='/'+QA_PRODUCER_DB&&db.searchParams.get('host')==='/var/lib/daibilet-catalog-producer/pgsocket/');
 return true;
}
export function assertQaLease(native:Record<string,unknown>,manifest:Record<string,unknown>,env:Env) {
 const span=Number(native.expiresAt)-Number(native.builtAt);
 requireQa(Number.isSafeInteger(span)&&span>0&&native.qaLeasePolicy===manifest.qaLeasePolicy);
 if(native.qaLeasePolicy===undefined){requireQa(span<=ORDINARY_LEASE_MAX_MS&&!env.DAIBILET_CATALOG_QA_LEASE);return;}
 requireQa(span===QA_LEASE_MS&&native.qaLeasePolicy===QA_LEASE_POLICY&&env.DAIBILET_CATALOG_QA_LEASE===QA_LEASE_POLICY&&env.DAIBILET_CATALOG_SOURCE_SCOPE==='TC_ONLY');
 if(env.DAIBILET_CATALOG_DELIVERY_ROLE==='producer'){requireQa(!env.DAIBILET_PG_TRANSACTIONAL_CATALOG||env.DAIBILET_PG_TRANSACTIONAL_CATALOG==='0');return;}
 requireQa(env.DAIBILET_CATALOG_DELIVERY_ROLE==='consumer'&&env.DAIBILET_PG_TRANSACTIONAL_CATALOG==='1'&&env.DAIBILET_PG_CATALOG_ADMISSION_V2==='1');
 for(const key of ['DATABASE_URL','DAIBILET_PG_CATALOG_PUBLISHER_URL']) {
  const db=new URL(env[key]||'');requireQa(['127.0.0.1','localhost'].includes(db.hostname)&&db.port==='5438'&&db.pathname==='/'+QA_CONSUMER_DB);
 }
}
