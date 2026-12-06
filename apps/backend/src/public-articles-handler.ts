import { sendPublicJson } from './http.js';
import { matchPath, type RouteContext } from './routing.js';
import type { PublicArticlesListOptions } from './public-articles.dto.js';
import type { TypedRouteHandler } from './validated-handler.js';

export interface PublicArticlesHandlerDependencies {
  buildArticlesList: (options: PublicArticlesListOptions) => Promise<unknown>;
  buildArticlePage: (slug: string) => Promise<unknown>;
}

export function createPublicArticlesRouteHandler(deps: PublicArticlesHandlerDependencies): TypedRouteHandler {
  return async (context: RouteContext) => {
    if (context.method !== 'GET') return false;

    if (context.pathname === '/api/public/articles') {
      const citySlug = context.searchParams.get('citySlug') || undefined;
      const includeBroad = context.searchParams.get('includeBroad') === '1';
      const limitRaw = Number(context.searchParams.get('limit') || 0);
      const options: PublicArticlesListOptions = {
        includeBroad,
        ...(citySlug ? { citySlug } : {}),
        ...(limitRaw > 0 ? { limit: limitRaw } : {}),
      };
      sendPublicJson(context.response, await deps.buildArticlesList(options));
      return true;
    }

    const match = matchPath(context.pathname, /^\/api\/public\/articles\/([^/]+)$/);
    if (match) {
      const payload = await deps.buildArticlePage(match[0]!);
      sendPublicJson(context.response, payload || { error: 'article_not_found' }, { statusCode: payload ? 200 : 404 });
      return true;
    }

    return false;
  };
}
