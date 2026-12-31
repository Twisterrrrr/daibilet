/** Temporary TC_ONLY staging policy. NEXT_PUBLIC is deliberate: the same
 * build-time flag controls SSR, client hydration and image transport config. */
export function holdUnapprovedPlaceMedia():boolean {
  return process.env.NEXT_PUBLIC_DAIBILET_MEDIA_POLICY === 'TC_DIRECT_EVENTS_ONLY';
}
