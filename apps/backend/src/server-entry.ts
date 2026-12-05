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
import { buildPublicCatalogDto, clearPublicCatalogDtoCache, getPublicCatalogSessions } from './public-catalog.dto.js';
import { clearPublicArticlesDtoCache } from './public-articles.dto.js';
import { createPublicCatalogRouteHandler } from './public-catalog-handler.js';
import { resolveCatalogReadModelRoot, withCatalogCityPartition } from './catalog-read-model.js';
import { buildPublicCityDto, buildPublicDestinationsDto, clearPublicCityDtoCache } from './public-city.dto.js';
import { createPublicCityRouteHandler } from './public-city-handler.js';
import { buildPublicEventDto, clearPublicEventDtoCache } from './public-event.dto.js';
import { createPublicEventRouteHandler } from './public-event-handler.js';
import { buildPublicVenueDto, buildPublicVenuesDto, buildPublicVenueEventCountsDto, clearPublicVenueDtoCache } from './public-venue.dto.js';
import { createPublicVenueRouteHandler } from './public-venue-handler.js';
import { createPublicReadStackWarmer } from './public-warmup.js';
import {
  db,
  handleRequest,
  invalidatePublicCaches,
  registerPublicCacheInvalidator,
  registerPublicCacheWarmer,
  startServer,
} from './server.js';
import { createAdminReviewsRouteHandler, createPublicReviewsRouteHandler } from './reviews-handler.js';
import { createValidatedHandler } from './validated-handler.js';

const env = readBackendEnv();
const host = process.env.DAIBILET_BIND_HOST || '127.0.0.1';
const adminAuth = createAdminAuthConfig(env);
const publicFlags = {
  catalog: env.DAIBILET_TS_PUBLIC_CATALOG === '1',
  city: env.DAIBILET_TS_PUBLIC_CITY === '1',
  event: env.DAIBILET_TS_PUBLIC_EVENT === '1',
  venue: env.DAIBILET_TS_PUBLIC_VENUE === '1',
};
const adminFlags = {
  events: env.DAIBILET_TS_ADMIN_EVENTS === '1',
  orders: env.DAIBILET_TS_ADMIN_ORDERS === '1',
};
const catalogCityPilotEnabled = env.DAIBILET_CATALOG_READ_MODEL_CITY_PILOT === '1';
registerPublicCacheInvalidator(() => {
  clearPublicCatalogDtoCache();
  clearPublicCityDtoCache();
  clearPublicEventDtoCache();
  clearPublicVenueDtoCache();
  clearPublicArticlesDtoCache();
});
registerPublicCacheWarmer(createPublicReadStackWarmer({
  flags: { ...publicFlags, catalog: publicFlags.catalog && !catalogCityPilotEnabled },
  getCatalogSessions: getPublicCatalogSessions,
  buildDestinations: buildPublicDestinationsDto,
  buildVenues: () => buildPublicVenuesDto(new URLSearchParams({ family: 'institution', limit: '500' })),
}));
const server = startServer({
  host,
  port: env.PORT,
  prewarmBeforeListen: env.DAIBILET_PUBLIC_PREWARM_BEFORE_LISTEN === '1',
  handler: createValidatedHandler(handleRequest, {
    adminAuth,
    routeHandlers: [
      createPublicCatalogRouteHandler({
        buildPublicCatalog: buildPublicCatalogDto,
        ...(catalogCityPilotEnabled ? {
          buildCityPublicCatalog: async (query) => {
            try {
              return await withCatalogCityPartition(resolveCatalogReadModelRoot(import.meta.url), query.city || '', (lease) => {
                if (lease.manifest.source.snapshotVersion !== 3) return null;
                return buildPublicCatalogDto(query, {
                  cityReadModel: {
                    sessions: lease.sessions,
                    facetCandidates: lease.facetCandidates,
                    snapshotVersion: lease.manifest.source.snapshotVersion,
                  },
                });
              });
            } catch (error) {
              console.warn(`City catalog read model unavailable; using typed snapshot: ${error instanceof Error ? error.message : String(error)}`);
              return null;
            }
          },
        } : {}),
        invalidatePublicCatalog: () => invalidatePublicCaches('public catalog refresh'),
      }),
      createPublicCityRouteHandler({
        enabled: publicFlags.city,
        buildDestinations: buildPublicDestinationsDto,
        buildCity: buildPublicCityDto,
      }),
      createPublicEventRouteHandler({
        enabled: publicFlags.event,
        buildPublicEvent: buildPublicEventDto,
      }),
      createPublicVenueRouteHandler({
        enabled: publicFlags.venue,
        buildVenues: buildPublicVenuesDto,
        buildVenue: buildPublicVenueDto,
        buildVenueEventCounts: buildPublicVenueEventCountsDto,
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
  }),
}) as Server;

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => {
      process.exit(0);
    });
  });
}

export { server };
