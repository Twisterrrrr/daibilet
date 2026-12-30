// Reviewed catalogue facets from docs/place-city-type-filter-map-2026-11-17.md.
export const placeRouteFilters = {
  museums: ['museum,art_space,museum_art_space', 'museum,gallery'],
  theatres: ['theatre,theater', 'theatre'],
  'concert-halls': ['concert_hall', 'concert_hall,philharmonic'],
  parks: ['nature,park', 'park,garden'],
  landmarks: ['architecture,monument,attraction', 'palace,estate,fortress,architectural_ensemble,monument,memorial,sculpture,square,observation_deck'],
  temples: ['religion,temple', 'church,chapel,cathedral,monastery,mosque,synagogue'],
  'art-spaces': ['art_space,museum_art_space', 'gallery,exhibition_hall'],
  'bar-restaurants': ['gastro,bar,club_bar_restaurant', 'restaurant,cafe,bar'],
  clubs: ['', 'club'],
  venues: ['venue,meeting_point', 'stadium,arena'],
  entertainment: ['entertainment,sport_activity_space', 'amusement_park,zoo,water_park,quest,observation_deck,circus,cinema,planetarium,aquarium'],
  walks: ['urban,outdoor_location', 'square,street,embankment,district'],
  transport: ['transport,pier,pier_water', 'pier,river_terminal,sea_terminal,marina,railway_station,airport,bus_station'],
} as const;
export type PlaceRouteType = keyof typeof placeRouteFilters;
