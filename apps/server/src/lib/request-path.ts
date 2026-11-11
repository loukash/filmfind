import type { FastifyRequest } from 'fastify';

/**
 * Роутер декодирует путь (`decodeURI`) до матчинга, поэтому `/%61pi/x` попадает
 * в обработчик `/api/x`, а сырой `request.url` остаётся закодированным.
 * Хуки должны опираться на паттерн роута, а не на `request.url`.
 */

export function decodedPathname(request: FastifyRequest): string {
  const raw = request.url.split('?')[0] ?? request.url;
  try {
    return decodeURI(raw);
  } catch {
    return raw;
  }
}

function startsWithApi(pathname: string | undefined): boolean {
  return pathname !== undefined && (pathname === '/api' || pathname.startsWith('/api/'));
}

/** Паттерн сматченного роута или декодированный путь, если роут не найден. */
export function routePattern(request: FastifyRequest): string {
  return request.routeOptions?.url ?? decodedPathname(request);
}

export function isApiRequest(request: FastifyRequest): boolean {
  return startsWithApi(request.routeOptions?.url) || startsWithApi(decodedPathname(request));
}
