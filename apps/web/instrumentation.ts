import type { Instrumentation } from 'next';

export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { registerCitySsrHttpStatus } = await import('./src/server/city-ssr-http-status');
    registerCitySsrHttpStatus();
  }
}

const notify = Symbol.for('daibilet.city-ssr-http-status.note.v1');
const shared = globalThis as typeof globalThis & { [notify]?: (error: unknown, headers: object) => void };

export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs' ||
      context.routerKind !== 'App Router' || context.routeType !== 'render' ||
      !['/cities/[slug]', '/cities/[slug]/page', '/events/[slug]', '/events/[slug]/page'].includes(context.routePath) ||
      context.revalidateReason === 'on-demand') return;
  shared[notify]?.(error, request.headers);
};
