import type { PublicEventPageDto } from './types/public.js';

export const PUBLIC_EVENT_SESSION_PAGE_SIZE = 32;

export interface PublicEventPagination {
  sessionsOffset: number;
  sessionsLimit: number;
}

export function normalizePublicEventPagination(input: Partial<PublicEventPagination> = {}): PublicEventPagination {
  const offset = Number(input.sessionsOffset);
  const requestedLimit = Number(input.sessionsLimit);
  return {
    sessionsOffset: Number.isSafeInteger(offset) && offset >= 0 ? offset : 0,
    sessionsLimit: Number.isSafeInteger(requestedLimit) && requestedLimit > 0
      ? Math.min(requestedLimit, PUBLIC_EVENT_SESSION_PAGE_SIZE)
      : PUBLIC_EVENT_SESSION_PAGE_SIZE,
  };
}

export function parsePublicEventPagination(searchParams: URLSearchParams): PublicEventPagination {
  return normalizePublicEventPagination({
    sessionsOffset: Number(searchParams.get('sessionsOffset')),
    sessionsLimit: Number(searchParams.get('sessionsLimit')),
  });
}

export function paginatePublicEventSessions<T>(
  sessions: T[],
  { sessionsOffset, sessionsLimit }: PublicEventPagination,
): { sessions: T[]; sessionsOffset: number; sessionsNextOffset: number; sessionsHasMore: boolean } {
  const page = sessions.slice(sessionsOffset, sessionsOffset + sessionsLimit);
  const nextOffset = sessionsOffset + page.length;
  return {
    sessions: page,
    sessionsOffset,
    sessionsNextOffset: nextOffset,
    sessionsHasMore: nextOffset < sessions.length,
  };
}


export type PublicEventSchedulePage = Pick<PublicEventPageDto, 'sessions'> & PublicEventPaginationMetadata & {
  scheduleVersion: 'v1';
  sessionsTotal: number;
};

interface PublicEventPaginationMetadata {
  sessionsOffset: number;
  sessionsNextOffset: number;
  sessionsHasMore: boolean;
}
