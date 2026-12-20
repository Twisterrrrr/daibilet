SELECT json_build_object(
  'counts', json_build_object(
    'cities', (SELECT count(*) FROM "City"), 'venues', (SELECT count(*) FROM "Venue"),
    'events', (SELECT count(*) FROM "Event"), 'sessions', (SELECT count(*) FROM "EventSession"),
    'offers', (SELECT count(*) FROM "EventOffer"), 'eventPages', (SELECT count(*) FROM "EventPage"),
    'eventPageEvents', (SELECT count(*) FROM "EventPageEvent")
  ),
  'relationships', json_build_object(
    'eventCityMd5', (SELECT md5(coalesce(string_agg(id || ':' || coalesce("primaryCityId", ''), '|' ORDER BY id), '')) FROM "Event"),
    'eventVenueMd5', (SELECT md5(coalesce(string_agg(id || ':' || coalesce("venueId", ''), '|' ORDER BY id), '')) FROM "Event"),
    'venueCityMd5', (SELECT md5(coalesce(string_agg(id || ':' || coalesce("cityId", ''), '|' ORDER BY id), '')) FROM "Venue"),
    'sessionEventMd5', (SELECT md5(coalesce(string_agg(id || ':' || "eventId", '|' ORDER BY id), '')) FROM "EventSession"),
    'offerEventMd5', (SELECT md5(coalesce(string_agg(id || ':' || "eventId", '|' ORDER BY id), '')) FROM "EventOffer"),
    'eventPageEventMd5', (SELECT md5(coalesce(string_agg(id || ':' || "eventPageId" || ':' || "eventId", '|' ORDER BY id), '')) FROM "EventPageEvent")
  )
)::text;
