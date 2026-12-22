import { subscribe } from 'node:diagnostics_channel';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isPublicApiTemporaryError } from './public-api-temporary-error';

type State = { response: ServerResponse; temporary: boolean; unexpected: boolean };
const key = Symbol.for('daibilet.eventpage-ssr-http-status.v1');
const notify = Symbol.for('daibilet.eventpage-ssr-http-status.note.v1');
const shared = globalThis as typeof globalThis & { [key]?: WeakMap<object, State>; [notify]?: typeof noteEventPageSsrRenderError };

export function registerEventPageSsrHttpStatus() {
  if (shared[key]) return;
  const requests = new WeakMap<object, State>();
  shared[key] = requests;
  shared[notify] = noteEventPageSsrRenderError;
  subscribe('http.server.request.start', message => {
    const { request, response } = message as { request: IncomingMessage; response: ServerResponse };
    if ((request.method !== 'GET' && request.method !== 'HEAD') ||
        !/^\/events\/[^/?#]+\/?(?:\?|$)/.test(request.url ?? '')) return;
    const state: State = { response, temporary: false, unexpected: false };
    requests.set(request.headers, state);
    const originalWriteHead = response.writeHead;
    // At the last possible point, preserve Next's HTML/Flight body and headers.
    // An ordinary render error, 404, cached success or already-sent response is not relabelled.
    response.writeHead = function (this: ServerResponse, status: number, ...args: unknown[]) {
      if (status === 500 && state.temporary && !state.unexpected && !this.headersSent) {
        this.setHeader('Cache-Control', 'no-store');
        this.removeHeader('Surrogate-Control');
        // Next passes headers via setHeader. Preserve explicit headers if a future call includes them.
        const clean = (value: unknown) => {
          if (!value || typeof value !== 'object') return value;
          if (Array.isArray(value)) return value.filter((v, i) =>
            i % 2 ? !/^(cache-control|surrogate-control)$/i.test(String(value[i - 1]))
                  : !/^(cache-control|surrogate-control)$/i.test(String(v))).concat(['Cache-Control','no-store']);
          return Object.fromEntries(Object.entries(value).filter(([k]) =>
            !/^(cache-control|surrogate-control)$/i.test(k)));
        };
        if (typeof args[0] === 'string') args = [clean(args[1])];
        else args = [clean(args[0])];
        return Reflect.apply(originalWriteHead, this, [503, ...args]);
      }
      return Reflect.apply(originalWriteHead, this, [status, ...args]);
    } as typeof response.writeHead;
  });
}

export function noteEventPageSsrRenderError(error: unknown, headers: object) {
  const state = shared[key]?.get(headers);
  if (!state || state.response.headersSent) return;
  if (isPublicApiTemporaryError(error)) state.temporary = true;
  else state.unexpected = true;
}
