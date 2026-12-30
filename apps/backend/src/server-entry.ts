import type { Server } from 'node:http';
import './bootstrap-env.js';
import { prisma } from '@daibilet/db';
import { buildAdminEventChangeRequestDetailDto, buildAdminEventChangeRequestsDto } from './admin-event-change-requests.dto.js';
import { createAdminEventChangeRequestsRouteHandler } from './admin-event-change-requests-handler.js';
import { createAdminEventsRouteHandler } from './admin-events-handler.js';
import { createAdminEventsReadRouteHandler } from './admin-events-read-handler.js';
import { buildAdminEventDetailDto, buildAdminEventsListDto } from './admin-events.dto.js';
import { applyApprovedEventChangeRequest } from './event-change-request-applier.js';
import { reviewEventChangeRequest } from './event-change-request-review.js';
import { createAdminLandingsRouteHandler } from './admin-landings-handler.js';
import { createAdminDestinationPdpRouteHandler } from './destination-pdp-handler.js';
import { createAdminOrdersRouteHandler } from './admin-orders-handler.js';
import { createAdminOrdersReadRouteHandler } from './admin-orders-read-handler.js';
import { buildAdminOrdersListDto } from './admin-orders.dto.js';
import { createAdminAuthConfig } from './auth.js';
import { readBackendEnv } from './env.js';
import { updateAdminEventOverride, updateAdminLandingMatch, upsertAdminOrderTicket } from './dto.js';
import { buildPublicCatalogCountDto, buildPublicCatalogDto, clearPublicCatalogDtoCache, isTransactionalCatalogEnabled,
  readCommittedPlaces, startStageIdleCatalogProbe } from './public-catalog.dto.js';
import { createLiteEventsCatalogService } from './lite-events-service.js';
import { buildPublicArticlePageDto, buildPublicArticlesListDto, clearPublicArticlesDtoCache } from './public-articles.dto.js';
import { createPublicArticlesRouteHandler } from './public-articles-handler.js';
import { createPublicCatalogRouteHandler } from './public-catalog-handler.js';
import { buildPublicCityDto, buildPublicDestinationsDto, clearPublicCityDtoCache, warmPreparedCityHubSources } from './public-city.dto.js';
import { createPublicCityRouteHandler } from './public-city-handler.js';
import { buildPublicEventDto, buildPublicEventSchedulePage, clearPublicEventDtoCache } from './public-event.dto.js';
import { createPublicEventRouteHandler } from './public-event-handler.js';
import { buildPublicSearchDto, buildPublicSearchResultsDto } from './public-search.dto.js';
import { createPublicSearchRouteHandler } from './public-search-handler.js';
import { buildPublicHomeDto, buildPublicHomePreviewDto, clearPublicHomeDtoCache, warmPublicHomeLandingDtos } from './public-home.dto.js';
import { createPublicHomeLandingRouteHandler } from './public-home-landing-handler.js';
import { buildPublicLandingPageDto, buildPublicLandingsCatalogDto, clearPublicLandingDtoCache } from './public-landing.dto.js';
import { buildPublicVenueDto, buildPublicVenuesDto, buildPublicVenueEventCountsDto, clearPublicVenueDtoCache } from './public-venue.dto.js';
import { createPublicVenueRouteHandler } from './public-venue-handler.js';
import { loadVenueMapTip } from './public-venue-map-tip.js';
import { createPublicReadStackWarmer } from './public-warmup.js';
import { publicCatalogQuerySchema } from './types/schemas.js';
import { parseSearchParams } from './validation.js';
import {
  db,
  handleRequest,
  invalidatePublicCaches,
  registerPublicCacheInvalidator,
  registerPublicCacheWarmer,
  registerPublicCitySocialPreviewBuilder,
  registerPublicEventSocialPreviewBuilder,
  registerPublicVenueSocialPreviewBuilder,
  registerPublicArticleSocialPreviewBuilder,
  startServer,
} from './server.js';
import { createAdminReviewsRouteHandler, createPublicReviewsRouteHandler } from './reviews-handler.js';
import { createValidatedHandler } from './validated-handler.js';
import { withStaffEditorialGateway } from './staff-editorial-gateway.js';

