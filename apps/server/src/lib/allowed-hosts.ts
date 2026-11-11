import type { FastifyInstance } from 'fastify';
import type { ApiErrorDTO } from '@filmfind/shared';

function hostnameOf(host: string): string {
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end === -1 ? host : host.slice(0, end + 1);
  }
  const colon = host.lastIndexOf(':');
  return colon === -1 ? host : host.slice(0, colon);
}

export function isAllowedHost(header: string | undefined, allowed: readonly string[]): boolean {
  if (typeof header !== 'string' || header.length === 0) return false;
  const host = header.trim().toLowerCase();
  const hostname = hostnameOf(host);
  return allowed.some((entry) => entry === host || entry === hostname);
}

/**
 * Защита от DNS rebinding: без проверки Host любой сайт, перенацеливший свой
 * домен на адрес сервера в LAN, получает доступ к API как same-origin.
 */
export function registerAllowedHosts(app: FastifyInstance, allowed: readonly string[]): void {
  if (allowed.length === 0) return;

  app.addHook('onRequest', async (request, reply) => {
    if (isAllowedHost(request.headers.host, allowed)) return;
    return reply
      .code(421)
      .send({ code: 'HOST_NOT_ALLOWED', message: 'Заголовок Host не входит в ALLOWED_HOSTS' } satisfies ApiErrorDTO);
  });
}
