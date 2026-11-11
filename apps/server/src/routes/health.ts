import type { HealthDTO, ServiceStatus } from '@filmfind/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import { checkHealth as checkProwlarr } from '../clients/prowlarr.js';
import { checkHealth as checkTmdb } from '../clients/tmdb.js';
import { checkHealth as checkTransmission } from '../clients/transmission.js';
import { safeTokenEquals } from '../lib/auth.js';

export const HEALTH_CACHE_TTL_MS = 15_000;

export interface HealthChecks {
  tmdb: (cfg: AppConfig['tmdb']) => Promise<ServiceStatus>;
  prowlarr: (cfg: AppConfig['prowlarr']) => Promise<ServiceStatus>;
  transmission: (cfg: AppConfig['transmission']) => Promise<ServiceStatus>;
}

export interface HealthRouteOptions {
  checks?: Partial<HealthChecks>;
  now?: () => number;
}

function hasValidToken(request: FastifyRequest, accessToken: string | undefined): boolean {
  if (accessToken === undefined) return true;
  const header = request.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  return safeTokenEquals(header.slice('Bearer '.length), accessToken);
}

/** Без токена наружу уходят только `ok` и `configured`: тексты ошибок апстримов — не для анонимов. */
function redact(status: ServiceStatus): ServiceStatus {
  return { ok: status.ok, configured: status.configured };
}

export function registerHealthRoute(
  app: FastifyInstance,
  config: AppConfig,
  options: HealthRouteOptions = {},
): void {
  const checks: HealthChecks = {
    tmdb: options.checks?.tmdb ?? checkTmdb,
    prowlarr: options.checks?.prowlarr ?? checkProwlarr,
    transmission: options.checks?.transmission ?? checkTransmission,
  };
  const now = options.now ?? Date.now;

  let cached: { body: HealthDTO; expiresAt: number } | undefined;
  let inFlight: Promise<HealthDTO> | undefined;

  const collect = async (): Promise<HealthDTO> => {
    const [tmdb, prowlarr, transmission] = await Promise.all([
      checks.tmdb(config.tmdb),
      checks.prowlarr(config.prowlarr),
      checks.transmission(config.transmission),
    ]);
    const allOk = tmdb.ok && prowlarr.ok && transmission.ok;
    return {
      status: allOk ? 'ok' : 'degraded',
      services: { tmdb, prowlarr, transmission },
    };
  };

  const getHealth = async (): Promise<HealthDTO> => {
    if (cached !== undefined && cached.expiresAt > now()) return cached.body;
    if (inFlight === undefined) {
      inFlight = collect()
        .then((body) => {
          cached = { body, expiresAt: now() + HEALTH_CACHE_TTL_MS };
          return body;
        })
        .finally(() => {
          inFlight = undefined;
        });
    }
    return inFlight;
  };

  app.get('/api/health', async (request, reply) => {
    const body = await getHealth();

    if (hasValidToken(request, config.accessToken)) {
      return reply.code(200).send(body);
    }

    const { tmdb, prowlarr, transmission } = body.services;
    return reply.code(200).send({
      status: body.status,
      services: {
        tmdb: redact(tmdb),
        prowlarr: redact(prowlarr),
        transmission: redact(transmission),
      },
    } satisfies HealthDTO);
  });
}