const env = readBackendEnv();
const host = '127.0.0.1';
const adminAuth = createAdminAuthConfig(env);
const publicFlags = {
  catalog: env.DAIBILET_TS_PUBLIC_CATALOG === '1',
};
const adminFlags = {
  events: env.DAIBILET_TS_ADMIN_EVENTS === '1',
  orders: env.DAIBILET_TS_ADMIN_ORDERS === '1',
};
// DAIBILET Lite Events read path: default OFF; the flag is read per request in
// the service so a restart is not needed to roll back to R2.
const liteEventsCatalog = createLiteEventsCatalogService();
registerPublicCacheInvalidator(() => {
  clearPublicCatalogDtoCache();
  clearPublicCityDtoCache();
  clearPublicEventDtoCache();
  clearPublicVenueDtoCache();
  clearPublicArticlesDtoCache();
  clearPublicHomeDtoCache();
  clearPublicLandingDtoCache();
});
registerPublicCacheWarmer(async () => warmPublicHomeLandingDtos());
registerPublicCacheWarmer(createPublicReadStackWarmer({
  flags: { ...publicFlags, city: true, venue: true },
  buildCatalog: () => buildPublicCatalogDto(parseSearchParams(publicCatalogQuerySchema, new URLSearchParams())),
  buildDestinations: async () => {
    const payload = await buildPublicDestinationsDto();
    await warmPreparedCityHubSources();
    return payload;
  },
  buildVenues: () => buildPublicVenuesDto(new URLSearchParams()),
}));
registerPublicCitySocialPreviewBuilder((_db: unknown, slug: string) => buildPublicCityDto(slug));
registerPublicEventSocialPreviewBuilder((_db: unknown, slug: string) => buildPublicEventDto(slug));
registerPublicVenueSocialPreviewBuilder((_db: unknown, slug: string) => buildPublicVenueDto(slug));
registerPublicArticleSocialPreviewBuilder((_db: unknown, slug: string) => buildPublicArticlePageDto(slug));
const server = startServer({
  host,
  port: env.PORT,
  prewarmBeforeListen: env.DAIBILET_PUBLIC_PREWARM_BEFORE_LISTEN === '1',
  handler: withStaffEditorialGateway(createValidatedHandler(handleRequest, {
    adminAuth,
    routeHandlers: [
      createPublicCatalogRouteHandler({
        buildPublicCatalog: isTransactionalCatalogEnabled() ? buildPublicCatalogDto : liteEventsCatalog.buildCatalog,
        ...(isTransactionalCatalogEnabled() ? { cacheControl: 'no-store' as const } : {}),
        invalidatePublicCatalog: () => invalidatePublicCaches('public catalog refresh'),
        buildPublicCatalogCount: buildPublicCatalogCountDto,
      }),
      createPublicCityRouteHandler({
        buildDestinations: buildPublicDestinationsDto,
        buildCity: buildPublicCityDto,
      }),
      createPublicEventRouteHandler({
        snapshotResponsesNoStore: isTransactionalCatalogEnabled(),
        buildPublicEvent: buildPublicEventDto,
        buildPublicEventSchedule: buildPublicEventSchedulePage,
      }),
      createPublicSearchRouteHandler({
        buildSearch: buildPublicSearchDto,
        buildResults: buildPublicSearchResultsDto,
      }),
      createPublicHomeLandingRouteHandler({
        buildHome: buildPublicHomeDto,
        buildHomePreview: buildPublicHomePreviewDto,
        buildLanding: buildPublicLandingPageDto,
        buildLandingsCatalog: buildPublicLandingsCatalogDto,
        invalidateCaches: invalidatePublicCaches,
      }),
      createPublicArticlesRouteHandler({
        buildArticlesList: buildPublicArticlesListDto,
        buildArticlePage: buildPublicArticlePageDto,
      }),
      createPublicVenueRouteHandler({
        ...(isTransactionalCatalogEnabled() ? { readCommittedPlaces } : {}),
        buildVenues: buildPublicVenuesDto,
        buildVenue: buildPublicVenueDto,
        buildVenueEventCounts: buildPublicVenueEventCountsDto,
        buildVenueMapTip: loadVenueMapTip,
        invalidatePublicVenues: () => invalidatePublicCaches('public venues refresh'),
      }),
      createAdminOrdersReadRouteHandler({
        enabled: adminFlags.orders,
        buildOrdersList: buildAdminOrdersListDto,
      }),
      createAdminDestinationPdpRouteHandler({
        prisma,
        invalidatePublicCaches,
      }),
      createAdminEventsReadRouteHandler({
        enabled: adminFlags.events,
        buildEventsList: buildAdminEventsListDto,
        buildEventDetail: buildAdminEventDetailDto,
      }),
      createAdminOrdersRouteHandler({
        db,
        upsertAdminOrderTicket,
      }),
      createAdminEventsRouteHandler({
        db,
        updateAdminEventOverride,
        invalidatePublicCaches,
      }),
      createAdminLandingsRouteHandler({
        db,
        updateAdminLandingMatch,
        invalidatePublicCaches,
      }),
      createAdminEventChangeRequestsRouteHandler({
        buildEventChangeRequests: buildAdminEventChangeRequestsDto,
        buildEventChangeRequestDetail: buildAdminEventChangeRequestDetailDto,
        reviewEventChangeRequest,
        applyEventChangeRequest: applyApprovedEventChangeRequest,
        invalidatePublicCaches,
      }),
      createPublicReviewsRouteHandler(),
      createAdminReviewsRouteHandler(),
    ],
  }), adminAuth, { db, invalidatePublicCaches }),
}) as Server;
server.once('close', startStageIdleCatalogProbe());

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => {
      process.exit(0);
    });
  });
}

export { server };
