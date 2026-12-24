import type { Instrumentation } from 'next';

export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { registerEventPageSsrHttpStatus } = await import('./src/server/eventpage-ssr-http-status');
    registerEventPageSsrHttpStatus();
    const { registerWebRuntimeDiagnostics } = await import('./src/server/web-runtime-diagnostics');
    registerWebRuntimeDiagnostics();
  }
}

const notify = Symbol.for('daibilet.eventpage-ssr-http-status.note.v1');
const shared = globalThis as typeof globalThis & { [notify]?: (error: unknown, headers: object) => void };

export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs' ||
      context.routerKind !== 'App Router' || context.routeType !== 'render' ||
      !['/events/[slug]', '/events/[slug]/page'].includes(context.routePath) ||
      context.revalidateReason === 'on-demand') return;
  shared[notify]?.(error, request.headers);
};
