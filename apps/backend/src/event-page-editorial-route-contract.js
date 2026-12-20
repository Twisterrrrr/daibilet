/**
 * Route eligibility contract shared by the editorial importer and registry.
 * Draft editorial work may use an owned CANDIDATE route at the page's slug.
 * It must never promote that route or accept a path claimed by another page.
 */
export function eventPageDraftEditorialRouteSql(pageAlias = 'page') {
  if (!/^[a-z_][a-z0-9_]*$/iu.test(pageAlias)) throw new Error('Invalid EventPage SQL alias');
  const canonicalPath = `'/events/' || ${pageAlias}.slug`;
  const hasCanonicalCandidateRoute = `EXISTS (
    SELECT 1 FROM "EventPageRoute" editorial_candidate_route
    WHERE editorial_candidate_route."eventPageId" = ${pageAlias}.id
      AND editorial_candidate_route.path = ${canonicalPath}
      AND editorial_candidate_route.kind = 'CANDIDATE'
  )`;
  const hasConflictingRouteOwner = `EXISTS (
    SELECT 1 FROM "EventPageRoute" conflicting_editorial_route
    WHERE conflicting_editorial_route.path = ${canonicalPath}
      AND conflicting_editorial_route."eventPageId" <> ${pageAlias}.id
  )`;
  const hasNoncanonicalCandidateRoute = `EXISTS (
    SELECT 1 FROM "EventPageRoute" noncanonical_editorial_route
    WHERE noncanonical_editorial_route."eventPageId" = ${pageAlias}.id
      AND noncanonical_editorial_route.kind = 'CANDIDATE'
      AND noncanonical_editorial_route.path <> ${canonicalPath}
  )`;
  return {
    hasCanonicalCandidateRoute,
    hasConflictingRouteOwner,
    hasNoncanonicalCandidateRoute,
    eligible: `(${hasCanonicalCandidateRoute}) AND NOT (${hasConflictingRouteOwner}) AND NOT (${hasNoncanonicalCandidateRoute})`,
  };
}
