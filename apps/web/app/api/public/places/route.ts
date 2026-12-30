import {proxyPublicApiRequest} from '@/server/public-api-proxy';
export const dynamic='force-dynamic';
export const revalidate=300;
export async function GET(request:Request){
 const params=new URLSearchParams(new URL(request.url).searchParams);
 if(!params.get('limit'))params.set('limit','36');
 return proxyPublicApiRequest(request,'/api/public/places',{searchParams:params});
}
